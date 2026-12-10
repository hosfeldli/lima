import Foundation
import Testing
@testable import LimaRuntime

private func procargs(_ arguments: [String], environment: [String]) -> [UInt8] {
    var bytes = withUnsafeBytes(of: Int32(arguments.count).littleEndian) { Array($0) }
    bytes += Array("/Applications/Lima.app/Contents/MacOS/zen".utf8) + [0, 0, 0, 0]
    for string in arguments + environment { bytes += Array(string.utf8) + [0] }
    return bytes
}

@Test func remoteControlFlagsAreReadFromTheEngineLaunch() throws {
    let parsed = try #require(RemoteControlGuard.parse(procargs(["zen", "-profile", "/tmp/x", "--marionette"], environment: ["HOME=/Users/a", "MOZ_HEADLESS=1"])))
    #expect(parsed.arguments == ["zen", "-profile", "/tmp/x", "--marionette"])
    #expect(parsed.environment["MOZ_HEADLESS"] == "1")
    #expect(RemoteControlGuard.isRemoteControlled(arguments: parsed.arguments, environment: parsed.environment))
    #expect(RemoteControlGuard.isRemoteControlled(arguments: ["zen", "-marionette"], environment: [:]))
    #expect(RemoteControlGuard.isRemoteControlled(arguments: ["zen", "--remote-debugging-port=9222"], environment: [:]))
    #expect(RemoteControlGuard.isRemoteControlled(arguments: ["zen", "--Remote-Debugging-Port", "0"], environment: [:]))
    #expect(RemoteControlGuard.isRemoteControlled(arguments: ["zen"], environment: ["MOZ_MARIONETTE": "1"]))
    // A profile or URL that merely mentions the word isn't remote control.
    #expect(!RemoteControlGuard.isRemoteControlled(arguments: ["zen", "-profile", "/tmp/marionette", "https://marionette.example"], environment: [:]))
    #expect(!RemoteControlGuard.isRemoteControlled(arguments: ["--marionette"], environment: [:]))
}

@Test func thisProcessLaunchCanBeRead() throws {
    let launch = try #require(RemoteControlGuard.launch(of: getpid()))
    #expect(launch.arguments.first == CommandLine.arguments.first)
    #expect(launch.environment["PATH"] != nil)
}

@Test func onlyAnIsolatedRuntimeMayRunUnderRemoteControl() throws {
    let home = URL(fileURLWithPath: "/tmp/lrc-\(UUID().uuidString.prefix(8))")
    defer { try? FileManager.default.removeItem(at: home) }
    let yours = home.appendingPathComponent("Library/Application Support/Lima Browser")
    try FileManager.default.createDirectory(at: yours.appendingPathComponent("Runtime"), withIntermediateDirectories: true)
    let test = home.appendingPathComponent("t")
    let isolated = { (environment: [String: String]) in RemoteControlGuard.isIsolatedRuntime(environment: environment, home: home) }
    #expect(isolated(["LIMA_DATA_DIR": test.appendingPathComponent("runtime").path, "LIMA_KEY_FILE": test.appendingPathComponent("key").path]))
    // Your own data, or no key file of its own (your sealed key), is refused.
    #expect(!isolated([:]))
    #expect(!isolated(["LIMA_DATA_DIR": test.path]))
    #expect(!isolated(["LIMA_KEY_FILE": test.appendingPathComponent("key").path]))
    #expect(!isolated(["LIMA_DATA_DIR": yours.appendingPathComponent("Runtime").path, "LIMA_KEY_FILE": test.appendingPathComponent("key").path]))
    #expect(!isolated(["LIMA_DATA_DIR": yours.appendingPathComponent("Runtime/../Runtime").path, "LIMA_KEY_FILE": test.appendingPathComponent("key").path]))
    #expect(!isolated(["LIMA_DATA_DIR": home.path, "LIMA_KEY_FILE": test.appendingPathComponent("key").path]))
    #expect(!isolated(["LIMA_DATA_DIR": test.path, "LIMA_KEY_FILE": yours.appendingPathComponent("Runtime/device-key").path]))
    #expect(!isolated(["LIMA_DATA_DIR": "relative", "LIMA_KEY_FILE": "key"]))
    // A symlink into your data is followed.
    try FileManager.default.createDirectory(at: test, withIntermediateDirectories: true)
    let link = test.appendingPathComponent("link")
    try FileManager.default.createSymbolicLink(at: link, withDestinationURL: yours.appendingPathComponent("Runtime"))
    #expect(!isolated(["LIMA_DATA_DIR": link.path, "LIMA_KEY_FILE": test.appendingPathComponent("key").path]))
    // Long paths fall back to a shared socket in /tmp: fine unless your
    // own runtime's path is long enough to use it too.
    let long = test.appendingPathComponent(String(repeating: "x", count: 120)).path
    #expect(isolated(["LIMA_DATA_DIR": long, "LIMA_KEY_FILE": test.appendingPathComponent("key").path]))
    let longHome = home.appendingPathComponent(String(repeating: "h", count: 60))
    #expect(!RemoteControlGuard.isIsolatedRuntime(environment: ["LIMA_DATA_DIR": long, "LIMA_KEY_FILE": test.appendingPathComponent("key").path], home: longHome))
}

@Test func aSignedRelayRefusesAnEngineStartedWithMarionette() throws {
    // A stand-in engine: a process whose launch arguments carry --marionette.
    let engine = Process()
    engine.executableURL = URL(fileURLWithPath: "/bin/sh")
    engine.arguments = ["-c", "sleep 5; true", "--marionette"]
    try engine.run()
    defer { engine.terminate() }
    Thread.sleep(forTimeInterval: 0.2)
    let refusal = RemoteControlGuard.refusal(parent: engine.processIdentifier, signed: true, environment: [:])
    #expect(refusal?.contains("remote control") == true)
    // Lima's packaged tests: an isolated runtime of their own is allowed.
    let test = URL(fileURLWithPath: "/tmp/lrc-\(UUID().uuidString.prefix(8))")
    #expect(RemoteControlGuard.refusal(parent: engine.processIdentifier, signed: true,
                                       environment: ["LIMA_DATA_DIR": test.appendingPathComponent("runtime").path,
                                                     "LIMA_KEY_FILE": test.appendingPathComponent("key").path]) == nil)
    // Development builds aren't checked.
    #expect(RemoteControlGuard.refusal(parent: engine.processIdentifier, signed: false, environment: [:]) == nil)
}

@Test func developmentBuildsAndOrdinaryLaunchesAreNeverRefused() {
    #expect(RemoteControlGuard.refusal(parent: getpid(), signed: false, environment: [:]) == nil)
    // This test process wasn't started with Marionette.
    #expect(RemoteControlGuard.refusal(parent: getpid(), signed: true, environment: [:]) == nil)
}
