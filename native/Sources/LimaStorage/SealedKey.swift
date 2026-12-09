import CryptoKit
import Foundation
import LocalAuthentication
import Security

/// Who must be present before a sealed key opens.
///
/// - `none`: nothing asks (Lima's own data key: opening it never prompts).
/// - `presence`: Touch ID or the Mac's password.
/// - `biometry`: Touch ID only, and only with the fingers enrolled when the
///   key was made (`biometryCurrentSet`): adding or removing a finger makes
///   the key unopenable, by design.
public enum KeyGate: String, Codable, Sendable {
    case none, presence, biometry

    /// The Secure Enclave access flags for this gate.
    var flags: SecAccessControlCreateFlags {
        switch self {
        case .none: [.privateKeyUsage]
        case .presence: [.privateKeyUsage, .userPresence]
        case .biometry: [.privateKeyUsage, .biometryCurrentSet]
        }
    }
}

/// A 256-bit key sealed to this Mac's Secure Enclave and kept in Lima's own
/// files, never in the Keychain. The enclave key's `dataRepresentation` is an
/// opaque blob only this Mac's Secure Enclave can use; the symmetric key is
/// wrapped for it with ECDH (an ephemeral P-256 key) + HKDF-SHA256 +
/// AES-GCM. Macs without a Secure Enclave keep the key itself (`plain`),
/// which callers store inside something already encrypted (the store, or a
/// 0600 file), and check the gate with Lima's unlock card instead.
public struct SealedKey: Codable, Equatable, Sendable {
    public var v = 1
    /// nil: `none` (files written before gates existed).
    public var gate: KeyGate?
    public var enclave: Data?
    public var ephemeral: Data?
    public var box: Data?
    /// Without a Secure Enclave: the key itself.
    public var plain: Data?

    public init(v: Int = 1, gate: KeyGate? = nil, enclave: Data? = nil, ephemeral: Data? = nil, box: Data? = nil, plain: Data? = nil) {
        self.v = v
        self.gate = gate
        self.enclave = enclave
        self.ephemeral = ephemeral
        self.box = box
        self.plain = plain
    }

    public var effectiveGate: KeyGate { gate ?? .none }
    /// Whether the Secure Enclave holds it (false: a Mac without one).
    public var inEnclave: Bool { enclave != nil }
}

public enum SealedKeyError: Error, Equatable, CustomStringConvertible {
    case corrupt
    case unavailable(String)
    case cancelled

    public var description: String {
        switch self {
        case .corrupt: "The sealed key is damaged."
        case .unavailable(let reason): "This Mac can't seal the key: \(reason)"
        case .cancelled: "It stayed locked."
        }
    }
}

