import Foundation
import Testing
import LimaProtocol
@testable import LimaRuntime

struct BriefingTests {
    @Test(.timeLimit(.minutes(1))) func aBriefingIsDeliveredOncePerDayAtItsTime() async throws {
        let (runtime, dir) = try await workspaceRuntime()
        defer { try? FileManager.default.removeItem(at: dir) }
        var settings = BriefingSettings()
        settings.enabled = true
        settings.days = Array(1...7)
        settings.time = 9 * 60
        _ = await call(runtime, "briefing.settings", ["settings": try JSONValue.from(settings)])
        let morning = Calendar.current.startOfDay(for: Date()).addingTimeInterval(8 * 3600)
        await runtime.deliverBriefingIfDue(now: morning)
        #expect((await call(runtime, "briefing.history").result?.arrayValue ?? []).isEmpty, "not before its time")
        await runtime.deliverBriefingIfDue(now: morning.addingTimeInterval(2 * 3600))
        await runtime.deliverBriefingIfDue(now: morning.addingTimeInterval(3 * 3600))
        #expect(await call(runtime, "briefing.history").result?.arrayValue?.count == 1, "once a day, even when Lima opens late")
        // Agents need a grant; only you change settings.
        #expect(await call(runtime, "briefing.settings", origin: .mcp).error != nil)
    }
}
