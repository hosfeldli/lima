import AppKit
import Foundation
import ImageIO
import LimaProtocol
import PDFKit
import UniformTypeIdentifiers
import Vision

/// What `lima-host isolate` can do. Each job gets the file's bytes and its
/// JSON arguments and returns a JSON result; it runs inside the sandbox set
/// up by `IsolatedWorker`, so it can't open files or the network.
enum IsolatedJobs {
    struct Job {
        var profile: IsolatedWorker.Profile = .strict
        var readsInput = true
        var run: (Data, JSONValue) throws -> JSONValue
    }

    struct Failure: Error, CustomStringConvertible {
        let description: String
        init(_ description: String) { self.description = description }
    }

    static func job(_ name: String) -> Job? {
        switch name {
        case "zip.list": Job { data, _ in try zipList(data) }
        case "zip.read": Job { data, args in try zipRead(data, args) }
        case "document.html": Job { data, args in try documentHTML(data, format: args["format"]?.stringValue ?? "docx") }
        case "image.png": Job(profile: .media) { data, args in try imagePNG(data, maxSide: args["maxSide"]?.intValue ?? 4096) }
        case "image.ocr": Job(profile: .vision) { data, args in try JSONValue.from(try CaptureService.recognizeInProcess(png: data, cpuOnly: args["cpu"]?.boolValue == true)) }
        case "image.text": Job(profile: .vision) { data, _ in try JSONValue.from(try TextExtraction.extractInProcess(png: data)) }
        // Fills Vision's model cache (`VisionCache`): its own picture, no input.
        case "vision.warm": Job(profile: .visionCache, readsInput: false) { _, _ in
            let png = try Isolated.warmPicture()
            let lines = try CaptureService.recognizeInProcess(png: png).count + CaptureService.recognizeInProcess(png: png, cpuOnly: true).count
            return .object(["lines": .number(Double(lines))])
        }
        case "pdf.text": Job { data, _ in
            guard let document = PDFDocument(data: data) else { throw Failure("macOS couldn't read this PDF.") }
            return .object(["text": .string(String((document.string ?? "").prefix(2_000_000))), "pages": .number(Double(document.pageCount))])
        }
        case "html.metadata": Job { data, _ in
            .object(LinkPreviews.metadata(String(decoding: data.prefix(2_000_000), as: UTF8.self)).mapValues { .string($0) })
        }
        // Probes for the tests (and anyone checking the sandbox): each tries
        // something the sandbox must refuse, or misbehaves on purpose.
        case "probe.open": Job(readsInput: false) { _, args in probeOpen(args["path"]?.stringValue ?? "/etc/hosts") }
        case "probe.write": Job(readsInput: false) { _, args in probeWrite(args["path"]?.stringValue ?? "/tmp/lima-probe") }
        case "probe.connect": Job(readsInput: false) { _, args in
            probeConnect(args["host"]?.stringValue ?? "127.0.0.1", port: UInt16(args["port"]?.intValue ?? 80))
        }
        case "probe.spawn": Job(readsInput: false) { _, _ in probeSpawn() }
        case "probe.read": Job { data, _ in .object(["bytes": .number(Double(data.count))]) }
        // Like Vision's engine in the sandbox: a framework that prints to
        // standard output as the process exits.
        case "probe.noisyExit": Job(readsInput: false) { _, _ in
            atexit { FileHandle.standardOutput.write(Data("E5RT encountered an STL exception.\n".utf8)) }
            return .object(["ok": .bool(true)])
        }
        case "probe.crash": Job(readsInput: false) { _, _ in
            let pointer = UnsafeMutablePointer<Int>(bitPattern: 8)
            pointer?.pointee = 1
            fatalError("unreachable")
        }
        case "probe.hang": Job(readsInput: false) { _, _ in
            var spin = 0
            while true { spin &+= 1 }
        }
        case "probe.memory": Job(readsInput: false) { _, _ in
            var hoard: [[UInt8]] = []
            while true { hoard.append([UInt8](repeating: 1, count: 50_000_000)) }
        }
        default: nil
        }
    }

    // MARK: ZIP

    static func zipList(_ data: Data) throws -> JSONValue {
        let archive = try ZipArchive(data)
        return .object(["entries": .array(archive.entries.filter { !$0.name.hasSuffix("/") }.map {
            .object(["name": .string($0.name), "size": .number(Double($0.size)), "packed": .number(Double($0.packed))])
        })])
    }

