import Foundation
import LimaProtocol

/// Correlates requests from the native runtime with replies from browser chrome.
final class BrowserCalls: @unchecked Sendable {
    private let lock = NSLock()
    private var pending: [String: CheckedContinuation<JSONValue, Error>] = [:]
    /// Tests answer browser requests without a browser.
    var responder: (@Sendable (String, [String: JSONValue]) async throws -> JSONValue)? {
        get { lock.withLock { _responder } }
        set { lock.withLock { _responder = newValue } }
    }
    private var _responder: (@Sendable (String, [String: JSONValue]) async throws -> JSONValue)?

    func call(_ runtime: Runtime, kind: String, payload: [String: JSONValue] = [:], timeout: Double = 20) async throws -> JSONValue {
        if let responder { return try await responder(kind, payload) }
        let requestID = UUID().uuidString
        return try await withCheckedThrowingContinuation { continuation in
            lock.lock(); pending[requestID] = continuation; lock.unlock()
            var data = payload
            data["requestId"] = .string(requestID)
            data["kind"] = .string(kind)
            runtime.broadcast("browser.request", .object(data))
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
    }
}
