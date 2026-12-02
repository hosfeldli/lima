import Darwin
import Foundation
import LimaProtocol

actor MCPStdio {
    private let child: Process
    private let input: FileHandle
    private let output: FileHandle
    private var reader: FileHandle.AsyncBytes.AsyncIterator
    private var closing = false

    static func executable(_ path: String) throws -> URL {
        let fm = FileManager.default
        let url = URL(fileURLWithPath: path).resolvingSymlinksInPath()
        let shells = ["sh", "bash", "zsh", "fish", "dash", "ksh", "tcsh", "csh", "env"]
        guard path.hasPrefix("/"), !shells.contains(url.lastPathComponent), fm.isExecutableFile(atPath: url.path),
              (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true
        else { throw BridgeError(.badRequest, "Choose an absolute path to a local MCP server executable.") }
        return url
    }

    init(executable: URL, arguments: [String]) throws {
        let child = Process()
        let stdin = Pipe(), stdout = Pipe()
        child.executableURL = try Self.executable(executable.path)
        child.arguments = arguments
        child.currentDirectoryURL = executable.deletingLastPathComponent()
        child.environment = ["PATH": "/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin",
                             "LANG": "en_US.UTF-8"]
        child.standardInput = stdin
        child.standardOutput = stdout
        child.standardError = FileHandle.nullDevice
        do { try child.run() }
        catch { throw BridgeError(.badRequest, "Lima could not start the selected MCP server.") }
        self.child = child
        input = stdin.fileHandleForWriting
        let fd = stdin.fileHandleForWriting.fileDescriptor
        _ = fcntl(fd, F_SETNOSIGPIPE, 1)
        _ = fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK)
        output = stdout.fileHandleForReading
        reader = output.bytes.makeAsyncIterator()
    }

    func exchange(_ payload: JSONValue, id: String?) async throws -> JSONValue {
        guard child.isRunning, !closing else { throw BridgeError(.badRequest, "The local MCP server stopped.") }
        var data = try JSONEncoder().encode(payload)
        guard data.count <= 64_000 else { throw BridgeError(.badRequest, "The request is too large for the local MCP connection.") }
        data.append(10)
        try await write(data)
        guard let id else { return .null }

        let timeout = Task {
            do { try await Task.sleep(for: .seconds(30)); await self.close() } catch {}
        }
        defer { timeout.cancel() }
        return try await withTaskCancellationHandler {
            var source = reader
            defer { reader = source }
            var line = Data()
            var bytes = 0
            while let byte = try await source.next() {
                bytes += 1
                guard bytes <= 1_000_000 else { throw BridgeError(.badRequest, "The local MCP response is too large.") }
                if byte != 10 { line.append(byte); continue }
                let reply = try JSONDecoder().decode(JSONValue.self, from: line)
                if reply["id"]?.stringValue == id, reply["jsonrpc"]?.stringValue == "2.0" { return reply }
                line.removeAll(keepingCapacity: true)
            }
            throw BridgeError(.badRequest, "The local MCP server closed its output before replying.")
        } onCancel: {
            Task {
                try? await self.notifyCancelled(id)
                await self.close()
            }
        }
    }

    private func write(_ data: Data) async throws {
        let deadline = ContinuousClock.now.advanced(by: .seconds(10))
        var offset = 0
        while offset < data.count {
            try Task.checkCancellation()
            guard !closing, child.isRunning else { throw BridgeError(.badRequest, "The local MCP server closed its input.") }
            let count = data.withUnsafeBytes { buffer in
                Darwin.write(input.fileDescriptor, buffer.baseAddress!.advanced(by: offset), buffer.count - offset)
            }
            if count > 0 {
                offset += count
                continue
            }
            let code = errno
            if code == EINTR { continue }
            guard code == EAGAIN || code == EWOULDBLOCK else {
                throw BridgeError(.badRequest, "The local MCP server closed its input.")
            }
            guard ContinuousClock.now < deadline else { throw BridgeError(.deadlineExceeded, "The local MCP server did not read the request.") }
            try await Task.sleep(for: .milliseconds(10))
        }
    }

    private func notifyCancelled(_ id: String) async throws {
        _ = try await exchange(.object(["jsonrpc": .string("2.0"), "method": .string("notifications/cancelled"),
                                        "params": .object(["requestId": .string(id)])]), id: nil)
    }

    func close() async {
        guard !closing else { return }
        closing = true
        try? input.close()
        defer { try? output.close() }
        for _ in 0..<10 where child.isRunning { try? await Task.sleep(for: .milliseconds(25)) }
        if child.isRunning { child.terminate() }
        for _ in 0..<12 where child.isRunning { try? await Task.sleep(for: .milliseconds(25)) }
        if child.isRunning { _ = kill(child.processIdentifier, SIGKILL) }
    }
}
