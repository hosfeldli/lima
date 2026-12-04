import CryptoKit
import Foundation
import LocalAuthentication
import Security

/// Protects one note's text with its own key. The note's Markdown is sealed
/// with AES-GCM under a random per-note key, and that key is wrapped for a
/// Secure Enclave key that only opens after Touch ID or your Mac's password.
/// Titles stay readable (so the Notebook can list the note); the text is
/// out of search, excerpts, links and connected apps until you open it.
public protocol SecureNoteKeys: Sendable {
    /// Wraps a per-note key. Needs no authentication.
    func wrap(_ key: SymmetricKey) throws -> Data
    /// Unwraps a per-note key; asks for Touch ID or the Mac's password.
    func unwrap(_ wrapped: Data, reason: String) async throws -> SymmetricKey
}

public enum SecureNoteError: Error, Equatable, CustomStringConvertible {
    case locked(String)
    case notSecured(String)
    case cancelled
    case unavailable(String)

    public var description: String {
        switch self {
        case .locked: "This note is locked. Open it with Touch ID or your Mac's password first."
        case .notSecured: "This note isn't locked."
        case .cancelled: "The note stayed locked."
        case .unavailable(let reason): "Notes can't be locked on this Mac: \(reason)"
        }
    }
}

public enum SecureNoteSeal {
    static let info = Data("lima-secure-note-v1".utf8)

    public static func seal(_ markdown: String, key: SymmetricKey, noteID: String) throws -> Data {
        try AES.GCM.seal(Data(markdown.utf8), using: key, authenticating: Data("lima/note/\(noteID)".utf8)).combined!
    }

    public static func open(_ sealed: Data, key: SymmetricKey, noteID: String) throws -> String {
        String(decoding: try AES.GCM.open(AES.GCM.SealedBox(combined: sealed), using: key, authenticating: Data("lima/note/\(noteID)".utf8)), as: UTF8.self)
    }
}

/// The production keys: one Secure Enclave key whose use needs your
/// presence (Touch ID or the Mac's password), created the first time you
/// lock a note. Wrapping uses only its public key, so locking never asks.
/// Without a Secure Enclave, the wrapping key is sealed with the store and
/// opening still asks macOS to confirm it's you.
public final class EnclaveSecureNoteKeys: SecureNoteKeys, @unchecked Sendable {
    struct Wrapped: Codable {
        var ephemeral: Data
        var box: Data
    }

    /// The enclave key's opaque handle (or, without an enclave, a software
    /// key's raw bytes), kept by the caller in the encrypted store.
    public private(set) var handle: Data
    public let enclave: Bool

    /// `handle` from an earlier run, or nil to make a new key.
    public init(handle: Data?) throws {
        if let handle {
            self.handle = handle
            self.enclave = handle.count != 32
            return
        }
        if SecureEnclave.isAvailable {
            var error: Unmanaged<CFError>?
            guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
                                                               [.privateKeyUsage, .userPresence], &error) else {
                throw SecureNoteError.unavailable(error?.takeRetainedValue().localizedDescription ?? "no access control")
            }
            self.handle = try SecureEnclave.P256.KeyAgreement.PrivateKey(accessControl: access).dataRepresentation
            self.enclave = true
        } else {
            self.handle = P256.KeyAgreement.PrivateKey().rawRepresentation
            self.enclave = false
        }
    }

    private func publicKey() throws -> P256.KeyAgreement.PublicKey {
        if enclave { return try SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: handle).publicKey }
        return try P256.KeyAgreement.PrivateKey(rawRepresentation: handle).publicKey
    }

    public func wrap(_ key: SymmetricKey) throws -> Data {
        let ephemeral = P256.KeyAgreement.PrivateKey()
        let wrapping = try ephemeral.sharedSecretFromKeyAgreement(with: try publicKey())
            .hkdfDerivedSymmetricKey(using: SHA256.self, salt: Data(), sharedInfo: SecureNoteSeal.info, outputByteCount: 32)
        let box = try AES.GCM.seal(key.withUnsafeBytes { Data($0) }, using: wrapping, authenticating: SecureNoteSeal.info).combined!
        return try JSONEncoder().encode(Wrapped(ephemeral: ephemeral.publicKey.x963Representation, box: box))
    }

    public func unwrap(_ wrapped: Data, reason: String) async throws -> SymmetricKey {
        let parts = try JSONDecoder().decode(Wrapped.self, from: wrapped)
        let context = LAContext()
        context.localizedCancelTitle = "Keep Locked"
        do {
            guard try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) else { throw SecureNoteError.cancelled }
        } catch let error as LAError where [.userCancel, .appCancel, .systemCancel, .userFallback].contains(error.code) {
            throw SecureNoteError.cancelled
        }
        let secret: SharedSecret
        let peer = try P256.KeyAgreement.PublicKey(x963Representation: parts.ephemeral)
        if enclave {
            secret = try SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: handle, authenticationContext: context)
                .sharedSecretFromKeyAgreement(with: peer)
        } else {
            secret = try P256.KeyAgreement.PrivateKey(rawRepresentation: handle).sharedSecretFromKeyAgreement(with: peer)
        }
        let wrapping = secret.hkdfDerivedSymmetricKey(using: SHA256.self, salt: Data(), sharedInfo: SecureNoteSeal.info, outputByteCount: 32)
        return SymmetricKey(data: try AES.GCM.open(AES.GCM.SealedBox(combined: parts.box), using: wrapping, authenticating: SecureNoteSeal.info))
    }
}

/// For tests: a software key, and an "authentication" that can be refused.
public final class SoftwareSecureNoteKeys: SecureNoteKeys, @unchecked Sendable {
    private let wrapping = SymmetricKey(size: .bits256)
    public var allow = true
    public private(set) var prompts = 0
    public init() {}

    public func wrap(_ key: SymmetricKey) throws -> Data {
        try AES.GCM.seal(key.withUnsafeBytes { Data($0) }, using: wrapping).combined!
    }

    public func unwrap(_ wrapped: Data, reason: String) async throws -> SymmetricKey {
        prompts += 1
        guard allow else { throw SecureNoteError.cancelled }
        return SymmetricKey(data: try AES.GCM.open(AES.GCM.SealedBox(combined: wrapped), using: wrapping))
    }
}
