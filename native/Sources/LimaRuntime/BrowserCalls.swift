import Foundation
import LimaProtocol

/// Correlates requests from the native runtime with replies from browser chrome.
final class BrowserCalls: @unchecked Sendable {
    private let lock = NSLock()
    private var pending: [String: CheckedContinuation<JSONValue, Error>] = [:]

    func call(_ runtime: Runtime, kind: String, workspaceID: String? = nil, payload: [String: JSONValue] = [:], timeout: Double = 20) async throws -> JSONValue {
        let requestID = UUID().uuidString
        return try await withCheckedThrowingContinuation { continuation in
            lock.lock(); pending[requestID] = continuation; lock.unlock()
            var data = payload
            data["requestId"] = .string(requestID)
            data["kind"] = .string(kind)
            if let workspaceID {
                data["workspaceId"] = .string(workspaceID)
                runtime.broadcast("workspace.browserRequest", .object(data))
            } else {
                runtime.broadcast("browser.request", .object(data))
            }
            Task {
                try? await Task.sleep(for: .seconds(timeout))
                self.finish(requestID, .failure(BridgeError(.deadlineExceeded, "Lima Browser didn't answer (is a Lima window open?)")))
            }
        }
    }

    var pendingIDs: [String] { lock.lock(); defer { lock.unlock() }; return Array(pending.keys) }

    /// Resolves a pending request; later replies for the same ID are ignored.
    func finish(_ requestID: String, _ result: Result<JSONValue, Error>) {
        lock.lock(); let continuation = pending.removeValue(forKey: requestID); lock.unlock()
        continuation?.resume(with: result)
    }
}

extension Runtime {
    func registerBrowserCalls() {
        let receive: MethodHandler = { [unowned self] params, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "only the browser answers browser requests") }
            let id = try params.string("requestId")
            if let message = params.optionalString("error") {
                self.browserCalls.finish(id, .failure(BridgeError(.badRequest, message)))
            } else {
                self.browserCalls.finish(id, .success(params?["result"] ?? .null))
            }
            return .null
        }
        register("browser.reply", receive)
        register("workspace.browserReply", receive)
    }
}