    /// Named entries as text (`text: true`) or base64, within per-entry and total limits.
    static func zipRead(_ data: Data, _ args: JSONValue) throws -> JSONValue {
        let archive = try ZipArchive(data)
        let names = (args["names"]?.arrayValue ?? []).compactMap(\.stringValue)
        let limit = args["limit"]?.intValue ?? 150_000_000
        var budget = args["total"]?.intValue ?? 200_000_000
        let text = args["text"]?.boolValue ?? false
        var entries: [String: JSONValue] = [:]
        var missing: [JSONValue] = []
        for name in names.prefix(2000) {
            guard let entry = archive.entry(name), !name.hasSuffix("/") else { missing.append(.string(name)); continue }
            guard entry.size <= budget else { throw ZipArchive.Failure.tooLarge("This file") }
            let bytes = try archive.read(entry, limit: limit)
            budget -= bytes.count
            entries[name] = .string(text ? String(decoding: bytes, as: UTF8.self) : bytes.base64EncodedString())
        }
        return .object(["entries": .object(entries), "missing": .array(missing)])
    }

    // MARK: Documents

    static let documentTypes: [String: NSAttributedString.DocumentType] = [
        "docx": .officeOpenXML, "doc": .docFormat, "rtf": .rtf, "odt": .openDocument, "wordml": .wordML, "webarchive": .webArchive,
    ]

    /// Word, RTF, OpenDocument and WordML as HTML with its pictures inline,
    /// converted by macOS's own text system (what textutil uses).
    static func documentHTML(_ data: Data, format: String) throws -> JSONValue {
        guard let type = documentTypes[format] else { throw Failure("Lima can't convert .\(format) files.") }
        let text: NSAttributedString
        do { text = try NSAttributedString(data: data, options: [.documentType: type], documentAttributes: nil) } catch {
            throw Failure("macOS couldn't read this document.")
        }
        // Pictures: HTML export names each attachment's file; swap the names for data: URIs.
        var pictures: [String: String] = [:]
        text.enumerateAttribute(.attachment, in: NSRange(location: 0, length: text.length)) { value, _, _ in
            guard pictures.count < 500, let attachment = value as? NSTextAttachment else { return }
            let wrapper = attachment.fileWrapper
            guard let contents = wrapper?.regularFileContents ?? attachment.contents, contents.count < 30_000_000,
                  let name = wrapper?.preferredFilename ?? wrapper?.filename else { return }
            let type = UTType(filenameExtension: (name as NSString).pathExtension)?.preferredMIMEType ?? "application/octet-stream"
            guard type.hasPrefix("image/") else { return }
            pictures[name] = "data:\(type);base64,\(contents.base64EncodedString())"
        }
        let exported = try text.data(from: NSRange(location: 0, length: text.length),
                                     documentAttributes: [.documentType: NSAttributedString.DocumentType.html,
                                                          .excludedElements: ["script", "object", "applet", "iframe", "embed"]])
        var html = inlinePictures(String(decoding: exported, as: UTF8.self), pictures)
        html = html.replacingOccurrences(of: #"<script\b[\s\S]*?</script>"#, with: "", options: [.regularExpression, .caseInsensitive])
        return .object(["html": .string(html)])
    }

    /// Swaps `src="file:///name"` (how HTML export names an attachment) for its data: URI.
    static func inlinePictures(_ html: String, _ pictures: [String: String]) -> String {
        var html = html
        for (name, uri) in pictures {
            let escaped = name.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? name
            for form in Set([name, escaped, "file:///\(name)", "file:///\(escaped)"]) {
                html = html.replacingOccurrences(of: "src=\"\(form)\"", with: "src=\"\(uri)\"")
            }
        }
        return html
    }

    // MARK: Pictures

    /// Any picture ImageIO reads, as PNG no larger than `maxSide` on its long side.
    static func imagePNG(_ data: Data, maxSide: Int) throws -> JSONValue {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil), CGImageSourceGetCount(source) > 0 else {
            throw Failure("macOS couldn't read this picture.")
        }
        let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
        let width = properties?[kCGImagePropertyPixelWidth] as? Int ?? 0, height = properties?[kCGImagePropertyPixelHeight] as? Int ?? 0
        let side = min(max(16, maxSide), max(width, height) > 0 ? max(width, height) : maxSide)
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceThumbnailMaxPixelSize: side,
                                        kCGImageSourceCreateThumbnailWithTransform: true]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { throw Failure("macOS couldn't read this picture.") }
        let output = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(output, UTType.png.identifier as CFString, 1, nil) else { throw Failure("PNG") }
        CGImageDestinationAddImage(destination, image, nil)
        guard CGImageDestinationFinalize(destination) else { throw Failure("macOS couldn't convert this picture.") }
        return .object(["png": .string((output as Data).base64EncodedString()), "width": .number(Double(image.width)),
                        "height": .number(Double(image.height))])
    }

    // MARK: Probes

    static func probeOpen(_ path: String) -> JSONValue {
        let descriptor = open(path, O_RDONLY)
        let error = errno
        if descriptor >= 0 { close(descriptor) }
        return .object(["opened": .bool(descriptor >= 0), "errno": .number(Double(descriptor >= 0 ? 0 : error))])
    }

    static func probeWrite(_ path: String) -> JSONValue {
        let descriptor = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0o600)
        let error = errno
        if descriptor >= 0 { close(descriptor) }
        return .object(["opened": .bool(descriptor >= 0), "errno": .number(Double(descriptor >= 0 ? 0 : error))])
    }

    static func probeConnect(_ host: String, port: UInt16) -> JSONValue {
        let sock = socket(AF_INET, SOCK_STREAM, 0)
        guard sock >= 0 else { return .object(["connected": .bool(false), "errno": .number(Double(errno)), "stage": .string("socket")]) }
        defer { close(sock) }
        var address = sockaddr_in()
        address.sin_family = sa_family_t(AF_INET)
        address.sin_port = port.bigEndian
        address.sin_addr.s_addr = inet_addr(host)
        let result = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(sock, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
        }
        let error = errno
        // A name lookup must fail too (no DNS).
        var info: UnsafeMutablePointer<addrinfo>?
        let lookup = getaddrinfo("example.com", "443", nil, &info)
        if let info { freeaddrinfo(info) }
        return .object(["connected": .bool(result == 0), "errno": .number(Double(result == 0 ? 0 : error)),
                        "resolved": .bool(lookup == 0)])
    }

    static func probeSpawn() -> JSONValue {
        var pid: pid_t = 0
        let argv: [UnsafeMutablePointer<CChar>?] = [strdup("/bin/echo"), nil]
        defer { argv.forEach { free($0) } }
        let status = posix_spawn(&pid, "/bin/echo", nil, nil, argv, nil)
        if status == 0 { var code: Int32 = 0; waitpid(pid, &code, 0) }
        return .object(["spawned": .bool(status == 0), "errno": .number(Double(status))])
    }
}

