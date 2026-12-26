import Foundation
import WidgetKit

/// Writes the widgets' snapshot (WidgetSnapshot, in the App Group) when the
/// Notebook's list or the recipe timers change, and reloads the widgets whose part
/// changed. Changes close together write once.
@MainActor
final class WidgetPublisher {
    static let shared = WidgetPublisher()

    static let notesKind = "dev.lima.phone.recent-notes"
    static let timersKind = "dev.lima.phone.timers"

    private var pending: Task<Void, Never>?
    private var last: WidgetSnapshot?

    /// What the widgets may see: the newest notes' titles (none for a locked note)
    /// and the running and paused timers. Never a note's text.
    static func snapshot(notes: [Note], timers: [CookTimers.Timer], saved: (String) -> Bool,
                         alarm: (String) -> UUID? = { _ in nil }, now: Date) -> WidgetSnapshot {
        let newest = notes.filter { $0.trashedAt == nil }.sorted { $0.modifiedAt > $1.modifiedAt }.prefix(WidgetSnapshot.noteLimit)
        let items = newest.map { note in
            WidgetSnapshot.NoteItem(id: note.id, title: note.isLocked ? nil : String(note.title.prefix(120)),
                                    locked: note.isLocked, pinned: note.pinned, modifiedAt: note.modifiedAt)
        }
        let live = timers.compactMap { timer -> WidgetSnapshot.TimerItem? in
            let status = timer.status(at: now)
            guard status == .running || status == .paused else { return nil }
            return WidgetSnapshot.TimerItem(
                sid: timer.sid, recipe: timer.cookbook, saved: saved(timer.cookbook), label: timer.label, title: timer.title,
                paused: status == .paused, endsAt: status == .running ? timer.endsAt.map { Date(timeIntervalSince1970: $0 / 1000) } : nil,
                remaining: status == .paused ? (timer.remainingMs ?? 0) / 1000 : nil, duration: timer.durationMs / 1000,
                alarm: alarm(timer.sid))
        }
        return WidgetSnapshot(notes: Array(items), timers: live)
    }

    func update() {
        pending?.cancel()
        pending = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(400))
            // The Notebook read away from the main thread, not here at launch.
            await NotebookStore.shared.preload()
            guard !Task.isCancelled else { return }
            self?.write()
        }
    }

    func write() {
        guard let url = WidgetSnapshot.url else { return }
        let snapshot = Self.snapshot(notes: NotebookStore.shared.list, timers: CookTimers.shared.visible,
                                     saved: { CookbookStore.shared.record($0) != nil },
                                     alarm: { CookTimers.shared.alarms.alarm(for: $0) }, now: Date())
        let before = last ?? WidgetSnapshot.read(from: url)
        guard snapshot != before || last == nil else { return }
        guard let data = try? snapshot.data(), (try? LimaGroup.write(data, to: url)) != nil else { return }
        last = snapshot
        if snapshot.notes != before.notes { WidgetCenter.shared.reloadTimelines(ofKind: Self.notesKind) }
        if snapshot.timers != before.timers { WidgetCenter.shared.reloadTimelines(ofKind: Self.timersKind) }
    }
}