public enum EnclaveSeal {
    /// Seals `key`. `enclave` false (or a Mac without a Secure Enclave)
    /// keeps the key in the record, gate noted so callers still ask.
    public static func seal(_ key: SymmetricKey, info: Data, gate: KeyGate = .none,
                            enclave available: Bool = SecureEnclave.isAvailable) throws -> SealedKey {
        let raw = key.withUnsafeBytes { Data($0) }
        guard available else { return SealedKey(gate: gate == .none ? nil : gate, plain: raw) }
        var error: Unmanaged<CFError>?
        guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, gate.flags, &error) else {
            throw SealedKeyError.unavailable(error?.takeRetainedValue().localizedDescription ?? "no access control")
        }
        let device = try SecureEnclave.P256.KeyAgreement.PrivateKey(accessControl: access)
        let ephemeral = P256.KeyAgreement.PrivateKey()
        let wrapping = try ephemeral.sharedSecretFromKeyAgreement(with: device.publicKey)
            .hkdfDerivedSymmetricKey(using: SHA256.self, salt: Data(), sharedInfo: info, outputByteCount: 32)
        let box = try AES.GCM.seal(raw, using: wrapping, authenticating: info)
        return SealedKey(gate: gate == .none ? nil : gate, enclave: device.dataRepresentation,
                         ephemeral: ephemeral.publicKey.x963Representation, box: box.combined)
    }

    /// The enclave's half: the wrapping key from the enclave key `handle`
    /// and the ephemeral public key `peer`. A gated key needs `context`
    /// already evaluated (Lima's unlock card does this in its own process,
    /// with Touch ID in the card, so macOS shows no sheet of its own).
    public static func wrappingKey(handle: Data, peer: Data, info: Data, context: LAContext? = nil) throws -> SymmetricKey {
        let device = try context.map { try SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: handle, authenticationContext: $0) }
            ?? SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: handle)
        return try device.sharedSecretFromKeyAgreement(with: P256.KeyAgreement.PublicKey(x963Representation: peer))
            .hkdfDerivedSymmetricKey(using: SHA256.self, salt: Data(), sharedInfo: info, outputByteCount: 32)
    }

    /// Opens with a wrapping key `wrappingKey` produced.
    public static func open(_ sealed: SealedKey, info: Data, wrapping: SymmetricKey) throws -> SymmetricKey {
        guard let box = sealed.box else { throw SealedKeyError.corrupt }
        let raw: Data
        do { raw = try AES.GCM.open(AES.GCM.SealedBox(combined: box), using: wrapping, authenticating: info) } catch { throw SealedKeyError.corrupt }
        guard raw.count == 32 else { throw SealedKeyError.corrupt }
        return SymmetricKey(data: raw)
    }

    /// Opens in this process. A plain key (no Secure Enclave) opens as is:
    /// the caller has already checked its gate. A gated enclave key needs
    /// `context`.
    public static func open(_ sealed: SealedKey, info: Data, context: LAContext? = nil) throws -> SymmetricKey {
        if let plain = sealed.plain {
            guard plain.count == 32 else { throw SealedKeyError.corrupt }
            return SymmetricKey(data: plain)
        }
        guard let handle = sealed.enclave, let peer = sealed.ephemeral else { throw SealedKeyError.corrupt }
        return try open(sealed, info: info, wrapping: wrappingKey(handle: handle, peer: peer, info: info, context: context))
    }
}

/// What Lima's unlock card hands back for a gated key: the card confirms
/// it's you (Touch ID inside the card) and computes the enclave's half in
/// its own process. The runtime provides one that runs the card; without
/// it, `LocalPresence` asks macOS directly.
public protocol PresenceAgreement: Sendable {
    func wrappingKey(handle: Data, peer: Data, info: Data, gate: KeyGate, reason: String) async throws -> SymmetricKey
    /// Only confirms it's you (a key with no Secure Enclave behind it).
    func confirm(reason: String) async throws
}

/// macOS's own prompt, for builds without Lima's helper app (development).
public struct LocalPresence: PresenceAgreement {
    public init() {}
    public func wrappingKey(handle: Data, peer: Data, info: Data, gate: KeyGate, reason: String) async throws -> SymmetricKey {
        let context = try await Self.evaluate(gate == .biometry ? .deviceOwnerAuthenticationWithBiometrics : .deviceOwnerAuthentication, reason: reason)
        return try EnclaveSeal.wrappingKey(handle: handle, peer: peer, info: info, context: context)
    }

    public func confirm(reason: String) async throws {
        _ = try await Self.evaluate(.deviceOwnerAuthentication, reason: reason)
    }

    static func evaluate(_ policy: LAPolicy, reason: String) async throws -> LAContext {
        let context = LAContext()
        context.localizedCancelTitle = "Keep Locked"
        do {
            guard try await context.evaluatePolicy(policy, localizedReason: reason) else { throw SealedKeyError.cancelled }
        } catch let error as LAError where [.userCancel, .appCancel, .systemCancel, .userFallback].contains(error.code) {
            throw SealedKeyError.cancelled
        }
        return context
    }
}
