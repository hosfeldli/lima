import Foundation
import Testing
@testable import LimaRuntime

struct TextExtractionTests {
    func line(_ text: String, x: Double, y: Double, width: Double = 60, height: Double = 12, confidence: Float = 0.95) -> OCRLine {
        OCRLine(text: text, confidence: confidence, x: x, y: y, width: width, height: height)
    }

    @Test func rowsBecomeTextTablesAndDocuments() {
        let lines = [
            line("Quarterly results", x: 10, y: 10, width: 200, height: 22),
            line("Region", x: 10, y: 50), line("Sales", x: 200, y: 51), line("Growth", x: 380, y: 50),
            line("North", x: 10, y: 70), line("$1,200", x: 200, y: 70), line("12%", x: 380, y: 71),
            line("South", x: 10, y: 90), line("$950", x: 200, y: 90), line("-3%", x: 380, y: 90, confidence: 0.3),
            line("• See https://example.com/report for details", x: 10, y: 140, width: 300),
        ]
        let result = TextExtraction.shape(lines, qr: ["WIFI:S:Home;;"])
        #expect(result.text.hasPrefix("Quarterly results\n\nRegion Sales Growth\nNorth $1,200 12%"))
        #expect(result.table == [["Region", "Sales", "Growth"], ["North", "$1,200", "12%"], ["South", "$950", "-3%"]])
        #expect(result.document.hasPrefix("## Quarterly results"))
        #expect(result.document.contains("- See https://example.com/report for details"))
        #expect(result.urls == ["https://example.com/report"])
        #expect(result.numbers.contains("$1,200") && result.numbers.contains("12%"))
        #expect(result.uncertain == ["-3%"])
        #expect(result.qr == ["WIFI:S:Home;;"])
    }

    @Test func codeGetsALanguageGuess() {
        #expect(TextExtraction.language(of: "def main():\n    print(self.name)\n    return None") == "Python")
        #expect(TextExtraction.language(of: "Dear team, see you Friday.") == nil)
    }
}
