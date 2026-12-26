import Observation
import SwiftUI

/// Suggestions you dismissed or used, by id (a hash of the sentence, never its
/// text), so they don't come back for that text. On this phone only, under
/// Application Support/Lima/Notebook/suggestions.json; never synced.
@MainActor
final class SuggestionMemory {
    static let shared = SuggestionMemory(file: LocalFiles.root.appendingPathComponent("Notebook/suggestions.json"))

    private let file: URL
    private var ids: [String]
    private(set) var set: Set<String>

    init(file: URL) {
        self.file = file
        ids = (try? JSONDecoder().decode([String].self, from: Data(contentsOf: file))) ?? []
        set = Set(ids)
    }

    func forget(_ id: String) {
        guard !set.contains(id) else { return }
        ids.append(id)
        // The newest thousand are plenty.
        if ids.count > 1000 { ids.removeFirst(ids.count - 1000) }
        set = Set(ids)
        if let data = try? JSONEncoder().encode(ids) { try? LocalFiles.write(data, to: file) }
    }

    func remember(_ id: String) {
        guard set.contains(id) else { return }
        ids.removeAll { $0 == id }
        set = Set(ids)
        if let data = try? JSONEncoder().encode(ids) { try? LocalFiles.write(data, to: file) }
    }
}

/// The suggestions under one note's text, and what tapping them does. Found a
/// moment after you stop typing; nothing happens without a tap.
@Observable
@MainActor
final class NoteAssist {
    private(set) var suggestions: [NoteSuggestion] = []
    @ObservationIgnored private let memory: SuggestionMemory
    @ObservationIgnored private let alarms: NoteAlarms
    @ObservationIgnored private let toast: LimaToast
    @ObservationIgnored private var finding: Task<Void, Never>?
    @ObservationIgnored var now: () -> Date = { Date() }
    /// Alarms whose sentence became a checklist line (Add as task): still on
    /// offer, though checklist lines aren't read for suggestions.
    @ObservationIgnored private var carried: [NoteSuggestion] = []

    init(memory: SuggestionMemory = .shared, alarms: NoteAlarms = .shared, toast: LimaToast = .shared) {
        self.memory = memory
        self.alarms = alarms
        self.toast = toast
    }

    /// Looks again after `delay` (none in tests).
    func refresh(_ text: String, delay: Duration = .milliseconds(700)) {
        finding?.cancel()
        finding = Task { [weak self] in
            if delay > .zero { try? await Task.sleep(for: delay) }
            guard !Task.isCancelled, let self else { return }
            let found = self.found(in: text)
            if found != self.suggestions { self.suggestions = found }
        }
    }

    func refreshNow(_ text: String) {
        finding?.cancel()
        suggestions = found(in: text)
    }

    private func found(in text: String) -> [NoteSuggestion] {
        let fresh = NoteSuggestions.find(in: text, now: now(), dismissed: memory.set)
        let kept = carried.filter { alarm in !memory.set.contains(alarm.id) && !fresh.contains { $0.id == alarm.id } }
        return Array((kept + fresh).prefix(3))
    }

    func dismiss(_ suggestion: NoteSuggestion) {
        memory.forget(suggestion.id)
        suggestions.removeAll { $0.id == suggestion.id }
    }

    /// "Add as task": the text with the sentence as a checklist line, and a toast
    /// whose Undo puts the text back. `apply` makes the change in the editor and
    /// `current` reads it, so Undo only puts it back if nothing changed since.
    func accept(_ suggestion: NoteSuggestion, in text: String, apply: @escaping (String) -> Void, current: @escaping () -> String) {
        switch suggestion.kind {
        case .task:
            guard let changed = NoteSuggestions.addTask(suggestion, to: text) else {
                dismiss(suggestion)
                return
            }
            memory.forget(suggestion.id)
            // The sentence's alarm stays on offer once it's a checklist line.
            let alarms = suggestions.filter { !$0.isTask && $0.sentence == suggestion.sentence }
            carried.append(contentsOf: alarms)
            apply(changed)
            refreshNow(changed)
            toast.show("Added as a task", detail: suggestion.label) { [weak self] in
                guard current() == changed else { return }
                self?.memory.remember(suggestion.id)
                self?.carried.removeAll { alarm in alarms.contains { $0.id == alarm.id } }
                apply(text)
                self?.refreshNow(text)
            }
        case .alarm(let date):
            Task { await setAlarm(suggestion, at: date) }
        }
    }

    func setAlarm(_ suggestion: NoteSuggestion, at date: Date) async {
        do {
            let alarm = try await alarms.set(date, label: suggestion.label, now: now())
            memory.forget(suggestion.id)
            suggestions.removeAll { $0.id == suggestion.id }
            let when = NoteAlarms.describe(date, now: now())
            toast.show(alarm.way == .alarm ? "Alarm set for \(when)" : "Reminder set for \(when)",
                       detail: alarm.way == .alarm ? suggestion.label : "\(suggestion.label) · as a notification") { [weak self] in
                self?.alarms.cancel(alarm)
                self?.memory.remember(suggestion.id)
                self?.suggestions.insert(suggestion, at: 0)
            }
        } catch {
            toast.show((error as? LocalizedError)?.errorDescription ?? "The alarm wasn't set")
        }
    }

