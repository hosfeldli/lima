import Foundation

/// Whether a video Lima was asked for is really playing, and what to do when it isn't:
/// the rules only, fed by YouTubePlayer.watchOver every second or so until it plays.
struct PlayWatch {
    /// What the page says, or nil when it doesn't answer (loading, no signal, ended by iOS).
    struct Page: Equatable {
        var id: String?
        var position = 0.0
        var playing = false
        var ad = false
        var muted = false
        /// YouTube says it can't play here: gone, private, not in browsers.
        var problem = false
        var buffered = 0.0
        /// You tapped a video in the page a moment ago.
        var chosen = false
    }

    enum Step: Equatable {
        /// It plays, with its sound.
        case done
        case wait
        /// Ask the page's player to play, with its sound.
        case nudge
        /// Load it again from its link: the page didn't get there.
        case load
        /// It can't play: on to another.
        case skip
    }

    /// The video asked for; nil for "whatever comes after `before`" (YouTube's own next).
    let target: String?
    /// The one that was on when it was asked for.
    let before: String?
    private var last: Page?
    private var lastLoading = 0.0
    private var quiet = 0.0
    private var broken = 0.0
    private var wrong = 0.0
    private var unmutes = 0
    private(set) var loads = 0

    init(target: String?, before: String?) {
        self.target = target
        self.before = before
    }

    /// How long nothing may happen before a new load: longer each time, for a slow connection.
    var patience: Double { min(40, 10 + 8 * Double(loads)) }

    /// `loading` is the page's own load, 0 to 1; `failed` when that load gave up.
    mutating func see(_ page: Page?, loading: Double, failed: Bool, seconds: Double) -> Step {
        defer { last = page; lastLoading = loading }
        if failed {
            quiet += seconds
            guard quiet >= 3 else { return .wait }
            return load()
        }
        guard let page else { return idle(seconds, moving: loading > lastLoading) }
        if page.ad { quiet = 0; return .wait }
        let there = target.map { page.id == $0 } ?? (page.id != nil && page.id != before)
        // You went on to a third video meanwhile: that one counts. One YouTube put on by
        // itself doesn't: back to the one asked for, soon.
        let third = !there && page.id != nil && page.id != before
        let elsewhere = third && page.chosen
        let moves = page.playing && last?.id == page.id && page.position > (last?.position ?? .infinity) + 0.2
        if there, page.problem {
            broken += seconds
            return broken >= 3 ? .skip : .wait
        }
        broken = 0
        if there || elsewhere, moves {
            guard page.muted, unmutes < 4 else { return .done }
            unmutes += 1
            return .nudge
        }
        if third, moves {
            wrong += seconds
            if wrong >= 3 { wrong = 0; return load() }
            return .wait
        }
        // Data still coming in, and not enough yet to play: a slow connection.
        let filling = page.buffered > (last?.buffered ?? 0) && page.buffered < page.position + 5
        let step = idle(seconds, moving: filling || loading > lastLoading)
        return step == .wait && there && (!page.playing || page.muted) ? .nudge : step
    }

    private mutating func idle(_ seconds: Double, moving: Bool) -> Step {
        quiet = moving ? 0 : quiet + seconds
        return quiet >= patience ? load() : .wait
    }

    private mutating func load() -> Step {
        quiet = 0
        loads += 1
        return .load
    }
}
