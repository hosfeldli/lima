import CryptoKit
import Foundation
import LocalAuthentication
import Security

/// Locked notes, sealed as the Mac seals them (LimaNotes SecureNotes.swift):
///
/// - The note's Markdown is sealed with AES-GCM under its own random 256-bit key,
///   authenticated with "lima/note/<id>" (`Note.sealed`).
/// - That key is wrapped for a P-256 key on this phone: an ephemeral key agreement,
///   HKDF-SHA256 with "lima-secure-note-v1", then AES-GCM (`Note.wrappedKey`, the
///   JSON `{ ephemeral, box }` the Mac writes).
/// - On an iPhone the P-256 key lives in the Secure Enclave, made with
///   `[.privateKeyUsage, .userPresence]`, so only Face ID (or the passcode) lets it
///   unwrap. Its opaque handle is a file under Application Support with complete
///   file protection. No Keychain item is made: the enclave key isn't stored in it.
/// - Where there is no Secure Enclave (the Simulator), the key is a software P-256
///   key in that same protected file, and opening still asks for Face ID or the
///   passcode first. Weaker (the key is on disk, protected only by the passcode's
///   file encryption), and only ever used where the enclave is missing.
///
/// Locking never asks: wrapping uses only the public key. Opening always asks.
protocol NoteKeys: Sendable {
    func wrap(_ key: SymmetricKey) throws -> Data
    func unwrap(_ wrapped: Data, reason: String) async throws -> SymmetricKey
    /// Several notes' keys after one Face ID (the Notebook's locked notes row);
    /// nil for one that doesn't open.
    func unwrapAll(_ wrapped: [Data], reason: String) async throws -> [SymmetricKey?]
}

enum NoteLockError: LocalizedError, Equatable {
    case cancelled
    /// Face ID and the passcode didn't say it was you.
    case refused
    case unavailable(String)

    var errorDescription: String? {
        switch self {
        case .cancelled: "The note stayed locked."
        case .refused: "That didn't match. The note is still locked."
        case .unavailable(let why): "Notes can't be locked on this iPhone: \(why)"
        }
    }
}

enum NoteSeal {
    static let info = Data("lima-secure-note-v1".utf8)

    static func seal(_ markdown: String, key: SymmetricKey, noteID: String) throws -> Data {
        try AES.GCM.seal(Data(markdown.utf8), using: key, authenticating: Data("lima/note/\(noteID)".utf8)).combined!
    }

    static func open(_ sealed: Data, key: SymmetricKey, noteID: String) throws -> String {
        String(decoding: try AES.GCM.open(AES.GCM.SealedBox(combined: sealed), using: key, authenticating: Data("lima/note/\(noteID)".utf8)), as: UTF8.self)
    }

    struct Wrapped: Codable {
        var ephemeral: Data
        var box: Data
    }

    static func wrap(_ key: SymmetricKey, for publicKey: P256.KeyAgreement.PublicKey) throws -> Data {
        let ephemeral = P256.KeyAgreement.PrivateKey()
        let wrapping = try ephemeral.sharedSecretFromKeyAgreement(with: publicKey)
            .hkdfDerivedSymmetricKey(using: SHA256.self, salt: Data(), sharedInfo: info, outputByteCount: 32)
        let box = try AES.GCM.seal(key.withUnsafeBytes { Data($0) }, using: wrapping, authenticating: info).combined!
        return try JSONEncoder().encode(Wrapped(ephemeral: ephemeral.publicKey.x963Representation, box: box))
    }

    static func unwrap(_ parts: Wrapped, secret: SharedSecret) throws -> SymmetricKey {
        let wrapping = secret.hkdfDerivedSymmetricKey(using: SHA256.self, salt: Data(), sharedInfo: info, outputByteCount: 32)
        return SymmetricKey(data: try AES.GCM.open(AES.GCM.SealedBox(combined: parts.box), using: wrapping, authenticating: info))
    }
}

/// The phone's own keys: in the Secure Enclave when there is one.
final class DeviceNoteKeys: NoteKeys, @unchecked Sendable {
    /// The enclave key's opaque handle, or a software key's 32 raw bytes.
    let handle: Data
    let enclave: Bool

