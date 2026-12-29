import SwiftUI

/// What's open under YouTube's header.
enum YouTubeOpen { case places, search }

/// YouTube's header, the only bar it has: where you are, with a tap for everywhere else
/// in YouTube, and search. Over a video it's the video's name, with what you do to it
/// beside it: make it small, or Picture in Picture. YouTube's own top bar and tabs are
/// taken out (youtube-look.js).
struct YouTubeBar: View {
    let player: YouTubePlayer
    @Binding var showing: YouTubeOpen?
    @Binding var text: String
    var editing: FocusState<Bool>.Binding
    var leave: () -> Void
    var showQueue: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var searching: Bool { showing == .search }

    var body: some View {
        HStack(spacing: 2) {
            if !searching, player.canGoBack {
                icon(player.watching ? "Make Video Small" : "Back", player.watching ? "chevron.down" : "chevron.backward") { player.goBack() }
                    .contentTransition(.symbolEffect(.replace))
                    .accessibilityIdentifier("youtube-back")
            }
            ZStack {
                // Always here, so it can take the keyboard the moment search opens.
                field
                    .barField()
                    .opacity(searching ? 1 : 0)
                    .allowsHitTesting(searching)
                    .accessibilityHidden(!searching)
                if !searching { name }
            }
            if searching {
                Button("Cancel", action: leave).padding(.horizontal, 8).frame(minHeight: 44)
            } else {
                if player.playingHere {
                    icon("Picture in Picture", "pip.enter") { player.pictureInPicture() }
                        .accessibilityHint("Plays it in a small window over other apps")
                        .transition(.opacity)
                }
                if !player.queue.isEmpty { queue }
                icon("Search YouTube", "magnifyingglass") {
                    withAnimation(Motion.settle(reduceMotion)) { showing = .search }
                    editing.wrappedValue = true
                }
                .accessibilityIdentifier("youtube-find")
                menu
            }
        }
        .padding(.leading, searching || !player.canGoBack ? 14 : 4)
        .padding(.trailing, 6)
        .frame(height: Self.height)
        .background { Theme.page.ignoresSafeArea(edges: .horizontal) }
        .overlay(alignment: .bottom) { BarProgress(value: player.front?.progress ?? 0, loading: player.front?.isLoading != false && !searching) }
        .animation(Motion.quick(reduceMotion), value: showing)
        .animation(Motion.quick(reduceMotion), value: player.playingHere)
        .animation(Motion.quick(reduceMotion), value: player.watching)
        .animation(Motion.quick(reduceMotion), value: player.canGoBack)
        .sensoryFeedback(.selection, trigger: showing)
    }

    static let height: CGFloat = 50

    private func icon(_ title: String, _ symbol: String, action: @escaping () -> Void) -> some View {
        Button(title, systemImage: symbol, action: action)
            .labelStyle(.iconOnly).font(.title3).foregroundStyle(Theme.ink)
            .frame(width: 44, height: 44)
            .contentShape(.rect)
    }

