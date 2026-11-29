import Foundation
import Testing
import LimaProtocol
@testable import LimaRuntime

struct AutonomyTests {
    @Test(.timeLimit(.minutes(1))) func autonomyIsPerChatUserOnlyAndNeverPays() async throws {
        let (runtime, dir) = try await workspaceRuntime()
        defer { try? FileManager.default.removeItem(at: dir) }
        let created = await call(runtime, "workspace.create", ["name": .string("Site")])
        let workspace = try #require(created.result?["id"]?.stringValue)
        let chat = try #require(created.result?["conversationID"]?.stringValue)
        let other = await call(runtime, "workspace.create", ["name": .string("Other")])
        let otherChat = try #require(other.result?["conversationID"]?.stringValue)
        #expect(try await runtime.conversations.get(chat).autonomous == nil, "every chat starts Standard")
        // An agent can't give itself autonomy; you must confirm.
        #expect(await call(runtime, "chat.setAutonomy", ["id": .string(chat), "on": .bool(true), "acknowledged": .bool(true)], origin: .mcp, workspace: workspace).error != nil)
        #expect(await call(runtime, "chat.setAutonomy", ["id": .string(chat), "on": .bool(true)]).error != nil)
        _ = await call(runtime, "chat.setAutonomy", ["id": .string(chat), "on": .bool(true), "acknowledged": .bool(true)])
        #expect(try await runtime.conversations.get(chat).autonomous == true)
        #expect(try await runtime.conversations.get(otherChat).autonomous == nil, "other chats are unaffected")
        // Routine risky steps run without a card; payments never do.
        let push = await call(runtime, "workspace.approveCommand", ["command": .string("git push origin main")], origin: .mcp, workspace: workspace)
        #expect(push.result?["approved"]?.boolValue == true)
        let charge = await call(runtime, "workspace.approveCommand", ["command": .string("curl https://api.stripe.com/v1/charges -d amount=2000")], origin: .mcp, workspace: workspace)
        #expect(charge.result?["approved"]?.boolValue == false)
        let pay = await call(runtime, "workspace.requestApproval", ["request": .string("Complete the purchase and pay $97.19")], origin: .mcp, workspace: workspace)
        #expect(pay.result?["payment"]?.boolValue == true && pay.result?["approved"]?.boolValue == false)
        // You get a Ready for payment card (dismissed here).
        var handoff: JSONValue?
        for _ in 0..<100 { if let first = await runtime.workspacePrompts.list().arrayValue?.first { handoff = first; break }; try await Task.sleep(for: .milliseconds(20)) }
        #expect(handoff?["question"]?.stringValue == "Ready for payment")
        if let id = handoff?["id"]?.stringValue { try await runtime.workspacePrompts.answer(runtime, id: id, approved: false, text: nil, scope: nil) }
        let routine = await call(runtime, "workspace.requestApproval", ["request": .string("Deploy the site to staging")], origin: .mcp, workspace: workspace)
        #expect(routine.result?["approved"]?.boolValue == true)
        // Lima's own security controls still ask, even autonomous.
        #expect(Runtime.looksFinancial("Place your order") && !Runtime.looksFinancial("Deploy the website"))
        // Revoking applies at once.
        _ = await call(runtime, "chat.setAutonomy", ["id": .string(chat), "on": .bool(false)])
        let (again, card) = try await answeringApproval(runtime, approve: false) {
            await call(runtime, "workspace.approveCommand", ["command": .string("git push origin main")], origin: .mcp, workspace: workspace)
        }
        #expect(card != nil && again.result?["approved"]?.boolValue == false, "Standard mode asks again: \(String(describing: card?["question"])) \(String(describing: again.result))")
    }

    @Test(.timeLimit(.minutes(1))) func helpersInheritAndLoseAutonomyWithTheirLead() async throws {
        let (runtime, dir) = try await workspaceRuntime()
        defer { try? FileManager.default.removeItem(at: dir) }
        let created = await call(runtime, "workspace.create", ["name": .string("Lead")])
        let lead = try #require(created.result?["id"]?.stringValue)
        let chat = try #require(created.result?["conversationID"]?.stringValue)
        let helper = try await runtime.createWorkspace(name: "Helper", directory: nil, provider: .claude, parentID: lead, task: "help",
                                                       existingDirectory: dir, temporary: true, startTask: false)
        _ = await call(runtime, "chat.setAutonomy", ["id": .string(chat), "on": .bool(true), "acknowledged": .bool(true)])
        #expect(await runtime.isAutonomous(CallContext(client: nil, origin: .mcp, workspaceID: helper.id)))
        _ = await call(runtime, "chat.setAutonomy", ["id": .string(chat), "on": .bool(false)])
        #expect(await !runtime.isAutonomous(CallContext(client: nil, origin: .mcp, workspaceID: helper.id)))
    }

    @Test(.timeLimit(.minutes(1))) func onlyYouMakeAScheduleAutonomous() async throws {
        let (runtime, dir) = try await workspaceRuntime()
        defer { try? FileManager.default.removeItem(at: dir) }
        let created = await call(runtime, "schedule.create", ["title": .string("Deploy"), "instruction": .string("Deploy the site"),
            "when": .object(["kind": .string("daily"), "time": .string("09:00")]), "autonomous": .bool(true)])
        let id = try #require(created.result?["id"]?.stringValue)
        #expect(try await runtime.schedules.get(id).autonomous == true)
        let workspace = await call(runtime, "workspace.create", ["name": .string("Agent")])
        let agent = try #require(workspace.result?["id"]?.stringValue)
        #expect(await call(runtime, "schedule.update", ["id": .string(id), "autonomous": .bool(false)], origin: .mcp, workspace: agent).error != nil)
        _ = await call(runtime, "schedule.update", ["id": .string(id), "autonomous": .bool(false)])
        #expect(try await runtime.schedules.get(id).autonomous == nil)
    }

    @Test(.timeLimit(.minutes(1))) func aScheduledRunsAutonomyEndsWithTheRun() async throws {
        let (runtime, dir) = try await workspaceRuntime()
        defer { try? FileManager.default.removeItem(at: dir) }
        let created = await call(runtime, "workspace.create", ["name": .string("Reports")])
        let workspaceID = try #require(created.result?["id"]?.stringValue)
        let chat = try #require(try await runtime.workspaces.get(workspaceID).conversationID)
        _ = try await runtime.conversations.setAutonomous(chat, true)
        await runtime.scheduleAutonomy.add(task: "run-1", chat: chat, workspace: workspaceID)
        await runtime.endScheduledAutonomy(taskID: "run-1")
        #expect(try await runtime.conversations.get(chat).autonomous != true)
        // Only once, and only for the run it was granted for.
        _ = try await runtime.conversations.setAutonomous(chat, true)
        await runtime.endScheduledAutonomy(taskID: "run-1")
        #expect(try await runtime.conversations.get(chat).autonomous == true)
    }
}
