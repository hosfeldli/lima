import Foundation
import LimaStorage

/// The store's data key and the secrets key, kept in Lima's Data Protection
/// keychain item (docs/architecture/secrets.md, "Keys bound to Lima's
/// signature").
///
/// The runtime (`Contents/MacOS/lima-host`) is a bare executable and can't
/// carry a provisioning profile, which that keychain needs. Lima's helper
/// app can: `lima-helper.app/Contents/MacOS/lima-host key-store` reads one
/// request on stdin, answers one line on stdout and exits. It answers only
/// its parent, and only when the parent is this installation's lima-host
/// signed like itself; anything else gets "unavailable", so another app
/// can't run the helper to read the key.
public enum KeyStoreHelper {
    struct Request: Codable {
        /// "read" or "add".
        var op: String
        var account: String
        var key: Data?
    }

    struct Response: Codable {
        /// "ok", "missing", "unavailable" or "failed".
        var status: String
        var key: Data?
        var code: Int32?
        var reason: String?
    }

    /// `lima-host key-store`, in the helper.
    public static func run() -> Never {
        let input = FileHandle.standardInput.readDataToEndOfFile()
        let response = answer(input, parentTrusted: CodeTrust.parentIsLimaHost(),
                              inHelper: Bundle.main.bundleIdentifier?.hasSuffix(".helper") == true,
                              vault: DataProtectionKeychain.signedAccessGroup().map(DataProtectionKeychain.init(accessGroup:)))
        if let data = try? JSONEncoder().encode(response) { FileHandle.standardOutput.write(data + Data("\n".utf8)) }
        exit(0)
    }

    static func answer(_ input: Data, parentTrusted: Bool, inHelper: Bool, vault: KeyVault?) -> Response {
        guard inHelper else { return Response(status: "unavailable", reason: "not Lima's helper app") }
        guard parentTrusted else { return Response(status: "unavailable", reason: "only Lima's runtime may ask") }
        guard let vault else { return Response(status: "unavailable", reason: "this build isn't signed for Lima's keychain item") }
        guard let request = try? JSONDecoder().decode(Request.self, from: input), !request.account.isEmpty, request.account.count < 200 else {
            return Response(status: "failed", reason: "unreadable request")
        }
        do {
            switch request.op {
            case "read":
                guard let key = try vault.read(request.account) else { return Response(status: "missing") }
                return Response(status: "ok", key: key)
            case "add":
                guard let key = request.key, key.count == 32 else { return Response(status: "failed", reason: "not a key") }
                try vault.add(request.account, key)
                return Response(status: "ok")
            default:
                return Response(status: "failed", reason: "unknown request")
            }
        } catch KeyVaultError.unavailable(let reason) {
            return Response(status: "unavailable", reason: reason)
        } catch KeyVaultError.failed(let status) {
            return Response(status: "failed", code: status)
        } catch {
            return Response(status: "failed", reason: "\(error)")
        }
    }
}

/// The runtime's way to the keychain item: one helper run per request,
/// which a launch makes once or twice (the data key and the secrets key are
/// cached in memory after that).
struct HelperKeyVault: KeyVault {
    let helper: String
    var timeout: TimeInterval = 15

    /// The vault for this process: the helper when this build can use the
    /// keychain item, a stand-in that says why not otherwise. Test and
    /// development profiles (`LIMA_KEY_FILE`) never reach it.
    static func standard(environment: [String: String] = ProcessInfo.processInfo.environment) -> KeyVault {
        if environment["LIMA_KEY_FILE"] != nil { return NoKeyVault(reason: "a test profile") }
        guard let helper = CodeTrust.helperExecutable else { return NoKeyVault(reason: "this build has no helper app") }
        // Without Lima's profile the helper has no entitlement, so there's
        // no need to start it just to hear that.
        guard FileManager.default.fileExists(atPath: CodeTrust.helperBundle + "/Contents/embedded.provisionprofile") else {
            return NoKeyVault(reason: "this build isn't signed with Lima's provisioning profile")
        }
        return HelperKeyVault(helper: helper)
    }

    func read(_ account: String) throws -> Data? {
        let response = try ask(.init(op: "read", account: account))
        switch response.status {
        case "ok":
            guard let key = response.key else { throw KeyVaultError.failed(-1) }
            return key
        case "missing": return nil
        default: throw Self.error(response)
        }
    }

    func add(_ account: String, _ key: Data) throws {
        let response = try ask(.init(op: "add", account: account, key: key))
        guard response.status == "ok" else { throw Self.error(response) }
    }

    static func error(_ response: KeyStoreHelper.Response) -> KeyVaultError {
        response.status == "unavailable" ? .unavailable(response.reason ?? "unavailable") : .failed(response.code ?? -1)
    }

    private func ask(_ request: KeyStoreHelper.Request) throws -> KeyStoreHelper.Response {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: helper)
        process.arguments = ["key-store"]
        let input = Pipe(), output = Pipe()
        process.standardInput = input
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        do {
            try process.run()
        } catch {
            throw KeyVaultError.unavailable("Lima's helper app didn't start")
        }
        try? input.fileHandleForWriting.write(contentsOf: JSONEncoder().encode(request))
        try? input.fileHandleForWriting.close()
        let watchdog = DispatchWorkItem { if process.isRunning { process.terminate() } }
        DispatchQueue.global().asyncAfter(deadline: .now() + timeout, execute: watchdog)
        let data = output.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        watchdog.cancel()
        let line = data.split(separator: UInt8(ascii: "\n")).last.map { Data($0) } ?? Data()
        guard let response = try? JSONDecoder().decode(KeyStoreHelper.Response.self, from: line) else {
            throw KeyVaultError.failed(process.terminationStatus == 0 ? -1 : -2)
        }
        return response
    }
}

extension Runtime {
    /// Diagnostics: where the data key and the secrets key are kept.
    func keyStorageCheck() -> Support.Check {
        Self.keyStorageCheck(store: dataKeys as? BoundKeyProvider, secrets: secrets.keyProvider as? BoundKeyProvider)
    }

    static func keyStorageCheck(store: BoundKeyProvider?, secrets: BoundKeyProvider?) -> Support.Check {
        func check(_ state: String, _ detail: String) -> Support.Check {
            Support.Check(id: "keyStorage", name: "Where Lima's keys are kept", state: state, detail: detail)
        }
        guard let store else { return check("unknown", "A test or development profile: the key is in the file it named.") }
        let bindings = [store.binding] + (secrets.map { [$0.binding] } ?? [])
        if bindings.allSatisfy({ $0 == .keychain || $0 == .unknown }) && store.binding == .keychain {
            return check("ok", "In Lima's own keychain item, which only Lima's signed helper can read. Nothing asks for a password.")
        }
        let why = store.note ?? secrets?.note ?? "this build can't use Lima's keychain item"
        if bindings.contains(.plainFile) {
            return check("warn", "In a file only your account can read (this Mac has no Secure Enclave), because \(why). Other apps running as you could read it.")
        }
        return check("warn", "Sealed by this Mac's Secure Enclave in Lima's data folder, because \(why). Other apps running as you could open it.")
    }
}
