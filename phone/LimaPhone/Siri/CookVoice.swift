import Foundation
import UIKit
import UserNotifications

/// What Siri says when it can't do what you asked. Siri reads it out as it is.
enum SiriFailure: Error, Equatable, CustomLocalizedStringResourceConvertible {
    case locked, notCooking, recipeGone, noTimer, noTimers, slow
    case noSteps(String)
    case unknownIngredient(String)
    case other(String)

    var text: String {
        switch self {
        case .locked: "Unlock your iPhone first. Lima's notes and recipes can't be read while it's locked."
        case .notCooking: "You're not cooking anything in Lima. Say \"Cook a recipe in Lima\" to start."
        case .recipeGone: "That recipe isn't in your Cookbook. If it's open from a web page, save it to the Cookbook first."
        case .noTimer: "This step has no timer."
        case .noTimers: "No recipe timers are running."
        case .slow: "Lima took too long to answer. Try again."
        case .noSteps(let title): "\(title) has no steps to read."
        case .unknownIngredient(let title): "I can't find that in \(title)."
        case .other(let why): why
        }
    }

    var localizedStringResource: LocalizedStringResource { "\(text)" }
}

/// Cook along by voice: what the Siri actions (SiriIntents.swift) do and say. It
/// moves the same run, ticks and timers as the recipe page (cookbook.js), so the
/// page, the widgets, the alarms and your Macs all follow. How a recipe is read
/// (the order of its steps, a step's timer, amounts at your servings) comes from
/// Lima's own modules, through phone-cookbook.js `cookPlan`.
@MainActor
final class CookVoice {
    static let shared = CookVoice(store: .shared, timers: .shared, unlocked: { UIApplication.shared.isProtectedDataAvailable })

    struct Plan: Codable, Equatable, Sendable {
        struct StepTimer: Codable, Equatable, Sendable {
            var minutes: Double
            var label: String
            var typical: Bool
        }
        struct Step: Codable, Equatable, Sendable {
            var text: String
            var say: String
            var timer: StepTimer?
        }
        struct Ingredient: Codable, Equatable, Sendable {
            var name: String
            /// One for each line with this name; "" when the recipe gives no amount.
            var amounts: [String]
        }
        var order: [Int]
        var steps: [Step]
        var ingredients: [Ingredient]
    }

    /// The recipe being cooked and where it is.
    struct Place {
        var id: String
        var title: String
        var plan: Plan
        /// Its place in Cook along's order.
        var at: Int
        var step: Int { plan.order[at] }
        var isLast: Bool { at == plan.order.count - 1 }
    }

    let store: CookbookStore
    let timers: CookTimers
    private let unlocked: () -> Bool
    /// The plan of the recipe you're cooking, on disk too (`Cookbook/cooking.json`):
    /// with Lima closed, Siri's answer doesn't wait for the module host to start.
    private struct Kept: Codable { var key: JSON; var plan: Plan }
    private var kept: Kept?
    private var keptFile: URL { store.root.appendingPathComponent("cooking.json") }
    /// A run nobody touched for this long isn't what you're cooking now.
    static let forgotten = 12 * 3_600_000.0

    init(store: CookbookStore, timers: CookTimers, unlocked: @escaping () -> Bool = { true }) {
        self.store = store
        self.timers = timers
        self.unlocked = unlocked
    }

    /// Before anything reads your things. With the phone locked the files can't be
    /// read, and a store that tried would think it's empty, so nothing is touched.
    func ready() throws {
        guard unlocked() else { throw SiriFailure.locked }
        store.load()
        timers.load()
        if self === Self.shared { timers.applyLeftActions() }
    }

    // MARK: The recipe

    func plan(for record: JSON) async throws -> Plan {
        // Only what the plan is made from: ticking a step off doesn't change it.
        let state = record["state"]
        let version = Bundle.main.infoDictionary?["CFBundleVersion"] as? String
        let key: JSON = ["id": record["id"], "recipe": record["recipe"], "servings": state["servings"], "system": state["system"],
                         "order": state["order"], "lima": JSON(version)]
        if kept == nil { kept = try? LocalFiles.read(keptFile)?.decode(Kept.self) }
        if let kept, kept.key == key { return kept.plan }
        let plan = try await Self.within(seconds: 10) {
            try await ModuleHost.shared.call("phone-cookbook.js", "cookPlan", [record], as: Plan.self)
        }
        let made = Kept(key: key, plan: plan)
        kept = made
        if let json = try? JSON(encoding: made) { try? LocalFiles.write(json, to: keptFile) }
        return plan
    }

