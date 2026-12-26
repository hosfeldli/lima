import SwiftUI

/// youtube.com itself, with Shorts and ads taken out. YouTube's own feed and
/// player; Lima adds only a quiet note when it skips something, and Picture in
/// Picture while a video plays.
struct YouTubeView: View {
    @State private var player = YouTubePlayer.shared
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var showingQueue = false

    var body: some View {
        ZStack {
            if let view = player.webView {
                WebViewHost(view: view)
            } else {
                Color(uiColor: .systemBackground)
            }
        }
        .overlay(alignment: .top) {
            if let note = player.note {
                LimaNote(text: note)
                    .padding(.top, 8)
                    .transition(reduceMotion ? .opacity : .move(edge: .top).combined(with: .opacity))
            }
        }
        .overlay(alignment: .bottomTrailing) {
            if player.nowPlaying?.playing == true {
                Button("Picture in Picture", systemImage: "pip.enter") { player.pictureInPicture() }
                    .labelStyle(.iconOnly)
                    .font(.body.weight(.semibold))
                    .foregroundStyle(Theme.accent)
                    .frame(width: 44, height: 44)
                    .background(.regularMaterial, in: .circle)
                    .shadow(color: .black.opacity(0.12), radius: 6, y: 2)
                    .padding(16)
                    .transition(.opacity)
            }
        }
        .overlay(alignment: .bottomLeading) {
            // What you chose with Play Next (touch and hold a video): plays before YouTube's Up Next.
            if !player.queue.isEmpty {
                Button { showingQueue = true } label: {
                    Label("Play Next · \(player.queue.videos.count)", systemImage: "text.line.first.and.arrowtriangle.forward")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.accent)
                        .padding(.horizontal, 14)
                        .frame(height: 44)
                        .background(.regularMaterial, in: .capsule)
                        .shadow(color: .black.opacity(0.12), radius: 6, y: 2)
                }
                .accessibilityIdentifier("play-next")
                .padding(16)
                .transition(.opacity)
            }
        }
        .sheet(isPresented: $showingQueue) { PlayNextSheet() }
        .animation(.easeInOut(duration: 0.2), value: player.queue.isEmpty)
        .animation(reduceMotion ? .easeInOut(duration: 0.2) : .snappy, value: player.note)
        .animation(.easeInOut(duration: 0.2), value: player.nowPlaying?.playing)
        .task { await player.start() }
        // Leaving the tab takes the page out of its window; it's kept in one so it plays on.
        .onDisappear { DispatchQueue.main.async { player.park() } }
    }
}

/// "Skipped sponsor": lime, because Lima did it.
struct LimaNote: View {
    let text: String

    var body: some View {
        Label(text, systemImage: "forward.fill")
            .font(.footnote.weight(.semibold))
            .foregroundStyle(Theme.signal)
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .background(Theme.signalFill, in: .capsule)
            .shadow(color: .black.opacity(0.1), radius: 4, y: 1)
            .accessibilityAddTraits(.isStaticText)
    }
}
