import AppIntents
import SwiftUI
import WidgetKit

/// Quick Note: a tap opens a new quick note in the Notebook (`lima://note/new`).
struct QuickNoteWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "dev.lima.phone.quick-note", provider: StaticProvider()) { _ in
            QuickNoteView()
        }
        .configurationDisplayName("Quick Note")
        .description("Start a note in Lima's Notebook.")
        .supportedFamilies([.systemSmall, .accessoryCircular, .accessoryInline])
    }
}

/// A widget that shows the same thing all day.
struct StaticProvider: TimelineProvider {
    struct Entry: TimelineEntry { var date = Date() }
    func placeholder(in context: Context) -> Entry { Entry() }
    func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) { completion(Entry()) }
    func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
        completion(Timeline(entries: [Entry()], policy: .never))
    }
}

struct QuickNoteView: View {
    @Environment(\.widgetFamily) private var family

    var body: some View {
        Group {
            switch family {
            case .accessoryCircular:
                ZStack {
                    AccessoryWidgetBackground()
                    Image(systemName: "square.and.pencil").font(.title2.weight(.medium))
                }
                .accessibilityLabel("Quick Note")
            case .accessoryInline:
                Label("Quick Note", systemImage: "square.and.pencil")
            default:
                VStack(alignment: .leading, spacing: 0) {
                    Image(systemName: "square.and.pencil")
                        .font(.title2.weight(.semibold))
                        .foregroundStyle(Theme.accent)
                        .frame(width: 44, height: 44)
                        .background(Theme.accent.opacity(0.1), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    Spacer()
                    Text("Quick Note").font(.headline)
                    Text("Notebook").font(.subheadline).foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .widgetURL(LimaLink.newNote.url)
        .limaWidgetBackground()
    }
}

/// Recent Notes: the newest notes' titles, each opening its note. A locked note is
/// only "Locked"; the snapshot doesn't have its title or anything else.
struct RecentNotesWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "dev.lima.phone.recent-notes", provider: SnapshotProvider()) { entry in
            RecentNotesView(notes: entry.snapshot.notes)
        }
        .configurationDisplayName("Recent Notes")
        .description("Your newest notes in Lima's Notebook.")
        .supportedFamilies([.systemMedium, .systemLarge])
    }
}

struct RecentNotesView: View {
    let notes: [WidgetSnapshot.NoteItem]
    @Environment(\.widgetFamily) private var family

    var body: some View {
        let shown = Array(notes.prefix(family == .systemLarge ? 6 : 3))
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Label("Notebook", systemImage: "note.text").font(.subheadline.weight(.semibold))
                Spacer()
                Link(destination: LimaLink.newNote.url) {
                    Image(systemName: "square.and.pencil").font(.subheadline.weight(.semibold))
                }
                .accessibilityLabel("Quick Note")
            }
            .foregroundStyle(Theme.accent)
            if shown.isEmpty {
                Spacer()
                Text("No notes yet").font(.subheadline).foregroundStyle(.secondary).frame(maxWidth: .infinity)
                Spacer()
            } else {
                ForEach(shown) { note in
                    Link(destination: LimaLink.note(note.id).url) { row(note) }
                }
                Spacer(minLength: 0)
            }
        }
        .privacySensitive()
        .widgetURL(LimaLink.page(.notebook).url)
        .limaWidgetBackground()
    }

    private func row(_ note: WidgetSnapshot.NoteItem) -> some View {
        HStack(spacing: 8) {
            if note.locked {
                Image(systemName: "lock.fill").font(.caption).foregroundStyle(.secondary)
                Text("Locked").font(.subheadline.weight(.medium)).foregroundStyle(.secondary)
            } else {
                if note.pinned { Image(systemName: "pin.fill").font(.caption2).foregroundStyle(.secondary) }
                Text(note.title ?? "Untitled").font(.subheadline.weight(.medium)).lineLimit(1)
            }
            Spacer(minLength: 4)
            Text(Date(timeIntervalSince1970: note.modifiedAt / 1000), format: .relative(presentation: .named))
                .font(.caption).foregroundStyle(.secondary).lineLimit(1)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
        .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }
}

/// Open in Lima: the page you choose (Search, YouTube, Notebook, Cookbook, Pages).
struct OpenPageWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "dev.lima.phone.open-page", intent: OpenPageConfiguration.self, provider: OpenPageProvider()) { entry in
            OpenPageView(page: entry.page)
        }
        .configurationDisplayName("Open in Lima")
        .description("Opens Lima on the page you choose.")
        .supportedFamilies([.systemSmall, .accessoryCircular, .accessoryInline])
    }
}

struct OpenPageProvider: AppIntentTimelineProvider {
    struct Entry: TimelineEntry {
        var date = Date()
        var page: LimaPage
    }

    func placeholder(in context: Context) -> Entry { Entry(page: .search) }
    func snapshot(for configuration: OpenPageConfiguration, in context: Context) async -> Entry { Entry(page: configuration.page) }
    func timeline(for configuration: OpenPageConfiguration, in context: Context) async -> Timeline<Entry> {
        Timeline(entries: [Entry(page: configuration.page)], policy: .never)
    }
}

struct OpenPageView: View {
    let page: LimaPage
    @Environment(\.widgetFamily) private var family

    var body: some View {
        Group {
            switch family {
            case .accessoryCircular:
                ZStack {
                    AccessoryWidgetBackground()
                    Image(systemName: page.symbol).font(.title2.weight(.medium))
                }
                .accessibilityLabel("Lima \(page.title)")
            case .accessoryInline:
                Label("Lima \(page.title)", systemImage: page.symbol)
            default:
                VStack(alignment: .leading, spacing: 0) {
                    Image(systemName: page.symbol)
                        .font(.title2.weight(.semibold))
                        .foregroundStyle(Theme.accent)
                        .frame(width: 44, height: 44)
                        .background(Theme.accent.opacity(0.1), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    Spacer()
                    Text(page.title).font(.headline)
                    Text("Lima").font(.subheadline).foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .widgetURL(LimaLink.page(page).url)
        .limaWidgetBackground()
    }
}

/// Control Center's Quick Note.
struct QuickNoteControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "dev.lima.phone.quick-note-control") {
            ControlWidgetButton(action: QuickNoteIntent()) {
                Label("Quick Note", systemImage: "square.and.pencil")
            }
        }
        .displayName("Quick Note")
        .description("Start a note in Lima's Notebook.")
    }
}