    /// The run changed last: what you're cooking now. A recipe deleted since, or a run
    /// left going yesterday, isn't; one of a page's recipe, not saved, only says so.
    private var run: JSON? {
        let since = LocalFiles.now() - Self.forgotten
        let recent = timers.activeRuns.filter { ($0["rev"].number ?? 0) > since }
        let saved = recent.filter { store.record($0["cookbook"].textValue) != nil }
        return (saved.isEmpty ? timers.localRuns.filter(recent.contains) : saved).max { ($0["rev"].number ?? 0) < ($1["rev"].number ?? 0) }
    }

    var cookingID: String? { run?["cookbook"].string }

    func place() async throws -> Place {
        try ready()
        guard let run, let id = run["cookbook"].string else { throw SiriFailure.notCooking }
        guard let record = store.record(id) else { throw SiriFailure.recipeGone }
        let plan = try await plan(for: record)
        guard !plan.order.isEmpty else { throw SiriFailure.noSteps(record["title"].textValue) }
        let step = run["step"].int ?? plan.order[0]
        return Place(id: id, title: record["title"].textValue, plan: plan, at: plan.order.firstIndex(of: step) ?? 0)
    }

    // MARK: Cook along

    /// Starts Cook along where the page would: the step it's on if it's going,
    /// else the first one not done yet.
    func start(_ id: String) async throws -> String {
        try ready()
        guard let record = store.record(id) else { throw SiriFailure.recipeGone }
        let title = record["title"].textValue
        let plan = try await plan(for: record)
        guard !plan.order.isEmpty else { throw SiriFailure.noSteps(title) }
        let going = timers.activeRuns.first { $0["cookbook"].string == id }?["step"].int
        let done = Set(record["state"]["done"].items.compactMap(\.int))
        let step = going.flatMap { plan.order.contains($0) ? $0 : nil } ?? plan.order.first { !done.contains($0) } ?? plan.order[0]
        if going == step, cookingID != id { timers.stopRun(recipe: id) }
        timers.setRun(recipe: id, step: step, steps: plan.steps.count, title: title)
        let place = Place(id: id, title: title, plan: plan, at: plan.order.firstIndex(of: step) ?? 0)
        return "Cooking \(title). \(say(place))"
    }

    func repeatStep() async throws -> String { say(try await place()) }

    /// The step you're on is done, on to the next; after the last one, finished.
    func next() async throws -> String {
        var place = try await place()
        if place.isLast {
            store.update(place.id) { record in
                record["state"]["done"] = []
                record["cookedAt"] = .number(LocalFiles.now())
            }
            timers.stopRun(recipe: place.id)
            return "That was the last step. \(place.title) is done."
        }
        let finished = place.step
        store.update(place.id) { record in
            var done = record["state"]["done"].items
            if !done.contains(where: { $0.int == finished }) { done.append(JSON(finished)) }
            record["state"]["done"] = .array(done)
        }
        place.at += 1
        move(to: place)
        return say(place)
    }

    /// Back a step, which isn't done after all.
    func back() async throws -> String {
        var place = try await place()
        guard place.at > 0 else { return "You're on the first step. \(say(place))" }
        place.at -= 1
        let again = place.step
        store.update(place.id) { record in
            record["state"]["done"] = .array(record["state"]["done"].items.filter { $0.int != again })
        }
        move(to: place)
        return say(place)
    }

    /// Leaves Cook along. The ticks and the timers stay, as on the page.
    func stop() async throws -> String {
        let place = try await place()
        timers.stopRun(recipe: place.id)
        let running = timers.timers(for: place.id).contains { $0.status(at: Date()) == .running }
        return "Stopped cooking \(place.title)." + (running ? " Its timers are still running." : "")
    }

