import CloudKit
import Foundation
import Security

/// CloudKit's user record ID for the iCloud account this Mac is signed in
/// to, in Lima's container. The same on every Mac signed in to that account
/// (and different in every other app's container), so it can show that two
/// Macs share an account without naming it. Used only by the helper app
/// (ICloudAccountHelper), which carries the iCloud entitlement.
enum CloudKitAccount {
    enum Failure: Error, Equatable { case signedOut, restricted, unknown(String) }

    static let services = "com.apple.developer.icloud-services"

    /// Whether this process was signed with CloudKit: CKContainer stops a
    /// process that uses it without the entitlement.
    static func entitled() -> Bool {
        guard let task = SecTaskCreateFromSelf(nil),
              let value = SecTaskCopyValueForEntitlement(task, services as CFString, nil) else { return false }
        if let list = value as? [String] { return list.contains("CloudKit") || list.contains("CloudKit-Anonymous") }
        return (value as? String) == "CloudKit"
    }

    static func userRecordName(container identifier: String) async -> Result<String, Error> {
        let container = CKContainer(identifier: identifier)
        do {
            switch try await container.accountStatus() {
            case .available: break
            case .noAccount: return .failure(Failure.signedOut)
            case .restricted: return .failure(Failure.restricted)
            default: return .failure(Failure.unknown("iCloud isn't ready"))
            }
            return .success(try await container.userRecordID().recordName)
        } catch {
            return .failure(Failure.unknown(String(describing: error).prefix(160).description))
        }
    }
}
