import SwiftUI

/// youtube.com itself, with Shorts, ads and YouTube's own bars taken out, in Lima's
/// colours (youtube-look.js). YouTube's own feed and player; Lima's bar under them
/// goes everywhere in YouTube and searches it (YouTubeBar), while a video plays on in a
/// small window (VideoWindow); a quiet note says when Lima skipped something.
struct YouTubeView: View {
    @State private var player = YouTubePlayer.shared
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var showingQueue = false
    @State private var finding = false
    @State private var text = ""
    @FocusState private var editing: Bool

    var body: some View {
        VStack(spacing: 0) {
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
            .accessibilityHidden(finding)
            .overlay(alignment: .top) {
                if let note = player.note {
                    LimaNote(text: note)
                        .padding(.top, 8)
                        .transition(Motion.slide(.top, reduceMotion))
                }
            }
            .overlay {
                if finding {
                    Color.black.opacity(0.22)
                        .contentShape(.rect)
                        .onTapGesture(perform: leave)
                        .accessibilityHidden(true)
                        .transition(.opacity)
                }
            }
            .overlay(alignment: .bottom) {
                if finding {
                    YouTubePanel(player: player, query: text.trimmingCharacters(in: .whitespacesAndNewlines), leave: leave)
                        .transition(Motion.slide(.bottom, reduceMotion))
                }
            }
            .clipped()
            YouTubeBar(player: player, finding: $finding, text: $text, editing: $editing, leave: leave) { showingQueue = true }
        }
        .barScreen()
        .sheet(isPresented: $showingQueue) { PlayNextSheet() }
        .animation(Motion.quick(reduceMotion), value: player.queue.isEmpty)
        .animation(Motion.quick(reduceMotion), value: player.note)
        .onChange(of: AppRouter.shared.tapsAgain) {
            guard AppRouter.shared.page == .youtube else { return }
            if finding { leave() } else { player.toTop() }
        }
        .task { await player.start() }
        .onAppear { player.shown() }
        // Leaving the tab takes the page out of its window; it's kept in one so it plays on.
        .onDisappear {
            leave()
            DispatchQueue.main.async { player.park() }
        }
    }

    private func leave() {
        editing = false
        text = ""
        withAnimation(Motion.settle(reduceMotion)) { finding = false }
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