    private func move(to place: Place) {
        timers.setRun(recipe: place.id, step: place.step, steps: place.plan.steps.count, title: place.title)
    }

    private func say(_ place: Place) -> String {
        let step = place.plan.steps[place.step]
        let count = place.plan.order.count
        var text = place.isLast && count > 1 ? "Last step. " : "Step \(place.at + 1) of \(count). "
        text += step.say
        if let last = step.say.last, !".!?".contains(last) { text += "." }
        if let going = stepTimer(place).going, going.status(at: Date()) != .done {
            text += " " + Self.state(going, name: "Its timer", at: Date())
        }
        return text
    }

    // MARK: Amounts

    func ingredients() async throws -> [Plan.Ingredient] { try await place().plan.ingredients }

    /// "1 tablespoon of butter, and another 115 grams."
    func amount(of name: String) async throws -> String {
        let place = try await place()
        guard let item = Self.matches(name, in: place.plan.ingredients).first else { throw SiriFailure.unknownIngredient(place.title) }
        return Self.say(item)
    }

    static func say(_ item: Plan.Ingredient) -> String {
        let amounts = item.amounts.filter { !$0.isEmpty }
        guard let first = amounts.first else { return "The recipe doesn't say how much: \(item.name)." }
        // "3 eggs", "2 to 3 cloves garlic", but "250 grams of flour".
        let counted = first.last.map { $0.isNumber } ?? false
        var text = "\(first)\(counted ? "" : " of") \(item.name)"
        for more in amounts.dropFirst() { text += ", and another \(more)" }
        return text + "."
    }

    /// The ingredients `query` names, best first: its exact name, else each one with
    /// all its words. "eggs" finds "egg"; "butter" is butter before peanut butter.
    static func matches(_ query: String, in items: [Plan.Ingredient]) -> [Plan.Ingredient] {
        let wanted = words(query)
        guard !wanted.isEmpty else { return [] }
        let found = items.filter { item in
            let have = Set(words(item.name))
            return wanted.allSatisfy(have.contains)
        }
        if let exact = found.first(where: { words($0.name) == wanted }) { return [exact] }
        return found.sorted { words($0.name).count < words($1.name).count }
    }

