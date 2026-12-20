import Foundation
@testable import LimaRuntime

/// One in-memory relay per test's sync folder, so two Macs made on the same
/// folder share a relay, signed in to the same iCloud account by default.
enum TestRelays {
    nonisolated(unsafe) private static var relays: [String: MemoryRelay] = [:]
    private static let lock = NSLock()

    static func memory(for folder: URL) -> MemoryRelay {
        lock.withLock {
            if let found = relays[folder.path] { return found }
            let made = MemoryRelay()
            relays[folder.path] = made
            return made
        }
    }

    static func relay(for folder: URL, account: String = "same-account") -> SyncRelay {
        SyncRelay(transport: memory(for: folder), account: FixedICloudAccount(account))
    }
}
