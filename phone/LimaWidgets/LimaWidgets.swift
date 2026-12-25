import SwiftUI
import WidgetKit

/// Lima's widgets: Quick Note, Recent Notes, Cooking Timers, Open in Lima, the
/// Quick Note control, and the recipe timers' alarms as Live Activities. They
/// read only the App Group's snapshot (WidgetSnapshot) and open Lima by its
/// `lima://` links (docs/architecture/phone.md, Widgets).
@main
struct LimaWidgets: WidgetBundle {
    var body: some Widget {
        QuickNoteWidget()
        RecentNotesWidget()
        TimersWidget()
        OpenPageWidget()
        QuickNoteControl()
        if #available(iOS 26, *) { TimerLiveActivity() }
    }
}

/// The snapshot as of a moment.
struct SnapshotEntry: TimelineEntry {
    var date: Date
    var snapshot: WidgetSnapshot
}

/// Reads the snapshot. The app reloads the widgets when it changes, so a timeline
/// only needs a new entry where a running timer ends.
struct SnapshotProvider: TimelineProvider {
    func placeholder(in context: Context) -> SnapshotEntry { SnapshotEntry(date: Date(), snapshot: .sample) }

    func getSnapshot(in context: Context, completion: @escaping (SnapshotEntry) -> Void) {
        let snapshot = WidgetSnapshot.read()
        completion(SnapshotEntry(date: Date(), snapshot: context.isPreview && snapshot.notes.isEmpty && snapshot.timers.isEmpty ? .sample : snapshot))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<SnapshotEntry>) -> Void) {
        let now = Date(), snapshot = WidgetSnapshot.read()
        let ends = snapshot.timers.compactMap(\.endsAt).filter { $0 > now }.sorted()
        let entries = [SnapshotEntry(date: now, snapshot: snapshot)] + ends.map { end in
            var later = snapshot
            later.timers.removeAll { $0.endsAt.map { $0 <= end } ?? false }
            return SnapshotEntry(date: end, snapshot: later)
        }
        completion(Timeline(entries: entries, policy: .never))
    }
}

extension WidgetSnapshot {
    static var sample: WidgetSnapshot {
        let now = Date()
        return WidgetSnapshot(
            notes: [
                NoteItem(id: "sample-1", title: "Groceries for Sunday", locked: false, pinned: true, modifiedAt: now.timeIntervalSince1970 * 1000 - 600_000),
                NoteItem(id: "sample-2", title: nil, locked: true, pinned: false, modifiedAt: now.timeIntervalSince1970 * 1000 - 7_200_000),
                NoteItem(id: "sample-3", title: "Ideas for the garden", locked: false, pinned: false, modifiedAt: now.timeIntervalSince1970 * 1000 - 86_400_000),
            ],
            timers: [
                TimerItem(sid: "sample/0/0", recipe: "sample", saved: true, label: "Simmer", title: "Tomato Soup",
                          paused: false, endsAt: now.addingTimeInterval(9 * 60), remaining: nil, duration: 15 * 60),
            ])
    }
}

/// Lima's look in a widget: graphite on the system's background, SF, round corners.
extension View {
    func limaWidgetBackground() -> some View {
        containerBackground(for: .widget) { Color(uiColor: .systemBackground) }
    }
}
