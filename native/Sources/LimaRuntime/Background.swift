import Foundation
import LimaProtocol

/// Lima 5 could install a launch agent that kept the runtime running after
/// Lima quit, for reports, schedules and agents. Those are gone, so the
/// runtime now runs only while something uses it, and removes the agent.
enum LegacyBackgroundAgent {
    static let label = "dev.lima.runtime"

    static var plistURL: URL {
        FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/LaunchAgents/\(label).plist")
    }

    static var installed: Bool { FileManager.default.fileExists(atPath: plistURL.path) }

    /// Removes the launch agent. When launchd started this process for it,
    /// only the file goes: unloading the job would stop this runtime now, and
    /// launchd doesn't restart it after a normal exit. Nothing loads it at the
    /// next login.
    static func retire(environment: [String: String] = ProcessInfo.processInfo.environment) {
        guard installed else { return }
        if environment["XPC_SERVICE_NAME"] != label {
            let process = Process()
            process.executableURL = URL(fileURLWithPath: "/bin/launchctl")
            process.arguments = ["bootout", "gui/\(getuid())/\(label)"]
            process.standardOutput = FileHandle.nullDevice
            process.standardError = FileHandle.nullDevice
            if (try? process.run()) != nil { process.waitUntilExit() }
        }
        try? FileManager.default.removeItem(at: plistURL)
    }
}

/// The GitHub inbox capability reads pull requests through the GitHub CLI's login.
enum Integrations {
    static func githubSummary() async throws -> JSONValue {
        func search(_ args: [String]) -> [JSONValue] {
            let result = run("/usr/bin/env", ["gh", "search", "prs", "--state=open", "--limit", "15", "--json", "title,url,repository,updatedAt"] + args)
            guard result.status == 0, let data = result.output.data(using: .utf8),
                  let decoded = try? JSONDecoder().decode(JSONValue.self, from: data) else { return [] }
            return decoded.arrayValue ?? []
        }
        let reviews = search(["--review-requested=@me"])
        let mine = search(["--author=@me"])
        func items(_ values: [JSONValue], _ label: String) -> [JSONValue] {
            values.map { pr in
                .object(["title": pr["title"] ?? .string(""),
                         "subtitle": .string("\(label) · \(pr["repository"]?["nameWithOwner"]?.stringValue ?? "")"),
                         "value": pr["url"] ?? .string("")])
            }
        }
        return .object(["type": .string("list"), "items": .array(items(reviews, "Review requested") + items(mine, "Your PR"))])
    }

    static func run(_ executable: String, _ arguments: [String]) -> (status: Int32, output: String) {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: executable)
        process.arguments = arguments
        var environment = ProcessInfo.processInfo.environment
        environment["PATH"] = (environment["PATH"] ?? "") + ":/opt/homebrew/bin:/usr/local/bin"
        process.environment = environment
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = pipe
        guard (try? process.run()) != nil else { return (-1, "") }
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        return (process.terminationStatus, String(decoding: data, as: UTF8.self))
    }
}