// MARK: The runtime's isolated entry points

extension Isolated {
    /// Web-page metadata (`<title>`, `<meta>`), parsed in the helper.
    static func metadata(_ html: Data) async throws -> [String: String] {
        let result = try await run("html.metadata", data: html, limits: .init(seconds: 10, memoryBytes: 400_000_000))
        return (result.objectValue ?? [:]).compactMapValues(\.stringValue)
    }

    /// Any picture as PNG (≤ `maxSide`), decoded in the helper; nil when it isn't one.
    static func pngWithSize(_ data: Data, maxSide: Int) async -> (png: Data, width: Double, height: Double)? {
        guard let result = try? await run("image.png", data: data, args: .object(["maxSide": .number(Double(maxSide))]),
                                          limits: .init(seconds: 20, memoryBytes: 1_200_000_000)),
              let base64 = result["png"]?.stringValue, let png = Data(base64Encoded: base64) else { return nil }
        return (png, result["width"]?.doubleValue ?? 320, result["height"]?.doubleValue ?? 240)
    }

    /// A line of black text on white, drawn with Core Text (no window server).
    static func warmPicture() throws -> Data {
        let width = 520, height = 120
        guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                                      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
        else { throw IsolatedJobs.Failure("couldn't draw") }
        context.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        let font = CTFontCreateUIFontForLanguage(.system, 34, nil) ?? CTFontCreateWithName("Helvetica" as CFString, 34, nil)
        let text = NSAttributedString(string: "Lima reads text 42", attributes: [.init(kCTFontAttributeName as String): font,
                                                                                .init(kCTForegroundColorAttributeName as String): CGColor(red: 0, green: 0, blue: 0, alpha: 1)])
        context.textPosition = CGPoint(x: 16, y: 40)
        CTLineDraw(CTLineCreateWithAttributedString(text), context)
        guard let image = context.makeImage() else { throw IsolatedJobs.Failure("couldn't draw") }
        let png = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(png, UTType.png.identifier as CFString, 1, nil) else { throw IsolatedJobs.Failure("couldn't encode") }
        CGImageDestinationAddImage(destination, image, nil)
        guard CGImageDestinationFinalize(destination) else { throw IsolatedJobs.Failure("couldn't encode") }
        return png as Data
    }

    static func ocr(_ png: Data) async throws -> [OCRLine] {
        try await run("image.ocr", data: png, limits: .init(seconds: 60, memoryBytes: 2_000_000_000)).decode(as: [OCRLine].self)
    }

    static func extractText(_ png: Data) async throws -> TextExtraction.Result {
        try await run("image.text", data: png, limits: .init(seconds: 60, memoryBytes: 2_000_000_000)).decode(as: TextExtraction.Result.self)
    }
}
