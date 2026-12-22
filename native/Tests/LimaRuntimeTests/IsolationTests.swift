import AppKit
import Foundation
import ImageIO
import LimaProtocol
import Testing
@testable import LimaRuntime

/// The isolated helper (`lima-host isolate`): it can't open files, write,
/// reach the network or start programs, and a crashing, hanging or
/// ballooning parse is stopped and reported without harming the caller.
/// Needs the lima-host product (`swift build` builds it beside the tests).
@Suite(.serialized)
struct IsolationTests {
    static var helperBuilt: Bool {
        // `swift test` builds lima-host beside the test bundle; say so rather than skip silently.
        if Isolated.helperURL == nil { print("IsolationTests: lima-host not built; run `swift build` first") }
        return Isolated.helperURL != nil
    }

    func temporaryFile(_ contents: String) throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("lima-isolation-\(UUID().uuidString).txt")
        try Data(contents.utf8).write(to: url)
        return url
    }

    @Test(.enabled(if: helperBuilt)) func helperCannotOpenOtherFiles() async throws {
        let secret = try temporaryFile("secret")
        defer { try? FileManager.default.removeItem(at: secret) }
        // The test process can read it; the helper can't.
        #expect(FileManager.default.isReadableFile(atPath: secret.path))
        for path in [secret.path, NSHomeDirectory() + "/Library/Preferences/.GlobalPreferences.plist", "/etc/hosts", "/private/etc/passwd"] {
            let result = try await Isolated.run("probe.open", data: Data(), args: .object(["path": .string(path)]))
            #expect(result["opened"]?.boolValue == false, "\(path)")
            #expect(result["errno"]?.intValue == Int(EPERM), "\(path)")
        }
    }

    @Test(.enabled(if: helperBuilt)) func helperCannotWriteSpawnOrUseTheNetwork() async throws {
        let target = FileManager.default.temporaryDirectory.appendingPathComponent("lima-isolation-write-\(UUID().uuidString)")
        let write = try await Isolated.run("probe.write", data: Data(), args: .object(["path": .string(target.path)]))
        #expect(write["opened"]?.boolValue == false)
        #expect(!FileManager.default.fileExists(atPath: target.path))
        // A listener on this Mac the helper must not reach, and no DNS.
        let listener = socket(AF_INET, SOCK_STREAM, 0)
        defer { close(listener) }
        var address = sockaddr_in()
        address.sin_family = sa_family_t(AF_INET)
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        _ = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(listener, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
        listen(listener, 1)
        var length = socklen_t(MemoryLayout<sockaddr_in>.size)
        _ = withUnsafeMutablePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(listener, $0, &length) } }
        let port = Int(UInt16(bigEndian: address.sin_port))
        for host in ["127.0.0.1", "1.1.1.1"] {
            let connect = try await Isolated.run("probe.connect", data: Data(), args: .object(["host": .string(host), "port": .number(Double(port))]))
            #expect(connect["connected"]?.boolValue == false, "\(host)")
            #expect(connect["resolved"]?.boolValue == false)
        }
        let spawn = try await Isolated.run("probe.spawn", data: Data())
        #expect(spawn["spawned"]?.boolValue == false)
    }

    @Test(.enabled(if: helperBuilt)) func aFrameworkPrintingAsTheHelperExitsDoesntSpoilItsAnswer() async throws {
        // Vision's engine printed after the answer, so Scan Text sometimes said
        // "Lima's file helper gave an answer Lima couldn't read."
        let result = try await Isolated.run("probe.noisyExit", data: Data())
        #expect(result["ok"]?.boolValue == true)
    }

    @Test func onlyTheWarmUpJobMayWriteVisionsCache() {
        // Every Vision job reads the compiled models; only "vision.warm",
        // which reads no file, may write them, and no other job grows a file.
        let reading = IsolatedWorker.profile(.vision, codeDirectory: "/code", visionHome: "/cache")
        let warming = IsolatedWorker.profile(.visionCache, codeDirectory: "/code", visionHome: "/cache")
        #expect(reading.contains(#"(allow file-read* (subpath "/cache"))"#))
        #expect(!reading.contains("file-write"))
        #expect(warming.contains(#"(allow file-read* file-write* (subpath "/cache"))"#))
        #expect(!IsolatedWorker.profile(.strict, codeDirectory: "/code", visionHome: "/cache").contains("/cache"))
        #expect(IsolatedJobs.job("vision.warm")?.profile == .visionCache && IsolatedJobs.job("vision.warm")?.readsInput == false)
        #expect(IsolatedJobs.job("image.ocr")?.profile == .vision && IsolatedJobs.job("image.text")?.profile == .vision)
    }

    @Test(.enabled(if: helperBuilt)) func theHelperReadsTextOnTheCPUAsAnIntelMacOrABuildMachineWould() async throws {
        // Vision's CPU path (no usable GPU or Neural Engine) needs a temporary
        // folder that's yours; the helper's used to be /private/var/empty, so
        // it read nothing there.
        let png = Self.textPNG("Hello isolation 42")
        guard ((try? CaptureService.recognizeInProcess(png: png, cpuOnly: true)) ?? []).isEmpty == false else { return }
        _ = await VisionCache.shared.warm()
        let root = URL(fileURLWithPath: NSTemporaryDirectory())
        let folders = { Set((try? FileManager.default.contentsOfDirectory(atPath: root.path))?.filter { $0.hasPrefix("lima-isolate.") } ?? []) }
        let before = folders()
        let lines = try await Isolated.run("image.ocr", data: png, args: .object(["cpu": .bool(true)])).decode(as: [OCRLine].self)
        #expect(lines.map(\.text).joined(separator: " ").contains("isolation"))
        // It leaves no folder of its own behind. Other tests' helpers may be
        // running at the same moment, so give theirs a moment to go too.
        var left = folders().subtracting(before)
        for _ in 0..<50 where !left.isEmpty {
            try await Task.sleep(for: .milliseconds(100))
            left = folders().subtracting(before)
        }
        #expect(left.isEmpty, "\(left)")
    }

    @Test(.enabled(if: helperBuilt)) func helperReadsOnlyTheDescriptorItIsHanded() async throws {
        let file = try temporaryFile(String(repeating: "x", count: 12_345))
        defer { try? FileManager.default.removeItem(at: file) }
        let result = try await Isolated.run("probe.read", file: file)
        #expect(result["bytes"]?.intValue == 12_345)
    }

    @Test(.enabled(if: helperBuilt)) func crashingHangingAndBalloningParsesAreStoppedAndReported() async throws {
        await #expect(throws: Isolated.Failure.self) { try await Isolated.run("probe.crash", data: Data()) }
        do { _ = try await Isolated.run("probe.crash", data: Data()); Issue.record("no crash reported") } catch let failure as Isolated.Failure {
            guard case .crashed = failure else { Issue.record("expected crashed, got \(failure)"); return }
        }
        let started = Date()
        do { _ = try await Isolated.run("probe.hang", data: Data(), limits: .init(seconds: 2)); Issue.record("no timeout") } catch let failure as Isolated.Failure {
            #expect(failure == .timedOut)
        }
        #expect(Date().timeIntervalSince(started) < 10)
        do {
            _ = try await Isolated.run("probe.memory", data: Data(), limits: .init(seconds: 20, memoryBytes: 300_000_000))
            Issue.record("no memory stop")
        } catch let failure as Isolated.Failure {
            #expect(failure == .outOfMemory)
        }
        // The caller carries on: the next job works.
        let after = try await Isolated.run("probe.read", data: Data("ok".utf8))
        #expect(after["bytes"]?.intValue == 2)
    }

    // MARK: Jobs

    static func storedZip(_ files: [(String, Data)], deflate: Bool = false) -> Data {
        var out = Data(), directory = Data()
        func le<T: FixedWidthInteger>(_ value: T) -> Data { withUnsafeBytes(of: value.littleEndian) { Data($0) } }
        for (name, contents) in files {
            let offset = UInt32(out.count)
            let crc = ZipArchive.crc32(contents)
            let body = contents
            out += le(UInt32(0x0403_4b50)) + le(UInt16(20)) + le(UInt16(0)) + le(UInt16(0)) + le(UInt32(0)) + le(crc)
            out += le(UInt32(body.count)) + le(UInt32(contents.count)) + le(UInt16(name.utf8.count)) + le(UInt16(0)) + Data(name.utf8) + body
            directory += le(UInt32(0x0201_4b50)) + le(UInt16(20)) + le(UInt16(20)) + le(UInt16(0)) + le(UInt16(0)) + le(UInt32(0)) + le(crc)
            directory += le(UInt32(body.count)) + le(UInt32(contents.count)) + le(UInt16(name.utf8.count)) + le(UInt16(0)) + le(UInt16(0))
            directory += le(UInt16(0)) + le(UInt16(0)) + le(UInt32(0)) + le(offset) + Data(name.utf8)
        }
        let start = UInt32(out.count)
        out += directory
        out += le(UInt32(0x0605_4b50)) + le(UInt16(0)) + le(UInt16(0)) + le(UInt16(files.count)) + le(UInt16(files.count))
        out += le(UInt32(directory.count)) + le(start) + le(UInt16(0))
        return out
    }

    @Test func zipReaderListsReadsAndRefusesDamage() throws {
        let zip = Self.storedZip([("a.txt", Data("hello".utf8)), ("dir/b.xml", Data("<b/>".utf8))])
        let archive = try ZipArchive(zip)
        #expect(archive.entries.map(\.name) == ["a.txt", "dir/b.xml"])
        #expect(try archive.read("dir/b.xml", limit: 100) == Data("<b/>".utf8))
        #expect(throws: ZipArchive.Failure.self) { try archive.read("a.txt", limit: 2) }
        #expect(throws: ZipArchive.Failure.self) { try archive.read("missing", limit: 100) }
        var corrupt = zip
        corrupt[corrupt.startIndex + 30 + 5] ^= 0xFF // flip a byte of a.txt's data
        #expect(throws: ZipArchive.Failure.self) { try ZipArchive(corrupt).read("a.txt", limit: 100) }
        #expect(throws: ZipArchive.Failure.self) { try ZipArchive(Data("not a zip at all, just text".utf8)) }
    }

    @Test(.enabled(if: helperBuilt)) func zipAndMetadataJobsAnswerInTheHelper() async throws {
        let zip = Self.storedZip([("META-INF/container.xml", Data("<container/>".utf8)), ("pic.png", Data([1, 2, 3]))])
        let list = try await Isolated.run("zip.list", data: zip)
        #expect(list["entries"]?.arrayValue?.count == 2)
        let read = try await Isolated.run("zip.read", data: zip, args: .object(["names": .array([.string("META-INF/container.xml"), .string("nope")]), "text": .bool(true)]))
        #expect(read["entries"]?["META-INF/container.xml"]?.stringValue == "<container/>")
        #expect(read["missing"]?.arrayValue == [.string("nope")])
        let meta = try await Isolated.metadata(Data(#"<head><title>Hi &amp; bye</title><meta property="og:site_name" content="Site"></head>"#.utf8))
        #expect(meta["title"] == "Hi & bye")
        #expect(meta["og:site_name"] == "Site")
    }

    static let contentTypes = #"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#
    static let packageRels = #"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#
    static let documentRels = #"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/></Relationships>"#
    static let wordDocument = #"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body><w:p><w:r><w:t>Quarterly report</w:t></w:r></w:p><w:p><w:r><w:drawing><wp:inline><wp:extent cx="952500" cy="952500"/><wp:docPr id="1" name="Picture 1"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="chart.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId9"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="952500"/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p></w:body></w:document>"#

    /// Whether Vision, run in this process, reads `png` at all.
    static func visionReads(_ png: Data) -> Bool {
        let lines = (try? CaptureService.recognizeInProcess(png: png)) ?? []
        if lines.isEmpty { print("Vision reads no text on this Mac; skipping the helper's text checks") }
        return !lines.isEmpty
    }

    static func textPNG(_ text: String) -> Data {
        let image = NSImage(size: NSSize(width: 520, height: 120))
        image.lockFocus()
        NSColor.white.set()
        NSRect(x: 0, y: 0, width: 520, height: 120).fill()
        (text as NSString).draw(at: NSPoint(x: 16, y: 40), withAttributes: [.font: NSFont.systemFont(ofSize: 34), .foregroundColor: NSColor.black])
        image.unlockFocus()
        let rep = NSBitmapImageRep(data: image.tiffRepresentation!)!
        return rep.representation(using: .png, properties: [:])!
    }

    @Test(.enabled(if: helperBuilt)) func documentsPicturesAndTextAreConvertedInTheHelper() async throws {
        // A Word file with a picture: HTML with the picture inline.
        let png = Self.textPNG("Hello isolation 42")
        let docx = Self.storedZip([("[Content_Types].xml", Data(Self.contentTypes.utf8)), ("_rels/.rels", Data(Self.packageRels.utf8)),
                                   ("word/document.xml", Data(Self.wordDocument.utf8)), ("word/_rels/document.xml.rels", Data(Self.documentRels.utf8)),
                                   ("word/media/image1.png", png)])
        let html = try await Isolated.run("document.html", data: docx, args: .object(["format": .string("docx")]))["html"]?.stringValue ?? ""
        #expect(html.contains("Quarterly report"))
        #expect(!html.contains("<script"))
        // Pictures macOS imports as attachments come back inline, as data: URIs.
        let inlined = IsolatedJobs.inlinePictures(#"<p><img src="file:///chart.png" alt="chart.png"></p>"#, ["chart.png": "data:image/png;base64,AAAA"])
        #expect(inlined == #"<p><img src="data:image/png;base64,AAAA" alt="chart.png"></p>"#)
        let rtf = Data(#"{\rtf1\ansi Chart below\par}"#.utf8)
        #expect(try await Isolated.run("document.html", data: rtf, args: .object(["format": .string("rtf")]))["html"]?.stringValue?.contains("Chart below") == true)
        let picture = try #require(await Isolated.pngWithSize(png, maxSide: 100))
        #expect(picture.width == 100)
        #expect(await Isolated.pngWithSize(Data("not a picture".utf8), maxSide: 100) == nil)
        // HEIC needs macOS's video decoder, which the picture sandbox allows.
        let heic = NSMutableData()
        if let source = CGImageSourceCreateWithData(png as CFData, nil), let image = CGImageSourceCreateImageAtIndex(source, 0, nil),
           let destination = CGImageDestinationCreateWithData(heic, "public.heic" as CFString, 1, nil) {
            CGImageDestinationAddImage(destination, image, nil)
            if CGImageDestinationFinalize(destination) {
                #expect(await Isolated.pngWithSize(heic as Data, maxSide: 64)?.width == 64)
            }
        }
        // Where Vision reads text on this Mac (build machines may have no
        // text models), the helper must read it too.
        guard Self.visionReads(png) else { return }
        let lines = try await Isolated.ocr(png)
        #expect(lines.map(\.text).joined(separator: " ").contains("isolation"))
        let shaped = try await Isolated.extractText(png)
        #expect(shaped.text.contains("42"))
    }
}