    /// The key kept in `file`, made the first time a note is locked.
    static func load(from file: URL) throws -> DeviceNoteKeys {
        if let handle = try? Data(contentsOf: file) { return DeviceNoteKeys(handle: handle) }
        let handle: Data
        if hasEnclave {
            var error: Unmanaged<CFError>?
            guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
                                                               [.privateKeyUsage, .userPresence], &error) else {
                throw NoteLockError.unavailable(error?.takeRetainedValue().localizedDescription ?? "no access control")
            }
            handle = try SecureEnclave.P256.KeyAgreement.PrivateKey(accessControl: access).dataRepresentation
        } else {
            handle = P256.KeyAgreement.PrivateKey().rawRepresentation
        }
        try LocalFiles.write(handle, to: file)
        return DeviceNoteKeys(handle: handle)
    }

    /// The Simulator says it has an enclave but can't make keys in it.
    static var hasEnclave: Bool {
        #if targetEnvironment(simulator)
        false
        #else
        SecureEnclave.isAvailable
        #endif
    }

    init(handle: Data) {
        self.handle = handle
        self.enclave = handle.count != 32
    }

    func wrap(_ key: SymmetricKey) throws -> Data {
        let publicKey = enclave ? try SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: handle).publicKey
                                : try P256.KeyAgreement.PrivateKey(rawRepresentation: handle).publicKey
        return try NoteSeal.wrap(key, for: publicKey)
    }

    func unwrap(_ wrapped: Data, reason: String) async throws -> SymmetricKey {
        guard let key = try await unwrapAll([wrapped], reason: reason).first ?? nil else {
            throw NoteLockError.unavailable("its key doesn't open here")
        }
        return key
    }

    /// One LAContext, evaluated once and handed to the enclave for every key.
    func unwrapAll(_ wrapped: [Data], reason: String) async throws -> [SymmetricKey?] {
        let context = LAContext()
        // The keys leave with this call: the context can't open anything afterwards.
        defer { context.invalidate() }
        context.localizedCancelTitle = "Keep Locked"
        do {
            // Face ID, or the passcode if Face ID fails or isn't set up.
            try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)
        } catch let error as LAError where [.userCancel, .appCancel, .systemCancel, .userFallback].contains(error.code) {
            throw NoteLockError.cancelled
        } catch let error as LAError where error.code == .authenticationFailed {
            throw NoteLockError.refused
        } catch {
            throw NoteLockError.unavailable(error.localizedDescription)
        }
        let enclaveKey = enclave ? try SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: handle, authenticationContext: context) : nil
        let softwareKey = enclave ? nil : try P256.KeyAgreement.PrivateKey(rawRepresentation: handle)
        return wrapped.map { data in
            guard let parts = try? JSONDecoder().decode(NoteSeal.Wrapped.self, from: data),
                  let peer = try? P256.KeyAgreement.PublicKey(x963Representation: parts.ephemeral),
                  let secret = try? (enclaveKey?.sharedSecretFromKeyAgreement(with: peer) ?? softwareKey?.sharedSecretFromKeyAgreement(with: peer)) else { return nil }
            return try? NoteSeal.unwrap(parts, secret: secret)
        }
    }
}

/// For tests: a software key, and an "authentication" that can be refused.
final class TestNoteKeys: NoteKeys, @unchecked Sendable {
    let key = P256.KeyAgreement.PrivateKey()
    var allow = true

    func wrap(_ symmetric: SymmetricKey) throws -> Data { try NoteSeal.wrap(symmetric, for: key.publicKey) }

    /// How many times "Face ID" was asked for.
    var asked = 0

    func unwrap(_ wrapped: Data, reason: String) async throws -> SymmetricKey {
        asked += 1
        guard allow else { throw NoteLockError.cancelled }
        let parts = try JSONDecoder().decode(NoteSeal.Wrapped.self, from: wrapped)
        return try NoteSeal.unwrap(parts, secret: key.sharedSecretFromKeyAgreement(with: P256.KeyAgreement.PublicKey(x963Representation: parts.ephemeral)))
    }

    func unwrapAll(_ wrapped: [Data], reason: String) async throws -> [SymmetricKey?] {
        asked += 1
        guard allow else { throw NoteLockError.cancelled }
        return wrapped.map { data in
            guard let parts = try? JSONDecoder().decode(NoteSeal.Wrapped.self, from: data),
                  let peer = try? P256.KeyAgreement.PublicKey(x963Representation: parts.ephemeral),
                  let secret = try? key.sharedSecretFromKeyAgreement(with: peer) else { return nil }
            return try? NoteSeal.unwrap(parts, secret: secret)
        }
    }
}
