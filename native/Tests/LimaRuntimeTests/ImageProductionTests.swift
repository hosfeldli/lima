import CoreGraphics
import Foundation
import ImageIO
import LimaProtocol
@testable import LimaRuntime
import Testing

private let artworkSVG = """
<svg xmlns="http://www.w3.org/2000/svg" width="16" height="12" viewBox="0 0 16 12">
  <g id="character" transform="translate(1 1)">
    <path id="face" d="M1 1 H12 V9 H1 Z M4 3 L4 7 L9 7 L9 3 Z" fill="#202020" fill-rule="evenodd"/>
    <circle id="eye" cx="6" cy="5" r="1.3" fill="#0077aa"/>
  </g>
</svg>
"""

@Test func vectorTracePreservesInteriorHolesAndExportsEditedPaths() async throws {
    let (runtime, dir) = try await workspaceRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let fixture = try #require(await call(runtime, "workspace.create", ["name": .string("Vector production")]).result)
    let workspace = try #require(fixture["id"]?.stringValue)
    let folder = URL(fileURLWithPath: try #require(fixture["directory"]?.stringValue))
    let image = try StudioVector.parse(Data(artworkSVG.utf8)).raster()
    try ImageRaster.encoded(image, format: "png").write(to: folder.appendingPathComponent("source.png"))
    let raster = try #require(await call(runtime, "image.open", ["path": .string("source.png")], origin: .mcp, workspace: workspace).result)
    let rasterID = try #require(raster["document_id"])
    let rasterRevision = try #require(raster["revision_id"])
    let trace = try #require(await call(runtime, "vector.trace", [
        "document_id": rasterID, "source_revision": rasterRevision,
        "parameters": .object(["colors": .number(2), "minimum_area": .number(2)]), "show_in_workspace": .bool(true),
    ], origin: .mcp, workspace: workspace).result)
    let shapes = try #require(trace["shapes"]?.arrayValue)
    #expect(shapes.count >= 2)
    let shape = try #require(shapes.first?["id"])
    let shapeRevision = try #require(trace["revision_id"])
    let id = try #require(trace["document_id"])
    let path = try #require(await call(runtime, "vector.get_path", ["document_id": id, "shape_id": shape], origin: .mcp, workspace: workspace).result)
    let segments = try #require(path["segments"]?.arrayValue)
    #expect(segments.count > 4)
    let edit: [String: JSONValue] = [
        "document_id": id, "source_revision": shapeRevision, "idempotency_key": .string("new-color"),
        "target_ids": .array([shape]), "parameters": .object(["color": .string("#b02029")]),
    ]
    let edited = try #require(await call(runtime, "vector.set_fill", edit, origin: .mcp, workspace: workspace).result)
    #expect(edited["shapes"]?.arrayValue?.first?["fill"] == .string("#b02029"))
    #expect(await call(runtime, "vector.set_fill", edit, origin: .mcp, workspace: workspace).result == edited)
    let invalid = edit.merging(["idempotency_key": .string("stale")]) { _, new in new }
    #expect(await call(runtime, "vector.set_fill", invalid, origin: .mcp, workspace: workspace).error?.code == .badRequest)
    let saved = await call(runtime, "vector.export", [
        "document_id": id, "source_revision": try #require(edited["revision_id"]), "output_name": .string("result.svg"),
    ], origin: .mcp, workspace: workspace)
    #expect(saved.ok)
    let bytes = try Data(contentsOf: folder.appendingPathComponent("result.svg"))
    #expect(!String(decoding: bytes, as: UTF8.self).contains("<image"))
    let reopened = try StudioVector.parse(bytes)
    #expect(reopened.shapes.first?.fill == "#b02029")
    #expect(try ImageRaster.sample(reopened.raster(), x: 5, y: 4)[3] < 255)
}

@Test func studioRejectsActiveOrExternalSVGContent() throws {
    for unsafe in [
        "<script>alert(1)</script>", "<image href=\"https://example.com/photo.png\"/>",
        "<path d=\"M 0 0 L 1 1\" onclick=\"alert(1)\"/>", "<foreignObject/>",
        "<path fill=\"url(https://example.com/fill)\" d=\"M 0 0 L 1 1\"/>",
    ] {
        #expect(throws: BridgeError.self) {
            try StudioVector.parse(Data("<svg width=\"10\" height=\"10\">\(unsafe)</svg>".utf8))
        }
    }
    let safe = try StudioVector.parse(Data(artworkSVG.utf8))
    #expect(safe.shapes.map(\.id) == ["face", "eye"])
    #expect(safe.shapes[1].segments.contains { $0.command == "C" })
}

