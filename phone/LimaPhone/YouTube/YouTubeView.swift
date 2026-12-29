import SwiftUI

/// youtube.com itself, with Shorts, ads and YouTube's own bars taken out, in Lima's
/// colours (youtube-look.js). YouTube's own feed and player; Lima's header over them
/// goes everywhere in YouTube and searches it (YouTubeBar), while a video plays on in a
/// small window (VideoWindow); a quiet note says when Lima skipped something.
struct YouTubeView: View {
    @State private var player = YouTubePlayer.shared
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var showingQueue = false
    @State private var showing: YouTubeOpen?
    @State private var text = ""
    @FocusState private var editing: Bool

    var body: some View {
        VStack(spacing: 0) {
            YouTubeBar(player: player, showing: $showing, text: $text, editing: $editing, leave: leave) { showingQueue = true }
            GeometryReader { space in
                ZStack(alignment: .topLeading) {
                    Theme.page
                    if let browser = player.browser {
                        WebViewHost(view: browser.view).accessibilityHidden(!player.browsing)
                    }
                    if let page = player.page, !player.browsing || player.page?.isWatching == true && player.videoPlace == .small {
                        VideoWindow(player: player, page: page, small: player.browsing, space: space.size)
                            .transition(.opacity)
                    }
                }
            }
            .frame(maxHeight: .infinity)
            .accessibilityHidden(showing != nil)
            .overlay(alignment: .top) {
                if let note = player.note {
                    LimaNote(text: note)
                        .padding(.top, 8)
                        .transition(Motion.slide(.top, reduceMotion))
                }
            }
            .overlay {
                if showing != nil {
                    Color.black.opacity(0.22)
                        .contentShape(.rect)
                        .onTapGesture(perform: leave)
                        .accessibilityHidden(true)
                        .transition(.opacity)
                }
            }
            .overlay(alignment: .top) {
                // Searching, it's there once there's something to list.
                if let showing, showing == .places || !query.isEmpty {
                    YouTubePanel(player: player, searching: showing == .search, query: query, leave: leave)
                        .transition(Motion.slide(.top, reduceMotion))
                }
            }
            .clipped()
        }
        .barScreen()
        .sheet(isPresented: $showingQueue) { PlayNextSheet() }
        .animation(Motion.quick(reduceMotion), value: player.queue.isEmpty)
        .animation(Motion.quick(reduceMotion), value: player.note)
        .onChange(of: AppRouter.shared.tapsAgain) {
            guard AppRouter.shared.page == .youtube else { return }
            if showing != nil { leave() } else { player.toTop() }
        }
        .task { await player.start() }
        .onAppear { player.shown() }
        // Leaving the tab takes the page out of its window; it's kept in one so it plays on.
        .onDisappear {
            leave()
            DispatchQueue.main.async { player.park() }
        }
    }

    private var query: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

    private func leave() {
        editing = false
        text = ""
        withAnimation(Motion.settle(reduceMotion)) { showing = nil }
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
