import Foundation
import Testing
@testable import LimaRuntime

/// A seeded generator (SplitMix64), so a failing input repeats.
struct SeededRandom: RandomNumberGenerator {
    var state: UInt64
    mutating func next() -> UInt64 {
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
    }
}

/// An expression and the value it must have, built together.
private func expression(_ random: inout SeededRandom, depth: Int = 0) -> (String, Double) {
    if depth > 3 || (depth > 0 && Int.random(in: 0..<10, using: &random) < 3) {
        let value = Double(Int.random(in: 0...999, using: &random)) / [1.0, 1, 10, 100].randomElement(using: &random)!
        return (String(value), value)
    }
    let (a, x) = expression(&random, depth: depth + 1)
    let (b, y) = expression(&random, depth: depth + 1)
    switch ["+", "-", "×", "÷"].randomElement(using: &random)! {
    case "+": return ("(\(a)) + (\(b))", x + y)
    case "-": return ("(\(a)) − (\(b))", x - y)
    case "×": return ("(\(a)) × (\(b))", x * y)
    default: return y == 0 ? ("(\(a)) + (\(b))", x + y) : ("(\(a)) ÷ (\(b))", x / y)
    }
}

@Test func theCalculatorAgreesWithArithmeticOnGeneratedSums() {
    var random = SeededRandom(state: 2026)
    for _ in 0..<2000 {
        let (text, expected) = expression(&random)
        // The shared calculator answers sums, not a bare number, and reads up to 200 characters.
        guard expected.isFinite, abs(expected) < 1e12, text.count <= 200 else { continue }
        let value = Calculator.evaluate(text)
        #expect(value != nil, "\(text)")
        if let value { #expect(abs(value - expected) <= 1e-9 * max(1, abs(expected)), "\(text) = \(value), expected \(expected)") }
    }
}

@Test func theCalculatorNeverCrashesOrAnswersNonsenseOnJunk() {
    var random = SeededRandom(state: 3)
    let pieces = ["1", "2.5", "+", "-", "*", "/", "^", "(", ")", "%", " ", "−", "×", "÷", ".", "1.2.3", "9e9", "a", "😀", "((", "))", "1e999"]
    for _ in 0..<5000 {
        let text = (0..<Int.random(in: 0...30, using: &random)).map { _ in pieces.randomElement(using: &random)! }.joined()
        if let value = Calculator.evaluate(text) { #expect(value.isFinite, "\(text) gave \(value)") }
    }
    // Deep nesting is an answer or nil, never a stack overflow.
    #expect(Calculator.evaluate(String(repeating: "(", count: 5000) + "1" + String(repeating: ")", count: 5000)) == nil)
}
