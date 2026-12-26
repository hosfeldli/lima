import SwiftUI

/// The one bar in YouTube, as Search and browse's (FindBar): what's on, and a tap for
/// everywhere in YouTube and its search. YouTube's own top bar and tabs are taken out
/// (youtube-look.js).
struct YouTubeBar: View {
    let player: YouTubePlayer
    @Binding var finding: Bool
    @Binding var text: String
    var editing: FocusState<Bool>.Binding
    var leave: () -> Void
    var showQueue: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        HStack(spacing: 6) {
            if !finding {
                Button(player.watching ? "Make Video Small" : "Back", systemImage: player.watching ? "chevron.down" : "chevron.backward") { player.goBack() }
                    .contentTransition(.symbolEffect(.replace))
                    .accessibilityIdentifier("youtube-back")
                    .labelStyle(.iconOnly).font(.title3).frame(width: 40, height: 44)
                    .disabled(!player.canGoBack)
            }
            ZStack {
                field
                    .opacity(finding ? 1 : 0)
                    .allowsHitTesting(finding)
                    .accessibilityHidden(!finding)
                if !finding { name }
            }
            .barField()
            .overlay(alignment: .bottom) { BarProgress(value: player.front?.progress ?? 0, loading: player.front?.isLoading != false && !finding) }
            // Up for the list, as in Search; along the bar to go back.
            .highPriorityGesture(DragGesture(minimumDistance: 14).onEnded { drag in
                let up = -drag.translation.height, along = drag.translation.width
                if up > 20, up > abs(along) {
                    withAnimation(Motion.settle(reduceMotion)) { finding = true }
                } else if along > 50, along > abs(up) * 1.4, player.canGoBack {
                    player.goBack()
                }
            }, including: finding ? .subviews : .all)
            .sensoryFeedback(.selection, trigger: finding)
            if finding {
                Button("Cancel", action: leave).padding(.horizontal, 6).frame(minHeight: 44)
            } else {
                if player.playingHere {
                    Button("Picture in Picture", systemImage: "pip.enter") { player.pictureInPicture() }
                        .labelStyle(.iconOnly).font(.title3).frame(width: 40, height: 44)
                        .transition(.opacity)
                }
                menu
            }
        }
        .padding(.leading, finding ? 12 : 6)
        .padding(.trailing, 6)
        .limaBar()
        .animation(Motion.quick(reduceMotion), value: finding)
        .animation(Motion.quick(reduceMotion), value: player.playingHere)
        .animation(Motion.quick(reduceMotion), value: player.watching)
    }

    private var name: some View {
        let place = player.place
        return HStack(spacing: 0) {
            Button {
                withAnimation(Motion.settle(reduceMotion)) { finding = true }
                editing.wrappedValue = true
            } label: {
                VStack(spacing: 1) {
                    Text(place.title).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
                    Text(place.detail).font(.caption2).foregroundStyle(Theme.muted)
                }
                .lineLimit(1)
                .frame(maxWidth: .infinity, minHeight: 44)
                .padding(.leading, player.queue.isEmpty ? 12 : 48)
                .padding(.trailing, player.queue.isEmpty ? 12 : 0)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityHint("Search YouTube, or go to your subscriptions and library")
            .accessibilityIdentifier("youtube-bar")
            // What you chose with Play Next (touch and hold a video): plays before YouTube's Up Next.
            if !player.queue.isEmpty {
                Button(action: showQueue) {
                    HStack(spacing: 3) {
                        Image(systemName: "text.line.first.and.arrowtriangle.forward")
                        Text(player.queue.videos.count, format: .number).contentTransition(.numericText())
                    }
                    .font(.footnote.weight(.semibold))
                    .frame(width: 48, height: 44)
                    .contentShape(.rect)
                }
                .accessibilityLabel("Play Next, \(player.queue.videos.count)")
                .accessibilityIdentifier("play-next")
            }
        }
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
            Label("More", systemImage: "ellipsis.circle").labelStyle(.iconOnly).font(.title3).frame(width: 40, height: 44)
        }
        .accessibilityIdentifier("youtube-more")
    }
}

/// Everywhere in YouTube, in one list above the bar, with the video you left first; with
/// words typed, their search and what YouTube suggests.
struct YouTubePanel: View {
    let player: YouTubePlayer
    let query: String
    var leave: () -> Void
    @State private var suggestions: [String] = []
    @State private var left: YouTubePlayer.LastPlayed?

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            if query.isEmpty {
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
        .panelShape()
        .onAppear { left = player.leftVideo }
        .task(id: query) {
            guard !query.isEmpty else { suggestions = []; return }
            // A moment, so a fast typist asks once.
            try? await Task.sleep(for: .milliseconds(140))
            guard !Task.isCancelled else { return }
            let found = await YouTubeSuggestions.fetch(query)
            if !Task.isCancelled { suggestions = found }
        }
        .simultaneousGesture(DragGesture(minimumDistance: 20).onEnded { if $0.translation.height > 50 { leave() } })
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