    /// The button's words: "Add as task", "Set alarm 7:00 AM".
    func title(_ suggestion: NoteSuggestion) -> String {
        switch suggestion.kind {
        case .task: "Add as task"
        case .alarm(let date): "Set alarm \(NoteAlarms.describe(date, now: now()))"
        }
    }
}

// MARK: Views

/// Quiet suggestions under the text: what it is, why, and a way to say no.
struct SuggestionsBar: View {
    let assist: NoteAssist
    var accept: (NoteSuggestion) -> Void

    var body: some View {
        if !assist.suggestions.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 10) {
                    ForEach(assist.suggestions) { suggestion in
                        chip(suggestion)
                            .transition(.opacity.combined(with: .scale(scale: 0.96)))
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
            }
            .background(Theme.side)
            .overlay(alignment: .top) { Divider() }
            .animation(.snappy(duration: 0.25), value: assist.suggestions.map(\.id))
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("note-suggestions")
        }
    }

    private func chip(_ suggestion: NoteSuggestion) -> some View {
        HStack(spacing: 4) {
            Button {
                accept(suggestion)
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: suggestion.isTask ? "checklist" : "alarm")
                        .font(.subheadline)
                        .foregroundStyle(Theme.accent)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(assist.title(suggestion)).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.accent)
                        Text(suggestion.because).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                    }
                }
                .padding(.leading, 12)
                .padding(.vertical, 8)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier(suggestion.isTask ? "suggestion-task" : "suggestion-alarm")
            Button {
                assist.dismiss(suggestion)
            } label: {
                Image(systemName: "xmark").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                    .frame(width: 30, height: 30).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Dismiss")
            .accessibilityIdentifier("suggestion-dismiss")
            .padding(.trailing, 4)
        }
        .frame(maxWidth: 320, alignment: .leading)
        .background(Theme.card, in: .rect(cornerRadius: Theme.Radius.card))
    }
}

/// While you dictate: what's heard so far, live, with Done and Cancel.
struct DictationPanel: View {
    let dictation: Dictation
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var pulse = false

    var body: some View {
        switch dictation.state {
        case .idle:
            EmptyView()
        case .failed(let message):
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: "mic.slash").foregroundStyle(.secondary)
                Text(message).font(.subheadline).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                Button("OK") { dictation.dismissError() }.font(.subheadline.weight(.semibold)).foregroundStyle(Theme.accent)
            }
            .padding(16)
            .background(Theme.side)
            .overlay(alignment: .top) { Divider() }
            .accessibilityIdentifier("dictation-error")
        default:
            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 8) {
                    Circle().fill(Color.red).frame(width: 8, height: 8)
                        .opacity(reduceMotion ? 1 : (pulse ? 0.35 : 1))
                        .animation(reduceMotion ? nil : .easeInOut(duration: 0.8).repeatForever(), value: pulse)
                    Text(dictation.state == .starting ? "Getting ready…" : dictation.state == .finishing ? "Finishing…" : "Listening on this iPhone")
                        .font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                    Spacer()
                }
                ScrollViewReader { reader in
                    ScrollView {
                        Text(dictation.live.isEmpty ? "Speak, and your words show here." : dictation.live)
                            .font(.body)
                            .foregroundStyle(dictation.live.isEmpty ? .tertiary : .primary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .id("end")
                            .accessibilityIdentifier("dictation-live")
                    }
                    .frame(maxHeight: 120)
                    .onChange(of: dictation.live) { reader.scrollTo("end", anchor: .bottom) }
                }
                HStack(spacing: 12) {
                    Button("Cancel", role: .cancel) { dictation.cancel() }
                        .buttonStyle(.bordered)
                        .tint(.secondary)
                        .accessibilityIdentifier("dictation-cancel")
                    Spacer()
                    Button {
                        dictation.finish()
                    } label: {
                        Label("Done", systemImage: "checkmark").font(.headline)
                    }
                    .buttonStyle(.borderedProminent).foregroundStyle(Theme.onAccent)
                    .tint(Theme.accent)
                    .disabled(dictation.state == .finishing)
                    .accessibilityIdentifier("dictation-done")
                }
            }
            .padding(16)
            .background(Theme.side)
            .overlay(alignment: .top) { Divider() }
            .onAppear { pulse = true }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("dictation-panel")
        }
    }
}

/// Dictation's last step, shared by the editor and the quick note: the cleaned
/// text goes in, and the toast's Undo brings back what you actually said.
@MainActor
enum DictationInsert {
    /// Cleans `raw` for where it goes, puts it in with `insert` (which returns the
    /// range it took), and offers Undo with `restore` when cleaning changed anything.
    static func finish(_ raw: String, startsSentence: Bool, toast: LimaToast = .shared,
                       insert: (String) -> NSRange?, restore: @escaping (NSRange, String, String) -> Void) {
        guard !raw.isEmpty else { return }
        let cleaned = DictationCleaner.clean(raw, startsSentence: startsSentence)
        guard !cleaned.text.isEmpty, let range = insert(cleaned.text) else { return }
        if cleaned.changed {
            toast.show("Dictation cleaned up", detail: cleaned.summary) {
                restore(range, cleaned.text, raw)
            }
        }
    }
}
