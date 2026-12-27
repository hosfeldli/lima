import SwiftUI

/// The page that plays: the whole screen, or only its video, still playing, in a small
/// window over the rest of YouTube. The page itself never changes size, so nothing
/// loads or lays out again; the small window is that page scaled down and cut to the
/// video, which YouTube keeps at the page's top. A swipe down on the video takes it from
/// one to the other under your finger (`YouTubePlayer.pull`).
struct VideoWindow: View {
    let player: YouTubePlayer
    let page: YouTubePage
    let small: Bool
    let space: CGSize
    @State private var drag = CGSize.zero
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    static let width: CGFloat = 196
    private static let margin: CGFloat = 10

    var body: some View {
        // 0 fills the screen, 1 is the small window.
        let along = small ? 1 : player.pull
        let scale = space.width > 0 ? between(1, Self.width / space.width, along) : 1
        let size = CGSize(width: between(space.width, Self.width, along), height: between(space.height, Self.width * 9 / 16, along))
        WebViewHost(view: page.view)
            .gesture(SwipeDown(page: page.view, isEnabled: player.watching) { player.swipedDown($0) })
            .frame(width: space.width, height: space.height)
            .scaleEffect(scale, anchor: .topLeading)
            .frame(width: size.width, height: size.height, alignment: .topLeading)
            .allowsHitTesting(!small)
            .accessibilityHidden(small)
            .background(small ? .black : Theme.page)
            .clipShape(.rect(cornerRadius: Theme.Radius.card * min(1, along * 4)))
            .overlay { if small { controls.transition(.opacity) } }
            .shadow(color: .black.opacity(0.28 * min(1, along * 4)), radius: 12, y: 4)
            .offset(x: (space.width - size.width - Self.margin) * along + drag.width,
                    y: (space.height - size.height - Self.margin) * along + drag.height)
            .opacity(1 - min(0.6, abs(drag.width) / 300))
    }

    private func between(_ full: CGFloat, _ small: CGFloat, _ along: CGFloat) -> CGFloat { full + (small - full) * along }

    private var controls: some View {
        let playing = player.nowPlaying?.playing == true
        return ZStack {
            Color.clear.contentShape(.rect)
                .onTapGesture { player.expand() }
                .accessibilityElement()
                .accessibilityLabel(player.nowPlaying?.title ?? "Video")
                .accessibilityHint("Makes it full again")
                .accessibilityAddTraits(.isButton)
                .accessibilityAction { player.expand() }
                .accessibilityIdentifier("small-video")
            button("Close Video", "xmark") { player.closeVideo() }
                .accessibilityIdentifier("small-video-close")
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing)
            button(playing ? "Pause" : "Play", playing ? "pause.fill" : "play.fill") { player.togglePlaying() }
                .contentTransition(.symbolEffect(.replace))
                .accessibilityIdentifier("small-video-toggle")
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomTrailing)
        }
        .overlay { RoundedRectangle(cornerRadius: Theme.Radius.card).strokeBorder(.white.opacity(0.14), lineWidth: 0.5).allowsHitTesting(false) }
        // Aside to close it, up to make it full again.
        .simultaneousGesture(DragGesture(minimumDistance: 10, coordinateSpace: .global)
            .onChanged { drag = CGSize(width: $0.translation.width, height: min(20, $0.translation.height)) }
            .onEnded { end in
                let aside = end.predictedEndTranslation.width, up = -end.predictedEndTranslation.height
                if abs(aside) > 170, abs(aside) > up { player.closeVideo() } else if up > 120 { player.expand() }
                withAnimation(Motion.follow(reduceMotion)) { drag = .zero }
            })
    }

    private func button(_ title: String, _ symbol: String, action: @escaping () -> Void) -> some View {
        Button(title, systemImage: symbol, action: action)
            .labelStyle(.iconOnly)
            .font(.footnote.weight(.bold))
            .foregroundStyle(.white)
            .frame(width: 28, height: 28)
            .background(.black.opacity(0.5), in: .circle)
            .frame(width: 44, height: 44)
            .contentShape(.rect)
            .buttonStyle(.plain)
    }
}
