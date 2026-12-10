import CryptoKit
import Foundation
import LimaProtocol

/// Report Issue: a problem report you preview line by line and send to
/// Lima's report service yourself. Nothing is sent until you press Send.
///
/// The report goes as gzipped JSON over HTTPS to one address
/// (`ReportUpload.endpoint`), pinned to Lima's report service. It carries
/// only what the preview showed: no install ID, no account, no cookies.
/// The service keeps it privately for 90 days and answers with a reference
/// ("LIMA-7K3QFM") you can quote.
enum ReportUpload {
    /// Lima's report service (services/report-intake).
    static let endpoint = "https://lima-report-intake-1073810098343.us-east1.run.app/v1/reports"
    /// The proof of work a report carries, so bots can't flood the service.
    static let proofBits = 18
    static let maxBytes = 2_000_000
    static let referencePattern = #"^LIMA-[0-9A-Z]{6}$"#

    /// The address reports go to: the constant above, or (for Lima's own
    /// tests) LIMA_REPORT_ENDPOINT when it is the report service or a server
    /// on this Mac.
    static func url(environment: [String: String] = ProcessInfo.processInfo.environment) throws -> URL {
        let text = environment["LIMA_REPORT_ENDPOINT"] ?? endpoint
        guard let url = URL(string: text), allowed(url) else {
            throw BridgeError(.badRequest, "Reports go only to Lima's report service.")
        }
        return url
    }

    /// HTTPS to Lima's domain or its Cloud Run service; plain HTTP only to this Mac.
    static func allowed(_ url: URL) -> Bool {
        guard let host = url.host?.lowercased(), url.user == nil, url.password == nil, url.query == nil else { return false }
        switch url.scheme?.lowercased() {
        case "https":
            return host == "reports.lima.liamhosfeld.com" || (host.hasPrefix("lima-report-intake-") && host.hasSuffix(".run.app"))
        case "http":
            return ["127.0.0.1", "localhost", "::1"].contains(host)
        default:
            return false
        }
    }

    // MARK: The payload

    /// A character that could steer a terminal or reorder what a reader sees:
    /// C0 and C1 controls, DEL and the bidirectional overrides. The intake
    /// refuses reports that contain one.
    static func isControl(_ scalar: Unicode.Scalar) -> Bool {
        scalar.value < 0x20 || (0x7F...0x9F).contains(scalar.value)
            || (0x202A...0x202E).contains(scalar.value) || (0x2066...0x2069).contains(scalar.value)
    }

    /// A report as plain text: tabs become spaces, other controls go.
    static func printable(_ section: Support.Section) -> Support.Section {
        func clean(_ text: String) -> String {
            var scalars = String.UnicodeScalarView()
            for scalar in text.unicodeScalars {
                if scalar == "\t" { scalars.append(" ") } else if !isControl(scalar) { scalars.append(scalar) }
            }
            return String(scalars)
        }
        return Support.Section(id: clean(section.id), title: clean(section.title), lines: section.lines.map(clean))
    }