@Test func animationAuthorsVectorTweensAndExportsVerifiedFiles() async throws {
    let (runtime, dir) = try await workspaceRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let fixture = try #require(await call(runtime, "workspace.create", ["name": .string("Motion")]).result)
    let workspace = try #require(fixture["id"]?.stringValue)
    let folder = URL(fileURLWithPath: try #require(fixture["directory"]?.stringValue))
    try Data(artworkSVG.utf8).write(to: folder.appendingPathComponent("source.svg"))
    let model = try #require(await call(runtime, "vector.open", ["path": .string("source.svg")], origin: .mcp, workspace: workspace).result)
    let start = try #require(await call(runtime, "animation.create", ["loop": .bool(false)], origin: .mcp, workspace: workspace).result)
    let id = try #require(start["document_id"])
    let initial = try #require(start["revision_id"])
    let vectorID = try #require(model["document_id"])
    let vectorRevision = try #require(model["revision_id"])
    let tween = try #require(await call(runtime, "animation.tween", [
        "document_id": id, "source_revision": initial, "idempotency_key": .string("tween"),
        "vector_document_id": vectorID, "vector_revision": vectorRevision,
        "duration_ms": .number(130), "frame_count": .number(3),
        "poses": .array([.object(["shape_id": .string("eye"), "from": .array([.number(0), .number(0), .number(0), .number(1)]),
                                  "to": .array([.number(4), .number(1), .number(0), .number(1)])])]),
    ], origin: .mcp, workspace: workspace).result)
    let base: [String: JSONValue] = ["document_id": id, "source_revision": try #require(tween["revision_id"])]
    #expect(tween["frames"]?.arrayValue?.count == 3)
    for (format, filename) in [("apng", "result.apng"), ("gif", "result.gif")] {
        let response = await call(runtime, "animation.export", base.merging(["format": .string(format), "output_name": .string(filename)]) { _, new in new },
                                  origin: .mcp, workspace: workspace)
        #expect(response.ok, "\(String(describing: response.error))")
        let data = try Data(contentsOf: folder.appendingPathComponent(filename))
        let source = try #require(CGImageSourceCreateWithData(data as CFData, nil))
        #expect(CGImageSourceGetCount(source) == 3)
        let first = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
        let last = try #require(CGImageSourceCreateImageAtIndex(source, 2, nil))
        #expect(try ImageRaster.pixels(first) != ImageRaster.pixels(last))
    }
    let sheet = await call(runtime, "animation.export_spritesheet", base.merging(["output_name": .string("sprites.png"), "columns": .number(2)]) { _, new in new },
                           origin: .mcp, workspace: workspace)
    #expect(sheet.ok)
    let manifest = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: folder.appendingPathComponent("sprites.json")))
    #expect(manifest["frames"]?.arrayValue?.last?["y"] == .number(12))
    #expect(manifest["frames"]?.arrayValue?.last?["duration_ms"] == .number(130))
}

@Test func localVectorStudioUsesSelectedFilesWithoutCreatingAWorkspace() async throws {
    let (runtime, dir) = try await workspaceRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let source = dir.appendingPathComponent("original.svg")
    let destination = dir.appendingPathComponent("edited.svg")
    try Data(artworkSVG.utf8).write(to: source)

    let selection: [String: JSONValue] = ["path": .string(source.path)]
    #expect(await call(runtime, "studio.importVector", selection, origin: .mcp).error?.code == .notAuthorized)
    let opened = try #require(await call(runtime, "studio.importVector", selection).result)
    let id = try #require(opened["document_id"])
    let revision = try #require(opened["revision_id"])
    let preview = await call(runtime, "vector.render", ["workspace_id": .string("local"), "document_id": id])
    #expect(preview.result?["shape_count"]?.intValue == 2)
    let edited = try #require(await call(runtime, "vector.set_fill", [
        "workspace_id": .string("local"), "document_id": id, "source_revision": revision,
        "idempotency_key": .string("recolor"), "target_ids": .array([.string("face")]),
        "parameters": .object(["color": .string("#b02029")]),
    ]).result)
    let export: [String: JSONValue] = [
        "destination": .string(destination.path),
        "revision": .object(["document_id": id, "source_revision": try #require(edited["revision_id"])]),
    ]
    #expect(await call(runtime, "studio.saveVector", export, origin: .mcp).error?.code == .notAuthorized)
    #expect(await call(runtime, "studio.saveVector", export).ok)
    #expect(!(await call(runtime, "studio.saveVector", export)).ok)
    #expect(try StudioVector.parse(Data(contentsOf: destination)).shapes.first?.fill == "#b02029")
    #expect(try String(contentsOf: source, encoding: .utf8) == artworkSVG)
    #expect(await runtime.workspaces.list().isEmpty)
}
