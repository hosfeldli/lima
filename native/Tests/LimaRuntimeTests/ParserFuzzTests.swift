import CryptoKit
import Foundation
import Testing
@testable import LimaProtocol
@testable import LimaRuntime
import LimaSearch

/// Fuzz-style tests for the native code that reads files and addresses from
/// outside Lima: link previews (a page's <head>, its address), crash reports,
/// the signed update feed and the files beside it, the update's chunk
/// manifest and Search's query parser. Thousands of inputs from a fixed seed
/// (LIMA_FUZZ_RUNS to run more), mixing random bytes with mutations of real
/// inputs; each checks that nothing traps, hangs or answers outside its
/// rules, whatever the input.
private let runs = Int(ProcessInfo.processInfo.environment["LIMA_FUZZ_RUNS"] ?? "") ?? 600

private let alphabet = Array("<>\"'=/ &#;:.-_%@[]{}()\\\n\t\r\u{0}\u{202E}\u{FEFF}aZ09xé漢🙂")

private func noise(_ random: inout SeededRandom, upTo length: Int = 200) -> String {
    String((0..<Int.random(in: 0...length, using: &random)).map { _ in alphabet.randomElement(using: &random)! })
}

/// A real input with a few characters inserted, deleted or swapped.
private func mutate(_ text: String, _ random: inout SeededRandom) -> String {
    var characters = Array(text)
    for _ in 0..<Int.random(in: 1...6, using: &random) {
        let index = characters.isEmpty ? 0 : Int.random(in: 0..<characters.count, using: &random)
        switch Int.random(in: 0..<3, using: &random) {
        case 0: characters.insert(contentsOf: Array(noise(&random, upTo: 12)), at: min(index, characters.count))
        case 1: if !characters.isEmpty { characters.remove(at: index) }
        default: if !characters.isEmpty { characters[index] = alphabet.randomElement(using: &random)! }
        }
    }
    return String(characters)
}

private let pages = [
    #"<html><head><title>A &amp; B</title><meta property="og:title" content="Hello &#x26; bye"><meta name='description' content=x></head><body>"#,
    #"<head><meta content="no name"><meta name="twitter:image" content="https://example.com/a.png"><title><b>bold</b> title</title>"#,
    "<title>unterminated",
]

@Test func linkPreviewsReadAnyPageWithoutTrapping() {
    var random = SeededRandom(state: 0x11)
    for run in 0..<runs {
        let html = run % 3 == 0 ? noise(&random, upTo: 400) : mutate(pages.randomElement(using: &random)!, &random)
        let values = LinkPreviews.metadata(html)
        for (key, value) in values {
            #expect(key == key.lowercased(), "keys are lowercased: \(key)")
            #expect(value.count <= html.count * 4 + 8)
        }
        _ = LinkPreviews.decode(html)
    }
    #expect(LinkPreviews.metadata(pages[0])["title"] == "A & B")
    #expect(LinkPreviews.metadata(pages[0])["og:title"] == "Hello & bye")
}

@Test func onlyHTTPSAndLoopbackAddressesArePreviewed() {
    var random = SeededRandom(state: 0x12)
    let seeds = ["https://example.com/a?b#c", "http://127.0.0.1:8080/", "http://user:pw@example.com/", "file:///etc/passwd",
                 "javascript:alert(1)", "https://[::1]/", "http://example.com/", "ftp://x/"]
    for _ in 0..<runs {
        let text = Bool.random(using: &random) ? mutate(seeds.randomElement(using: &random)!, &random) : noise(&random, upTo: 60)
        guard let url = URL(string: text) else { continue }
        if LinkPreviews.allowed(url) {
            #expect(url.scheme == "https" || (url.scheme == "http" && ["localhost", "127.0.0.1", "::1", "[::1]"].contains(url.host?.lowercased() ?? "")),
                    "\(text)")
            #expect(url.user == nil && url.password == nil)
        }
    }
    #expect(!LinkPreviews.allowed(URL(string: "file:///etc/passwd")!))
    #expect(!LinkPreviews.allowed(URL(string: "http://user:pw@example.com/")!))
}

@Test func localAddressesAreRecognizedInEveryForm() {
    var random = SeededRandom(state: 0x13)
    for _ in 0..<runs {
        let octets = (0..<4).map { _ in Int.random(in: 0...255, using: &random) }
        let address = octets.map(String.init).joined(separator: ".")
        let expected = octets[0] == 0 || octets[0] == 10 || octets[0] == 127 || (octets[0] == 169 && octets[1] == 254)
            || (octets[0] == 172 && (16...31).contains(octets[1])) || (octets[0] == 192 && octets[1] == 168)
            || (octets[0] == 100 && (64...127).contains(octets[1])) || octets[0] >= 224
        #expect(LinkPreviews.isLocalAddress(address) == expected, "\(address)")
        #expect(LinkPreviews.isLocalAddress("::ffff:\(address)") == expected, "mapped \(address)")
        _ = LinkPreviews.isLocal(noise(&random, upTo: 40))
    }
    #expect(LinkPreviews.isLocal("printer.local") && LinkPreviews.isLocal("intranet") && !LinkPreviews.isLocal("example.com"))
}

