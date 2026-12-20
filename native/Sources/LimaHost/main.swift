import Foundation
import LimaAuthorization
import LimaProtocol
import LimaRuntime

let arguments = Array(CommandLine.arguments.dropFirst())

switch arguments.first {
case "daemon":
    await Daemon.run()
case "isolate":
    // Risky file work in a sandbox (see Isolation.swift).
    IsolatedWorker.main(Array(arguments.dropFirst()))
case "clipboard-shortcut":
    ClipboardShortcut.run()
case "--stdio":
    StdioRelay.run()
case "mcp":
    MCPServer.run()
case "unlock-card":
    UnlockCardPanel.run()
case "unlock-card-preview":
    // Development: the unlock card's layout as a PNG, nothing shown.
    guard arguments.count >= 2 else { print("usage: lima-host unlock-card-preview <out.png> [light|dark] [password]"); exit(64) }
    await MainActor.run {
        UnlockCardController.preview(to: URL(fileURLWithPath: arguments[1]), dark: arguments.dropFirst(2).contains("dark"),
                                     password: arguments.dropFirst(2).contains("password"))
    }
case "key-store":
    // In the helper app only: the data key and secrets key's keychain item.
    KeyStoreHelper.run()
case "icloud-account":
    // In the helper app only: a hash of this Mac's iCloud account, for pairing (SyncRelay.swift).
    await ICloudAccountHelper.run()
case "color-pick":
    ColorPicker.run()
case "shortcut":
    // Development builds only: the runtime gives the shortcuts origin to
    // Lima's helper app alone, as macOS starts it for a Shortcut. A release
    // build has no command line that runs Shortcuts actions.
    #if DEBUG
    await ShortcutsHost.runCommand(Array(arguments.dropFirst()))
    #else
    FileHandle.standardError.write(Data("lima-host shortcut is only in development builds. Run Lima's actions from the Shortcuts app.\n".utf8))
    exit(64)
    #endif
case "spotlight":
    // The runtime's changes to the notes you show in Spotlight.
    await SpotlightHost.runCommand()
case nil where Bundle.main.bundleIdentifier?.hasSuffix(".helper") == true:
    // macOS started the helper app to run an Apple Shortcuts action or to
    // open a Spotlight result.
    ShortcutsHost.runApp()
case "chunk-manifest":
    // Release tooling: lima-host chunk-manifest <Lima.app> <out-directory>
    guard arguments.count == 3 else { print("usage: lima-host chunk-manifest <app> <out>"); exit(64) }
    let out = URL(fileURLWithPath: arguments[2])
    do {
        let manifest = try ChunkManifest.make(app: URL(fileURLWithPath: arguments[1]), chunkDirectory: out.appendingPathComponent("chunks"))
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        try encoder.encode(manifest).write(to: out.appendingPathComponent("manifest.json"))
        let packed = manifest.sizes.values.reduce(0) { $0 + ($1.last ?? 0) }
        print("\(manifest.files.count) files, \(manifest.sizes.count) chunks, \(packed / 1_048_576) MB compressed")
    } catch {
        FileHandle.standardError.write(Data("chunk-manifest: \(error)\n".utf8))
        exit(1)
    }
case "chunk-assemble":
    // Release check: lima-host chunk-assemble <manifest-dir> <installed.app> <out.app>
    guard arguments.count == 4 else { print("usage: lima-host chunk-assemble <dir> <installed> <out>"); exit(64) }
    do {
        let dir = URL(fileURLWithPath: arguments[1])
        let manifest = try JSONDecoder().decode(ChunkManifest.self, from: Data(contentsOf: dir.appendingPathComponent("manifest.json")))
        let installed = ChunkUpdate.index(URL(fileURLWithPath: arguments[2]))
        let plan = manifest.download(from: installed)
        let total = manifest.sizes.values.reduce(0) { $0 + ($1.last ?? 0) }
        try await ChunkUpdate.assemble(manifest, into: URL(fileURLWithPath: arguments[3]), installed: installed) { digest in
            try Data(contentsOf: dir.appendingPathComponent("chunks/\(digest).z"))
        }
        print("downloaded \(plan.chunks.count) of \(manifest.sizes.count) chunks: \(plan.bytes / 1_048_576) MB of \(total / 1_048_576) MB")
    } catch {
        FileHandle.standardError.write(Data("chunk-assemble: \(error)\n".utf8))
        exit(1)
    }
case "apply-update":
    UpdateApplier.run(Array(arguments.dropFirst()))
case "call":
    // Developer utility: lima-host call <method> ['{"json":"params"}']
    guard arguments.count >= 2 else { print("usage: lima-host call <method> [json]"); exit(64) }
    let params = arguments.count > 2 ? try JSONDecoder().decode(JSONValue.self, from: Data(arguments[2].utf8)) : nil
    do {
        // Developer utility. Release builds always use the least-privileged
        // origin; the runtime rejects a claimed browser origin regardless.
        #if DEBUG
        let origin = ActionOrigin(rawValue: ProcessInfo.processInfo.environment["LIMA_CALL_ORIGIN"] ?? "mcp") ?? .mcp
        #else
        let origin = ActionOrigin.mcp
        #endif
        let client = try RuntimeClient.connect(origin: origin)
        let result = try client.call(arguments[1], params: params)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        print(String(decoding: try encoder.encode(result), as: UTF8.self))
    } catch {
        FileHandle.standardError.write(Data("\(error)\n".utf8))
        exit(1)
    }
case "handoff-peer":
    // Packaged checks: a second Mac's runtime for Send Tabs to Your Macs.
    await HandoffPeerFixture.run()
case "seed-legacy-fixture":
    // Test fixtures: lima-host seed-legacy-fixture <records.json>, with
    // LIMA_DATA_DIR and LIMA_KEY_FILE naming a test runtime.
    guard arguments.count == 2, let keyFile = ProcessInfo.processInfo.environment["LIMA_KEY_FILE"],
          ProcessInfo.processInfo.environment["LIMA_DATA_DIR"] != nil else {
        print("usage: LIMA_DATA_DIR=… LIMA_KEY_FILE=… lima-host seed-legacy-fixture <records.json>"); exit(64)
    }
    do {
        let records = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: URL(fileURLWithPath: arguments[1])))
        try await LegacyFixture.seed(data: RuntimePaths.resolve().data, keyFile: URL(fileURLWithPath: keyFile), records: records)
    } catch {
        FileHandle.standardError.write(Data("seed-legacy-fixture: \(error)\n".utf8))
        exit(1)
    }
case "journal-torture":
    // Tests only (JournaledFileKillTests): lima-host journal-torture <file> replace|append
    // writes generation after generation until it's killed.
    guard arguments.count == 3 else { print("usage: lima-host journal-torture <file> replace|append"); exit(64) }
    JournalTorture.run(file: URL(fileURLWithPath: arguments[1]), append: arguments[2] == "append")
case "--version":
    print("lima-host \(limaRuntimeVersion) (bridge protocol v\(limaBridgeProtocolVersion))")
default:
    FileHandle.standardError.write(Data("""
    usage: lima-host <command>
      daemon      run the Lima runtime (normally started automatically or by launchd)
      --stdio     browser bridge relay (used by Lima Browser)
      mcp         MCP server over stdio for external clients
      call        call a runtime method (development)

    """.utf8))
    exit(64)
}
