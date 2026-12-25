import SwiftUI

/// The bottled YouTube's video, small, above the tab bar while you're in
/// another section: its title and channel, play/pause and next (Play Next
/// first). Tap it to go back to YouTube.
struct MiniPlayer: View {
    var open: () -> Void
    @State private var player = YouTubePlayer.shared
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack {
            if let now = player.nowPlaying {
                HStack(spacing: 12) {
                    Button(action: open) {
                        HStack(spacing: 12) {
                            AsyncImage(url: now.artwork) { image in
                                image.resizable().scaledToFill()
                            } placeholder: {
                                Image(systemName: "play.rectangle").foregroundStyle(.secondary)
                            }
                            .frame(width: 52, height: 30)
                            .background(Color(uiColor: .tertiarySystemFill))
                            .clipShape(.rect(cornerRadius: 6))
                            VStack(alignment: .leading, spacing: 1) {
                                Text(now.title.isEmpty ? "YouTube" : now.title)
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(.primary)
                                let next = player.queue.videos.first.map { "Next: \($0.title)" }
                                if let line = next ?? (now.artist.isEmpty ? nil : now.artist) {
                                    Text(line).font(.caption).foregroundStyle(.secondary)
                                }
                            }
                            .lineLimit(1)
                            Spacer(minLength: 0)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("\(now.title), YouTube")
                    .accessibilityHint("Opens YouTube")
                    .accessibilityIdentifier("mini-player")

                    Button(now.playing ? "Pause" : "Play", systemImage: now.playing ? "pause.fill" : "play.fill") {
                        player.togglePlaying()
                    }
                    .contentTransition(.symbolEffect(.replace))
                    .frame(width: 40, height: 40)
                    .accessibilityIdentifier("mini-toggle")
                    Button("Next", systemImage: "forward.fill") { player.next() }
                        .frame(width: 40, height: 40)
                        .accessibilityIdentifier("mini-next")
                }
                .labelStyle(.iconOnly)
                .font(.body.weight(.semibold))
                .foregroundStyle(Theme.accent)
                .padding(.leading, 8)
                .padding(.trailing, 6)
                .padding(.vertical, 6)
                .background(.regularMaterial, in: .rect(cornerRadius: 16))
                .shadow(color: .black.opacity(0.1), radius: 8, y: 2)
                .padding(.horizontal, 10)
                .padding(.bottom, 6)
                .transition(reduceMotion ? .opacity : .move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(reduceMotion ? .easeInOut(duration: 0.2) : .snappy(duration: 0.3), value: player.nowPlaying == nil)
    }
}

/// What you chose with Play Next, in the order it plays. Swipe to take one
/// out, drag to reorder.
struct PlayNextSheet: View {
    @State private var player = YouTubePlayer.shared
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                if player.queue.isEmpty {
                    ContentUnavailableView("Nothing chosen to play next", systemImage: "text.line.first.and.arrowtriangle.forward",
                                           description: Text("Touch and hold a video in YouTube, then choose Play Next. YouTube's own Up Next plays after."))
                } else {
                    SwiftUI.Section {
                        ForEach(player.queue.videos) { video in
                            VStack(alignment: .leading, spacing: 2) {
                                Text(video.title).lineLimit(2)
                                if !video.detail.isEmpty { Text(video.detail).font(.footnote).foregroundStyle(.secondary).lineLimit(1) }
                            }
                            .padding(.vertical, 2)
                        }
                        .onDelete { offsets in for index in offsets.sorted(by: >) { player.unqueue(player.queue.videos[index].id) } }
                        .onMove { player.moveQueue(from: $0, to: $1) }
                    } footer: {
                        Text("Plays before YouTube's Up Next, here and in CarPlay. Kept on this iPhone only.")
                    }
                }
            }
            .navigationTitle("Play Next")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { if !player.queue.isEmpty { EditButton() } }
                ToolbarItem(placement: .topBarTrailing) { Button("Done") { dismiss() }.fontWeight(.semibold) }
            }
        }
        .presentationDetents([.medium, .large])
    }
}