    /// Words to compare: no accents, no case, no plural.
    nonisolated static func words(_ text: String) -> [String] {
        text.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: nil)
            .split { !$0.isLetter && !$0.isNumber }
            .map { word in
                if word.count > 4, word.hasSuffix("oes") { return String(word.dropLast(2)) }
                return word.count > 3 && word.hasSuffix("s") && !word.hasSuffix("ss") ? String(word.dropLast()) : String(word)
            }
    }

    // MARK: Timers

    enum TimerMove: Sendable { case start, pause, resume, addFive, stop }

    /// The step's timer as cookbook.js `stepTimer` has it: one already going for the
    /// step, wherever it was started, else the step's own time, else a typical one.
    private func stepTimer(_ place: Place) -> (going: CookTimers.Timer?, offer: Plan.StepTimer?) {
        let mine = timers.visible.filter { $0.cookbook == place.id && $0.step == place.step }
        return (mine.first { $0.status(at: Date()) != .done } ?? mine.first, place.plan.steps[place.step].timer)
    }

    func timer(_ move: TimerMove) async throws -> String {
        try ready()
        if move == .start { return try await startTimer() }
        guard let timer = try await target(for: move) else { throw SiriFailure.noTimers }
        let name = Self.name(timer, among: current(at: Date()), start: true)
        switch move {
        case .pause: timers.pause(timer.sid)
        case .resume: timers.resume(timer.sid)
        case .addFive: timers.addFive(timer.sid)
        case .stop: timers.reset(timer.sid)
        case .start: break
        }
        await rung()
        switch move {
        case .stop: return "\(name) is stopped."
        case .pause: return "\(name) is paused with \(Self.duration(timers.left(timer.sid))) left."
        default: return "\(name) has \(Self.duration(timers.left(timer.sid))) left." + (move == .resume || move == .addFive ? await silence() : "")
        }
    }

    private func startTimer() async throws -> String {
        let place = try await place()
        let (going, offer) = stepTimer(place)
        if let going {
            switch going.status(at: Date()) {
            case .running: return "It's already going. \(Self.duration(going.left(at: Date()))) left."
            case .paused:
                timers.resume(going.sid)
                await rung()
                return "Going again. \(Self.duration(timers.left(going.sid))) left." + (await silence())
            default: break
            }
        }
        guard let offer else { throw SiriFailure.noTimer }
        timers.start(label: String("Step \(place.at + 1), \(offer.label)".prefix(120)), recipe: place.id, recipeTitle: String(place.title.prefix(120)),
                     step: place.step, index: 0, seconds: max(1, Int((offer.minutes * 60).rounded())))
        await rung()
        let length = Self.duration(offer.minutes * 60)
        let said = offer.typical ? "The recipe gives no time, so I started the usual \(length)." : "Timer started: \(length)."
        return said + (await silence())
    }

    /// How long after its end a timer is the one you mean before any other (ms).
    static let ringing = 5 * 60_000.0

    /// Which timer you mean: the step's own if it can do that, else the first
    /// of those worth talking about. Stop and five more minutes mean one that just rang before any other.
    private func target(for move: TimerMove) async throws -> CookTimers.Timer? {
        let now = Date()
        let able = current(at: now).filter { timer in
            switch (move, timer.status(at: now)) {
            case (.pause, .running), (.resume, .paused), (.addFive, .running), (.addFive, .paused), (.addFive, .done): true
            case (.stop, .running), (.stop, .paused), (.stop, .done): true
            default: false
            }
        }
        if move == .stop || move == .addFive, let ringing = able.first(where: {
            $0.status(at: now) == .done && CookTimers.Timer.ms(now) - ($0.endsAt ?? 0) < Self.ringing
        }) { return ringing }
        if cookingID != nil, let place = try? await place(), let own = able.first(where: { $0.cookbook == place.id && $0.step == place.step }) { return own }
        return able.first
    }

    /// The timers worth talking about: the recipe you're cooking first, then what's
    /// running, soonest first, then paused. One that ran out over an hour ago and was
    /// never put away isn't.
    private func current(at now: Date) -> [CookTimers.Timer] {
        let cooking = cookingID
        func rank(_ timer: CookTimers.Timer) -> (Int, Int, Double) {
            let state = switch timer.status(at: now) { case .done: 0; case .running: 1; default: 2 }
            return (timer.cookbook == cooking ? 0 : 1, state, timer.left(at: now))
        }
        return timers.visible
            .filter { $0.status(at: now) != .done || CookTimers.Timer.ms(now) - ($0.endsAt ?? 0) < 3_600_000 }
            .sorted { rank($0) < rank($1) }
    }

    func timeLeft() throws -> String {
        try ready()
        let now = Date()
        let shown = current(at: now)
        guard !shown.isEmpty else { throw SiriFailure.noTimers }
        return shown.prefix(4).map { Self.state($0, name: Self.name($0, among: shown, start: true), at: now) }.joined(separator: " ")
    }

    private static func state(_ timer: CookTimers.Timer, name: String, at now: Date) -> String {
        switch timer.status(at: now) {
        case .running: "\(name) has \(duration(timer.left(at: now))) left."
        case .paused: "\(name) is paused with \(duration(timer.left(at: now))) left."
        default: "\(name) is up."
        }
    }

    /// "The timer", or "The step 3 timer" when there are several, with the recipe
    /// when they're from different ones.
    static func name(_ timer: CookTimers.Timer, among all: [CookTimers.Timer], start: Bool) -> String {
        let the = start ? "The" : "the"
        guard all.count > 1 else { return "\(the) timer" }
        let step = timer.label.split(separator: ",").first.map { $0.lowercased() } ?? "step"
        let recipe = Set(all.map(\.cookbook)).count > 1 ? " for \(timer.title)" : ""
        return "\(the) \(step) timer\(recipe)"
    }

    /// "45 seconds", "4 minutes 10 seconds", "12 minutes", "1 hour 5 minutes".
    static func duration(_ seconds: TimeInterval) -> String {
        let total = max(0, Int(seconds.rounded()))
        func count(_ n: Int, _ unit: String) -> String { "\(n) \(unit)\(n == 1 ? "" : "s")" }
        if total < 60 { return count(total, "second") }
        // The seconds only matter near the end.
        if total < 600 {
            return count(total / 60, "minute") + (total % 60 == 0 ? "" : " " + count(total % 60, "second"))
        }
        let minutes = Int((Double(total) / 60).rounded())
        if minutes < 60 { return count(minutes, "minute") }
        return count(minutes / 60, "hour") + (minutes % 60 == 0 ? "" : " " + count(minutes % 60, "minute"))
    }

    /// The alarm is set before Siri answers: iOS may stop Lima right after. Not
    /// waited for long, as a first timer may be asking to allow alarms.
    private func rung() async {
        _ = try? await Self.within(seconds: 4) { [timers] in await timers.settled() }
    }

    /// Said after a timer starts when nothing may ring.
    private func silence() async -> String {
        guard timers.alarms.scheduler.authorized != true, self === Self.shared else { return "" }
        let status = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
        switch status {
        case .authorized, .provisional, .ephemeral: return ""
        default: return " Lima isn't allowed to ring yet. Open Lima to see the time, and allow alarms for Lima in Settings."
        }
    }

    // MARK: Shopping

    func addToShopping(_ id: String) throws -> String {
        try ready()
        guard let record = store.record(id) else { throw SiriFailure.recipeGone }
        let title = record["title"].textValue
        if store.isShopping(id) { return "\(title) is already on your shopping list." }
        store.toggleShopping(id)
        return "Added the ingredients for \(title) to your shopping list."
    }

    /// What's left to buy.
    func shopping() async throws -> [String] {
        try ready()
        let records = store.shopping.recipes.compactMap { store.record($0) }
        guard !records.isEmpty else { return [] }
        let lines = try await Self.within(seconds: 10) {
            try await ModuleHost.shared.call("phone-cookbook.js", "shopping", [.array(records)], as: [String].self)
        }
        return lines.filter { !store.shopping.checked.contains($0) }
    }

    func sayShopping() async throws -> String {
        let lines = try await shopping()
        if lines.isEmpty { return store.shopping.recipes.isEmpty ? "Your shopping list is empty." : "Everything on your shopping list is ticked off." }
        let spoken = try await Self.within(seconds: 10) {
            try await ModuleHost.shared.call("phone-cookbook.js", "spokenAll", [try JSON(encoding: lines)], as: [String].self)
        }
        return "\(lines.count) \(lines.count == 1 ? "thing" : "things") to buy: \(spoken.joined(separator: "; "))."
    }

    // MARK: Time

    /// `work`, or `SiriFailure.slow` if it isn't done in time: Siri gives up on an
    /// action that doesn't answer, without saying why.
    static func within<T: Sendable>(seconds: Double, _ work: @escaping @MainActor () async throws -> T) async throws -> T {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<T, any Error>) in
            var waiting: CheckedContinuation<T, any Error>? = continuation
            func answer(_ result: Result<T, any Error>) {
                waiting?.resume(with: result)
                waiting = nil
            }
            let clock = Task { @MainActor in
                try await Task.sleep(for: .seconds(seconds))
                answer(.failure(SiriFailure.slow))
            }
            Task { @MainActor in
                do { answer(.success(try await work())) } catch { answer(.failure(error)) }
                clock.cancel()
            }
        }
    }

    /// Time for what follows a change (the relay, the note's history) after Siri
    /// has answered, when Lima isn't on screen.
    static func finishInBackground() {
        let app = UIApplication.shared
        var id = UIBackgroundTaskIdentifier.invalid
        let end = { if id != .invalid { app.endBackgroundTask(id); id = .invalid } }
        id = app.beginBackgroundTask(withName: "Siri") { MainActor.assumeIsolated { end() } }
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(8))
            end()
        }
    }
}

extension CookTimers {
    /// What a timer has left now.
    func left(_ sid: String) -> TimeInterval { visible.first { $0.sid == sid }?.left(at: Date()) ?? 0 }
}