    /// What's sent: exactly the preview's sections (after the lines you
    /// deleted), your reply address if you gave one, and the screenshot if
    /// you chose to include it.
    static func payload(_ params: JSONValue?) throws -> Data {
        let sections = try params.decode("sections", as: [Support.Section].self).map(printable)
        guard !sections.isEmpty, sections.count <= 20 else { throw BridgeError(.badRequest, "A report has 1 to 20 parts.") }
        for section in sections {
            guard section.id.count <= 40, section.title.count <= 120, section.lines.count <= 6000,
                  section.lines.allSatisfy({ $0.utf8.count <= 4000 }) else { throw BridgeError(.badRequest, "That report is too long.") }
        }
        var object: [String: JSONValue] = ["schema": .number(1), "sections": try JSONValue.from(sections)]
        if let reply = params.optionalString("replyTo")?.trimmingCharacters(in: .whitespaces), !reply.isEmpty {
            guard reply.count <= 254, reply.range(of: #"^[^\s@]+@[^\s@]+\.[^\s@]+$"#, options: .regularExpression) != nil else {
                throw BridgeError(.badRequest, "That email address doesn't look right.")
            }
            object["replyTo"] = .string(reply)
        }
        if let shot = params?["screenshot"], shot != .null {
            guard let type = shot["type"]?.stringValue, ["image/jpeg", "image/png"].contains(type),
                  let data = shot["data"]?.stringValue, data.utf8.count <= 1_500_000, Data(base64Encoded: data) != nil else {
                throw BridgeError(.badRequest, "That screenshot can't be sent.")
            }
            object["screenshot"] = .object(["type": .string(type), "data": .string(data)])
        }
        // Inspect Page's diagnostics bundle (a zip you previewed part by part).
        if let attachment = params?["attachment"], attachment != .null {
            guard let name = attachment["name"]?.stringValue, name.count <= 120,
                  name.range(of: #"^[A-Za-z0-9._-]+\.zip$"#, options: .regularExpression) != nil,
                  attachment["type"]?.stringValue == "application/zip",
                  let data = attachment["data"]?.stringValue, data.utf8.count <= 1_500_000,
                  let bytes = Data(base64Encoded: data), bytes.starts(with: [0x50, 0x4B]) else {
                throw BridgeError(.badRequest, "That diagnostics bundle can't be sent.")
            }
            object["attachment"] = .object(["name": .string(name), "type": .string("application/zip"), "data": .string(data)])
        }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        let json = try encoder.encode(JSONValue.object(object))
        guard json.count <= maxBytes * 4 else { throw BridgeError(.badRequest, "That report is too long.") }
        return json
    }

    // MARK: Sending

    /// "<seconds>.<nonce>": SHA-256 of "lima-report-v1:<seconds>:<body hash>:<nonce>"
    /// starts with `bits` zero bits. The service checks it and the time.
    static func proof(for body: Data, bits: Int = proofBits, at time: Date = Date()) -> String {
        let seconds = Int(time.timeIntervalSince1970)
        let digest = SHA256.hash(data: body).map { String(format: "%02x", $0) }.joined()
        let prefix = "lima-report-v1:\(seconds):\(digest):"
        var nonce: UInt64 = 0
        while !leadingZeroBits(SHA256.hash(data: Data((prefix + String(nonce)).utf8)), atLeast: bits) { nonce += 1 }
        return "\(seconds).\(nonce)"
    }

    static func leadingZeroBits(_ digest: SHA256.Digest, atLeast bits: Int) -> Bool {
        var remaining = bits
        for byte in digest {
            if remaining <= 0 { return true }
            if remaining >= 8 { if byte != 0 { return false }; remaining -= 8; continue }
            return byte >> (8 - remaining) == 0
        }
        return remaining <= 0
    }

    /// Uploads `json`, gzipped, and returns the service's reference.
    static func send(_ json: Data, to url: URL) async throws -> String {
        let body = try Gzip.compress(json)
        guard body.count <= maxBytes else { throw BridgeError(.badRequest, "That report is larger than 2 MB. Leave out the screenshot or some logs.") }
        let work: String = await Task.detached(priority: .userInitiated) { () -> String in Self.proof(for: body) }.value
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 30)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("gzip", forHTTPHeaderField: "Content-Encoding")
        request.setValue(work, forHTTPHeaderField: "X-Lima-Proof")
        request.setValue("Lima", forHTTPHeaderField: "User-Agent")
        request.httpBody = body
        // No cookies, no cache, nothing remembered about the service.
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.urlCache = nil
        let session = URLSession(configuration: configuration)
        defer { session.finishTasksAndInvalidate() }
        let data: Data, response: URLResponse
        do { (data, response) = try await session.data(for: request) } catch {
            throw BridgeError(.internalError, "Lima couldn't reach its report service. Check your connection, or save the report instead.")
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        switch status {
        case 200, 201:
            guard let reference = (try? JSONDecoder().decode(JSONValue.self, from: data))?["reference"]?.stringValue,
                  reference.range(of: referencePattern, options: .regularExpression) != nil else {
                throw BridgeError(.internalError, "The report service gave an answer Lima doesn't understand.")
            }
            return reference
        case 413: throw BridgeError(.badRequest, "That report is larger than the service accepts. Leave out the screenshot or some logs.")
        case 429: throw BridgeError(.internalError, "Too many reports were sent from this network just now. Try again in a while, or save the report.")
        default: throw BridgeError(.internalError, "The report service couldn't take the report (\(status)). Save it instead, or email it.")
        }
    }
}

/// gzip (RFC 1952) around Foundation's raw DEFLATE.
enum Gzip {
    static func compress(_ data: Data) throws -> Data {
        let deflated = try (data as NSData).compressed(using: .zlib) as Data
        var out = Data([0x1f, 0x8b, 0x08, 0x00, 0, 0, 0, 0, 0x00, 0xff])
        out.append(deflated)
        var crc = crc32(data).littleEndian
        var size = UInt32(truncatingIfNeeded: data.count).littleEndian
        withUnsafeBytes(of: &crc) { out.append(contentsOf: $0) }
        withUnsafeBytes(of: &size) { out.append(contentsOf: $0) }
        return out
    }

