import Darwin
import Foundation
import Security

/// The program that started `lima-host mcp`: the MCP client an app runs it
/// from. Its code signature is what ties a sign-off to the genuine app.
struct MCPCallerIdentity: Codable, Sendable, Equatable {
    var path: String
    /// The signature's identifier, such as `com.anthropic.claude-code`.
    var identifier: String?
    /// The Apple Team ID of a Developer ID or App Store signature that
    /// checked out. Nil for unsigned and ad-hoc code (Homebrew's node, a
    /// script's interpreter) and for Apple's own tools.
    var team: String?

    var program: String { URL(fileURLWithPath: path).lastPathComponent }
}

/// What a process's signature says, as far as Lima trusts it.
struct MCPSignature: Sendable, Equatable {
    var identifier: String?
    /// Set only when the signature is valid and Apple issued its certificate
    /// to this team.
    var team: String?
}

/// Reads the process table and code signatures. Tests use a fake.
protocol MCPProcessInspector: Sendable {
    func parent(of pid: pid_t) -> pid_t?
    func path(of pid: pid_t) -> String?
    func signature(of pid: pid_t) -> MCPSignature?
}

enum MCPCaller {
    /// Who signs each app Lima connects with one click, by connection id.
    /// Read from installed copies in December 2026 (`codesign -dv`): Claude
    /// Code 2.1 (com.anthropic.claude-code), Codex (codex), OpenCode 2.4
    /// (opencode). Claude Desktop shares Anthropic's team; Cursor is
    /// Anysphere's.
    static let developers: [String: (name: String, teams: Set<String>)] = [
        "claude-desktop": ("Anthropic", ["Q6L2SF6YDW"]),
        "claude-code": ("Anthropic", ["Q6L2SF6YDW"]),
        "codex": ("OpenAI", ["2DC432GLL2"]),
        "opencode": ("OpenCode", ["5NZ4Q7NXJ4"]),
        "cursor": ("Anysphere", ["VDXQ22DGB9"]),
    ]

    /// "Anthropic", or the team ID for a developer Lima doesn't know.
    static func developer(team: String) -> String {
        developers.values.first { $0.teams.contains(team) }?.name ?? "team \(team)"
    }

    enum Trust: Sendable, Equatable {
        /// Signed by the app's developer (and by the same one you allowed).
        case verified(MCPCallerIdentity)
        /// Lima can't tell it's the app: a sign-off lasts this session only.
        case unverified(reason: String)

        var verified: Bool { if case .verified = self { true } else { false } }
    }

    /// The program that started the `lima-host mcp` process `peer`: its
    /// direct parent. Nothing further up counts, so a script an app happens
    /// to run can't borrow the app's identity through a shell.
    static func identify(peer: pid_t, inspector: MCPProcessInspector) -> MCPCallerIdentity? {
        guard let parent = inspector.parent(of: peer), parent > 1, let path = inspector.path(of: parent) else { return nil }
        let signature = inspector.signature(of: parent)
        return MCPCallerIdentity(path: path, identifier: signature?.identifier, team: signature?.team)
    }

    /// Whether a sign-off for `app` (a connection id) may outlast the
    /// session: the caller is signed by a developer, that developer is the
    /// app's when Lima knows it, and it's the one you allowed before.
    static func trust(app: String, name: String, caller: MCPCallerIdentity?, pinned: MCPCallerIdentity?) -> Trust {
        guard let caller else { return .unverified(reason: "Lima can't tell which program is connecting") }
        guard let team = caller.team else {
            return .unverified(reason: "\(name) is connecting through \(caller.program), which isn't signed by its developer")
        }
        if let expected = developers[app], !expected.teams.contains(team) {
            return .unverified(reason: "This copy of \(name) isn't signed by \(expected.name)")
        }
        if let pinned, let pinnedTeam = pinned.team, pinnedTeam != team {
            return .unverified(reason: "This copy of \(name) is signed by \(developer(team: team)), not \(developer(team: pinnedTeam)) like the one you allowed")
        }
        return .verified(caller)
    }
}

/// The real process table and Security framework.
struct SystemProcessInspector: MCPProcessInspector {
    func parent(of pid: pid_t) -> pid_t? {
        var info = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.stride
        var name: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
        guard sysctl(&name, 4, &info, &size, nil, 0) == 0, size > 0 else { return nil }
        let parent = info.kp_eproc.e_ppid
        return parent > 0 ? parent : nil
    }

    func path(of pid: pid_t) -> String? {
        var buffer = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN))
        guard proc_pidpath(pid, &buffer, UInt32(buffer.count)) > 0 else { return nil }
        return (String(cString: buffer) as NSString).resolvingSymlinksInPath
    }

    func signature(of pid: pid_t) -> MCPSignature? {
        guard let code = CodeTrust.code(pid: pid), SecCodeCheckValidity(code, [], nil) == errSecSuccess else { return nil }
        var staticCode: SecStaticCode?
        var info: CFDictionary?
        guard SecCodeCopyStaticCode(code, [], &staticCode) == errSecSuccess, let staticCode,
              SecCodeCopySigningInformation(staticCode, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess,
              let values = info as? [String: Any]
        else { return nil }
        let identifier = values[kSecCodeInfoIdentifier as String] as? String
        // The team counts only if Apple issued the certificate to it: a
        // self-signed certificate can claim any team.
        guard let team = values[kSecCodeInfoTeamIdentifier as String] as? String, CodeTrust.isTeamID(team) else {
            return MCPSignature(identifier: identifier, team: nil)
        }
        var requirement: SecRequirement?
        let text = "anchor apple generic and certificate leaf[subject.OU] = \"\(team)\""
        guard SecRequirementCreateWithString(text as CFString, [], &requirement) == errSecSuccess, let requirement,
              SecCodeCheckValidity(code, [], requirement) == errSecSuccess
        else { return MCPSignature(identifier: identifier, team: nil) }
        return MCPSignature(identifier: identifier, team: team)
    }
}
