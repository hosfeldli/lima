import Foundation
import ImageIO
import LimaProtocol
import Vision

/// Visual Text Extraction: what a screenshot says, read on this Mac with
/// macOS text recognition, shaped as plain text, a table, links, QR codes,
/// numbers, code or a document. Nothing is uploaded; QR codes are decoded,
/// never opened.
enum TextExtraction {
    struct Result: Codable, Sendable {
        var text: String
        var document: String
        var table: [[String]]
        var urls: [String]
        var qr: [String]
        var numbers: [String]
        var code: String
        var language: String?
        /// Lines recognized with low confidence (worth checking).
        var uncertain: [String]
        var lines: [OCRLine]
    }

    /// Runs in the isolated helper (`IsolatedJobs` "image.text"); the
    /// runtime calls `Isolated.extractText`.
    static func extractInProcess(png: Data) throws -> Result {
        let lines = try CaptureService.recognizeInProcess(png: png)
        return shape(lines, qr: (try? barcodes(png: png)) ?? [])
    }

    static func barcodes(png: Data) throws -> [String] {
        guard let source = CGImageSourceCreateWithData(png as CFData, nil),
              let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { return [] }
        let request = VNDetectBarcodesRequest()
        try VNImageRequestHandler(cgImage: image).perform([request])
        return (request.results ?? []).compactMap(\.payloadStringValue).reduce(into: []) { if !$0.contains($1) { $0.append($1) } }
    }

    /// Groups recognized pieces into rows (pieces whose vertical centers are
    /// close), left to right.
    static func rows(_ lines: [OCRLine]) -> [[OCRLine]] {
        let sorted = lines.sorted { $0.y + $0.height / 2 < $1.y + $1.height / 2 }
        var rows: [[OCRLine]] = []
        for line in sorted {
            let center = line.y + line.height / 2
            if let last = rows.last, let anchor = last.first, abs(anchor.y + anchor.height / 2 - center) < max(4, min(anchor.height, line.height) * 0.5) {
                rows[rows.count - 1].append(line)
            } else { rows.append([line]) }
        }
        return rows.map { $0.sorted { $0.x < $1.x } }
    }

    static func shape(_ lines: [OCRLine], qr: [String]) -> Result {
        let grouped = rows(lines)
        let rowTexts = grouped.map { $0.map(\.text).joined(separator: " ") }
        // Plain text: rows in order; a blank line where the gap between rows
        // is clearly larger than a line.
        var text: [String] = []
        var document: [String] = []
        let typical = lines.map(\.height).sorted().dropFirst(lines.count / 4).first ?? 12
        for (index, row) in grouped.enumerated() {
            if index > 0, let previous = grouped[index - 1].first, let current = row.first, current.y - (previous.y + previous.height) > typical * 0.9 {
                text.append("")
                document.append("")
            }
            let line = rowTexts[index]
            text.append(line)
            // Document: taller lines are headings; bullets become list items.
            let height = row.map(\.height).max() ?? typical
            if height > typical * 1.45, line.count < 90 { document.append("## " + line) }
            else if let bullet = line.range(of: #"^\s*([•·▪◦‣\-–*]|\d+[.)])\s+"#, options: .regularExpression) {
                let marker = line[bullet].contains(where: \.isNumber) ? "1. " : "- "
                document.append(marker + line[bullet.upperBound...])
            } else { document.append(line) }
        }
        // Table: split each row where pieces are far apart, and keep rows
        // that have the most common number of cells.
        let cells = grouped.map { row -> [String] in
            var out: [String] = []
            var current = ""
            var right: Double = -1
            for piece in row {
                if right >= 0, piece.x - right > max(typical * 1.2, 18) { out.append(current); current = piece.text }
                else { current = current.isEmpty ? piece.text : current + " " + piece.text }
                right = piece.x + piece.width
            }
            out.append(current)
            return out.map { $0.trimmingCharacters(in: .whitespaces) }
        }
        let counts: [Int: [Int]] = Dictionary(grouping: cells.map(\.count).filter { $0 > 1 }, by: { $0 })
        let common: Int? = counts.max { $0.value.count < $1.value.count }?.key
        let widths: Int = common ?? 1
        var table: [[String]] = []
        if widths > 1 {
            for row in cells where row.count >= widths - 1 {
                table.append(row.count < widths ? row + Array(repeating: "", count: widths - row.count) : Array(row.prefix(widths)))
            }
        }
        let all = text.joined(separator: "\n")
        var urls: [String] = []
        if let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue) {
            for match in detector.matches(in: all, range: NSRange(all.startIndex..., in: all)) {
                guard let url = match.url?.absoluteString, ["http", "https", "mailto"].contains(match.url?.scheme?.lowercased() ?? ""), !urls.contains(url) else { continue }
                urls.append(url)
            }
        }
        let numberPattern = try! NSRegularExpression(pattern: #"[-+]?[$€£¥]?\d{1,3}(?:[,\s]\d{3})*(?:\.\d+)?%?|[-+]?[$€£¥]?\d+(?:\.\d+)?%?"#)
        let numbers = numberPattern.matches(in: all, range: NSRange(all.startIndex..., in: all)).compactMap { Range($0.range, in: all).map { String(all[$0]).trimmingCharacters(in: .whitespaces) } }
            .filter { $0.contains(where: \.isNumber) }
        return Result(text: all, document: document.joined(separator: "\n"), table: table, urls: urls, qr: qr, numbers: Array(numbers.prefix(200)),
                      code: all, language: language(of: all), uncertain: lines.filter { $0.confidence < 0.5 }.map(\.text), lines: lines)
    }

    /// A guess at a code sample's language, from telltale words.
    static func language(of text: String) -> String? {
        let signs: [(String, [String])] = [
            ("Swift", ["func ", "let ", "guard ", "import Foundation", "struct ", "-> "]), ("Python", ["def ", "import ", "self.", "elif ", "None", "print("]),
            ("JavaScript", ["const ", "function ", "=>", "console.log", "let ", "document."]), ("TypeScript", ["interface ", ": string", ": number", "export type"]),
            ("HTML", ["<div", "</", "<html", "class=\""]), ("CSS", ["{", "}", ": ", "px;", "color:"]), ("SQL", ["SELECT ", " FROM ", "WHERE ", "INSERT INTO"]),
            ("Shell", ["$ ", "sudo ", "cd ", "echo ", "npm ", "brew "]), ("JSON", ["{\"", "\": ", "[{"]),
        ]
        let scored = signs.map { ($0.0, $0.1.filter { text.contains($0) }.count) }.filter { $0.1 >= 2 }.sorted { $0.1 > $1.1 }
        return scored.first?.0
    }
}

extension Runtime {
    func registerExtraction() {
        // Reads a capture from the Studio tray (or a PNG you pass); the user
        // only, like every capture method.
        register("capture.extract") { params, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "only you can read your screen") }
            let png: Data
            if let id = params.optionalString("id") {
                guard let record = await CaptureService.shared.get(id), let data = Data(base64Encoded: record.pngBase64) else { throw BridgeError(.badRequest, "That capture is gone. Take it again.") }
                png = data
            } else {
                guard let data = Data(base64Encoded: try params.string("png")), data.count < 40_000_000 else { throw BridgeError(.badRequest, "png must be base64") }
                png = data
            }
            do { return try JSONValue.from(try await Isolated.extractText(png)) } catch let failure as Isolated.Failure { throw failure.bridge }
        }
    }
}