@Test func crashReportsOfAnyShapeYieldOnlyWellFormedFrames() {
    var random = SeededRandom(state: 0x14)
    let real = """
    {"app_name":"lima-host"}
    {"threads":[{"triggered":true,"frames":[{"imageOffset":74565,"imageIndex":0},{"imageOffset":-1,"imageIndex":1},{"imageIndex":7}]}],"usedImages":[{"uuid":"AB","name":"lima host"},{"uuid":"CD"}]}
    """
    let shape = try! NSRegularExpression(pattern: #"^[A-Za-z0-9._-]+\+0x[0-9a-f]+ \([0-9A-F-]+\)$"#)
    for run in 0..<runs {
        let text = run % 4 == 0 ? noise(&random, upTo: 300) : mutate(real, &random)
        for frame in CrashFrames.frames(text) {
            #expect(shape.firstMatch(in: frame, range: NSRange(frame.startIndex..., in: frame)) != nil, "\(frame)")
        }
    }
    #expect(CrashFrames.frames(real).first == "lima_host+0x12345 (AB)")
}

@Test func theFeedAndItsSignedFilesRefuseEverythingButTheRealThing() throws {
    var random = SeededRandom(state: 0x15)
    let key = Curve25519.Signing.PrivateKey()
    let configuration = UpdateConfiguration(feedURL: URL(string: "https://updates.example.com/stable/latest.json")!, publicKey: key.publicKey,
                                            app: URL(fileURLWithPath: "/Applications/Lima.app"), bundleIdentifier: "dev.lima.browser", build: 1)
    let good = Data(#"{"schemaVersion":1,"serial":3,"features":{"x":"off"}}"#.utf8)
    let signature = Data(try key.signature(for: good).base64EncodedString().utf8)
    #expect(SignedFeedFiles.verify(good, signature: signature, key: key.publicKey) != nil)
    for _ in 0..<runs {
        // Changed bytes under the real signature, or noise as a signature: never accepted.
        let bytes = Data(mutate(String(decoding: good, as: UTF8.self), &random).utf8)
        if bytes != good { #expect(SignedFeedFiles.verify(bytes, signature: signature, key: key.publicKey) == nil) }
        #expect(SignedFeedFiles.verify(good, signature: Data(noise(&random, upTo: 90).utf8), key: key.publicKey) == nil)
        // Any feed, even signed, decodes or throws; it never traps.
        let feed = Data(mutate(#"{"schemaVersion":1,"channel":"stable","version":"1.0.1","build":2,"minimumSystemVersion":"14.0","url":"https://updates.example.com/stable/z.zip","sha256":"\#(String(repeating: "a", count: 64))","bytes":10,"engine":"","commit":"","publishedAt":"2026-01-01T00:00:00Z"}"#, &random).utf8)
        let signed = Data(try key.signature(for: feed).base64EncodedString().utf8)
        if let parsed = try? UpdateVerifier.feed(feed, signature: signed, configuration: configuration) {
            #expect(parsed.build > configuration.build && URL(string: parsed.url)?.host == "updates.example.com")
        }
        _ = try? JSONDecoder().decode(ChunkManifest.self, from: Data(noise(&random, upTo: 200).utf8))
        _ = RolloutState((try? JSONDecoder().decode(JSONValue.self, from: Data(noise(&random, upTo: 40).utf8)))?.objectValue)
    }
}

@Test func sharedSiteFixesAreOnlyEverASiteAndAKnownFix() {
    var random = SeededRandom(state: 0x16)
    for _ in 0..<runs {
        let site = Bool.random(using: &random) ? mutate("shop.example.com", &random) : noise(&random, upTo: 30)
        let fix = ["dns", "dns+tracking", "adblock+connections+dns+tracking", noise(&random, upTo: 12)].randomElement(using: &random)!
        guard let json = SiteFixShare.payload(site: site, fix: fix) else { continue }
        let object = try? JSONSerialization.jsonObject(with: json) as? [String: Any]
        #expect(Set(object?.keys ?? [:].keys) == ["schema", "site", "fix"])
        #expect((object?["site"] as? String)?.allSatisfy { $0.isLetter || $0.isNumber || $0 == "." || $0 == "-" } == true)
    }
}

@Test func searchQueriesOfAnyTextParse() {
    var random = SeededRandom(state: 0x17)
    for _ in 0..<runs {
        let query = Bool.random(using: &random) ? mutate(["web: lima browser", "> settings", "notes about cats", "=2+2"].randomElement(using: &random)!, &random)
            : noise(&random, upTo: 80)
        _ = SearchIntent.parse(query)
    }
}