    /// "Home ⌄": a tap opens the places. A video's name is smaller, with its channel.
    private var name: some View {
        let place = player.place, watching = player.watching
        return Button {
            withAnimation(Motion.settle(reduceMotion)) { showing = showing == .places ? nil : .places }
        } label: {
            HStack(spacing: 5) {
                if watching {
                    VStack(alignment: .leading, spacing: 1) {
                        Text(place.title).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
                        Text(place.detail).font(.caption2).foregroundStyle(Theme.muted)
                    }
                } else {
                    Text(place.title).font(.title3.weight(.bold)).foregroundStyle(Theme.ink)
                    Image(systemName: "chevron.down").font(.footnote.weight(.bold)).foregroundStyle(Theme.muted)
                        .rotationEffect(.degrees(showing == .places ? 180 : 0))
                }
            }
            .lineLimit(1)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(place.title), \(place.detail)")
        .accessibilityHint("Your subscriptions, library and history")
        .accessibilityIdentifier("youtube-bar")
    }

    /// What you chose with Play Next (touch and hold a video): plays before YouTube's Up Next.
    private var queue: some View {
        Button(action: showQueue) {
            HStack(spacing: 3) {
                Image(systemName: "text.line.first.and.arrowtriangle.forward")
                Text(player.queue.videos.count, format: .number).contentTransition(.numericText())
            }
            .font(.footnote.weight(.semibold)).foregroundStyle(Theme.ink)
            .frame(width: 44, height: 44)
            .contentShape(.rect)
        }
        .accessibilityLabel("Play Next, \(player.queue.videos.count)")
        .accessibilityIdentifier("play-next")
    }

    private var field: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").foregroundStyle(Theme.muted)
            TextField("Search YouTube", text: $text)
                .accessibilityIdentifier("youtube-search")
                .focused(editing)
                .submitLabel(.search)
                .autocorrectionDisabled()
                .onSubmit { player.search(text); leave() }
            if !text.isEmpty {
                Button("Clear", systemImage: "xmark.circle.fill") { text = ""; editing.wrappedValue = true }
                    .labelStyle(.iconOnly).foregroundStyle(Theme.muted)
            }
        }
        .padding(.horizontal, 12)
    }

    private var menu: some View {
        Menu {
            if let url = player.shareLink {
                ShareLink(item: url) { Label("Share", systemImage: "square.and.arrow.up") }
                Button("Copy Link", systemImage: "link") { UIPasteboard.general.url = url }
            }
            Button("Reload", systemImage: "arrow.clockwise") { player.front?.view.reload() }
            Divider()
            Button("Play Next", systemImage: "text.line.first.and.arrowtriangle.forward", action: showQueue)
            Button("Settings", systemImage: "gearshape") { AppRouter.shared.showingSettings = true }
        } label: {
            Label("More", systemImage: "ellipsis.circle").labelStyle(.iconOnly).font(.title3).foregroundStyle(Theme.ink).frame(width: 40, height: 44)
        }
        .accessibilityIdentifier("youtube-more")
    }
}

/// The list under YouTube's header: everywhere in YouTube, with the video you left first;
/// or, searching, what you typed and what YouTube suggests.
struct YouTubePanel: View {
    let player: YouTubePlayer
    let searching: Bool
    let query: String
    var leave: () -> Void
    @State private var suggestions: [String] = []
    @State private var left: YouTubePlayer.LastPlayed?

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            if !searching {
                if let left {
                    row("Back to \(left.video.title)", "play.fill", here: false) { player.resume(left); leave() }
                        .accessibilityIdentifier("youtube-resume")
                    Theme.line.frame(height: 0.5).padding(.horizontal, 10).padding(.vertical, 4)
                }
                ForEach(YouTubeLinks.Place.allCases) { place in
                    row(place.title, place.symbol, here: YouTubeLinks.Place.of(player.front?.url) == place) { player.go(place); leave() }
                        .accessibilityIdentifier("youtube-\(place.rawValue)")
                }
            } else {
                row("Search YouTube for “\(query)”", "magnifyingglass", here: false) { player.search(query); leave() }
                ForEach(suggestions, id: \.self) { words in
                    row(words, "arrow.up.right", here: false) { player.search(words); leave() }
                        .accessibilityIdentifier("youtube-suggestion")
                }
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity)
        .background(Theme.side, in: .rect(bottomLeadingRadius: Theme.Radius.panel, bottomTrailingRadius: Theme.Radius.panel))
        .shadow(color: .black.opacity(0.14), radius: 16, y: 4)
        .onAppear { left = player.leftVideo }
        .task(id: query) {
            guard !query.isEmpty else { suggestions = []; return }
            // A moment, so a fast typist asks once.
            try? await Task.sleep(for: .milliseconds(140))
            guard !Task.isCancelled else { return }
            let found = await YouTubeSuggestions.fetch(query)
            if !Task.isCancelled { suggestions = found }
        }
        .simultaneousGesture(DragGesture(minimumDistance: 20).onEnded { if $0.translation.height < -50 { leave() } })
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("youtube-panel")
        .accessibilityAction(.escape, leave)
    }

    private func row(_ title: String, _ symbol: String, here: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(systemName: symbol).foregroundStyle(Theme.secondary).frame(width: 28)
                Text(title).font(.subheadline.weight(here ? .semibold : .regular)).foregroundStyle(Theme.ink).lineLimit(1)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 10)
            .frame(minHeight: 44)
            .background(here ? Theme.selected : .clear, in: .rect(cornerRadius: Theme.Radius.control))
            .contentShape(.rect)
        }
        .buttonStyle(PressedRow())
        .accessibilityAddTraits(here ? .isSelected : [])
    }
}

/// A row that answers the finger at once.
private struct PressedRow: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(configuration.isPressed ? Theme.pressed : .clear, in: .rect(cornerRadius: Theme.Radius.control))
    }
}