    static func decompress(_ data: Data) throws -> Data {
        guard data.count > 18, data[data.startIndex] == 0x1f, data[data.startIndex + 1] == 0x8b,
              data[data.startIndex + 3] == 0 else { throw BridgeError(.badRequest, "not plain gzip") }
        return try (data.subdata(in: (data.startIndex + 10)..<(data.endIndex - 8)) as NSData).decompressed(using: .zlib) as Data
    }

    private static let table: [UInt32] = (0..<256).map { index -> UInt32 in
        var value = UInt32(index)
        for _ in 0..<8 { value = value & 1 == 1 ? 0xEDB8_8320 ^ (value >> 1) : value >> 1 }
        return value
    }

    static func crc32(_ data: Data) -> UInt32 {
        var crc: UInt32 = 0xFFFF_FFFF
        for byte in data { crc = table[Int((crc ^ UInt32(byte)) & 0xFF)] ^ (crc >> 8) }
        return crc ^ 0xFFFF_FFFF
    }
}

/// A check as Settings passes it back for the report.
private struct ReportCheck: Decodable {
    var name: String
    var state: String
    var detail: String
}

extension Runtime {
    func registerReportIssue() {
        @Sendable func userOnly(_ context: CallContext) throws {
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Only you can do this, from Lima's settings.") }
        }
        // What the browser did, in batches (never per frame): commands, tabs
        // by site, Cleanup, downloads, errors in Lima's own code. `closing`
        // says Lima is quitting normally.
        register("diagnostics.ops") { [unowned self] params, context in
            try Runtime.requireLocalSettings(context)
            journal.add(fromBrowser: params)
            if params?["closing"]?.boolValue == true, let client = context.client { journal.markClosing(client.id) }
            return .null
        }
        // The preview: every part, every line, after redaction.
        register("support.compose") { [unowned self] params, context in
            try userOnly(context)
            let checks = params?["diagnostics"] == nil ? [] : try params.decode("diagnostics", as: [ReportCheck].self)
            let reply = params.optionalString("replyTo")?.trimmingCharacters(in: .whitespaces)
            let sections = Support.reportSections(
                description: String((params.optionalString("description") ?? "").prefix(4000)),
                replyTo: reply?.isEmpty == false ? String(reply!.prefix(254)) : nil,
                includeLogs: params?["includeLogs"]?.boolValue == true, updates: updates.status,
                diagnostics: checks.map { Support.Check(name: $0.name, state: $0.state, detail: $0.detail) },
                operations: params?["includeOperations"]?.boolValue == true ? journal.lines() : nil, hangs: hangWatch)
            return .object(["sections": try JSONValue.from(sections), "endpoint": .string((try? ReportUpload.url().host) ?? "")])
        }
        // Send: exactly the preview you read (with the lines you deleted gone).
        register("support.send") { params, context in
            try userOnly(context)
            let json = try ReportUpload.payload(params)
            let reference = try await ReportUpload.send(json, to: try ReportUpload.url())
            Support.record("report: sent \(reference)")
            return .object(["reference": .string(reference), "bytes": .number(Double(json.count))])
        }
    }
}
