import Foundation
import LimaProtocol

/// One gate for every caller that isn't Lima's own interface, applied
/// before a method runs. Apps connected to Lima (MCP) reach Lima only
/// through `mcp.tool`, where MCPTools checks hard denials, grants and bulk
/// previews and logs the call. Every other method belongs to the user.
enum SecurityPolicy {
    static func check(_ method: String, context: CallContext, runtime: Runtime) async throws {
        guard context.origin != .browser else { return }
        // Apple Shortcuts reach only the actions Lima offers to Shortcuts.
        if context.origin == .shortcuts {
            guard Runtime.shortcutsEntryMethods.contains(method) else {
                throw BridgeError(.notAuthorized, "Shortcuts can use only Lima's Shortcuts actions.")
            }
            if method == "shortcuts.run", runtime.appLock.isLocked {
                throw BridgeError(.notAuthorized, "Lima is locked. Unlock Lima on your Mac to continue.")
            }
            return
        }
        guard context.origin == .mcp, Runtime.mcpEntryMethods.contains(method) else {
            if let denial = MCPHardDenial.forMethod(method) { throw denial.error }
            throw BridgeError(.notAuthorized, "Apps connected to Lima can use only Lima's MCP tools.")
        }
        // Require a PIN to open Lima: connected apps wait while Lima is locked.
        if method == "mcp.tool", runtime.appLock.isLocked {
            throw BridgeError(.notAuthorized, "Lima is locked. Unlock Lima on your Mac to continue.")
        }
    }
}

extension Runtime {
    /// Settings and personal data that only Lima's own interface can use.
    static func requireLocalSettings(_ context: CallContext) throws {
        guard context.origin == .browser else {
            throw BridgeError(.notAuthorized, "Only Lima’s browser interface can use this setting.")
        }
    }
}
