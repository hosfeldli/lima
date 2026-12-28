#if DEBUG
import AVFoundation
import Network
import UIKit
import WebKit

/// Debug builds only: drives the car's side of YouTube from outside, for
/// phone/scripts/car_matrix.py. The script puts a command in Caches/car-command.json
/// and posts a Darwin notification; the answer, with the player's state, is
/// Caches/car-answer.json. On with -LimaCarDriver YES.
@MainActor
enum CarDriver {
    private static let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]

    static func start() {
        guard UserDefaults.standard.bool(forKey: "LimaCarDriver") else { return }
        CFNotificationCenterAddObserver(CFNotificationCenterGetDarwinNotifyCenter(), nil, { _, _, _, _, _ in
            Task { @MainActor in await CarDriver.run() }
        }, "dev.lima.phone.car" as CFString, nil, .deliverImmediately)
    }

    private static func run() async {
        guard let data = try? Data(contentsOf: caches.appendingPathComponent("car-command.json")),
              let command = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let name = command["do"] as? String else { return }
        let text = command["value"] as? String ?? ""
        let player = YouTubePlayer.shared
        var result: Any?
        switch name {
        case "connect":
            player.carConnected()
            Task { await player.playForCar() }
        case "feeds": YouTubeFeeds.shared.refresh()
        case "choose":
            player.unqueue(text)
            player.play(.init(id: text, title: "Chosen"))
        case "queue": player.playLast(.init(id: text, title: "Queued"))
        case "say":
            // As Siri's actions do: "next", "pause", "resume", "previous", "list", else a number or a title.
            let voice = VideoVoice.shared
            let moves: [String: VideoVoice.Move] = ["next": .next, "previous": .previous, "pause": .pause, "resume": .resume, "list": .list]
            do {
                if let move = moves[text] { result = try await voice.move(move) }
                else {
                    switch try await voice.find(text) {
                    case .one(let video): result = voice.play(video)
                    case .several(let videos): result = VideoVoice.read(videos)
                    }
                }
            } catch { result = "\((error as? SiriFailure)?.text ?? "\(error)")" }
        case "swift-next": player.next()
        case "rate": player.nextRate()
        case "repeat": player.toggleRepeat()
        case "close-video": player.closeVideo()
        case "home": player.goHome()
        case "tab": AppRouter.shared.page = LimaPage(rawValue: text) ?? .search
        case "route-gone-interrupt":
            NotificationCenter.default.post(name: AVAudioSession.interruptionNotification, object: nil,
                                            userInfo: [AVAudioSessionInterruptionTypeKey: AVAudioSession.InterruptionType.began.rawValue,
                                                       AVAudioSessionInterruptionReasonKey: AVAudioSession.InterruptionReason.routeDisconnected.rawValue])
        case "route-gone":
            NotificationCenter.default.post(name: AVAudioSession.routeChangeNotification, object: nil,
                                            userInfo: [AVAudioSessionRouteChangeReasonKey: AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue])
        case "interrupt":
            // As iOS does: the session is taken, and what plays stops.
            NotificationCenter.default.post(name: AVAudioSession.interruptionNotification, object: nil,
                                            userInfo: [AVAudioSessionInterruptionTypeKey: AVAudioSession.InterruptionType.began.rawValue])
            _ = try? await player.webView?.evaluateJavaScript("document.querySelectorAll('video').forEach(v => v.pause()); 1")
        case "interrupt-over", "interrupt-over-no-resume":
            var info: [String: Any] = [AVAudioSessionInterruptionTypeKey: AVAudioSession.InterruptionType.ended.rawValue]
            if name == "interrupt-over" { info[AVAudioSessionInterruptionOptionKey] = AVAudioSession.InterruptionOptions.shouldResume.rawValue }
            NotificationCenter.default.post(name: AVAudioSession.interruptionNotification, object: nil, userInfo: info)
        case "kill-page":
            let kill = NSSelectorFromString("_killWebContentProcess")
            if player.webView?.responds(to: kill) == true { player.webView?.perform(kill) }
        case "offline":
            // Every new connection goes to a port nobody answers.
            let dead = ProxyConfiguration(httpCONNECTProxy: .hostPort(host: "127.0.0.1", port: 9))
            YouTubePlayer.dataStore.proxyConfigurations = text == "on" ? [dead] : []
        case "search": player.search(text)
        // From another app, as when Lima is the default browser.
        case "link": if let url = URL(string: text) { AppRouter.shared.openWeb(url) }
        case "small": player.shrink()
        case "web-js": result = try? await Browser.shared.selected.webView?.evaluateJavaScript(text)
        // The page you see: beside the video once there is one.
        case "front-js": result = try? await player.front?.view.evaluateJavaScript(text)
        case "js":
            result = try? await player.webView?.evaluateJavaScript(text)
        default: break
        }
        await answer(command["n"] as? Int ?? 0, result)
    }

    private static func answer(_ number: Int, _ result: Any?) async {
        let player = YouTubePlayer.shared
        let page = """
        (() => { const all = [...document.querySelectorAll('video')], s = window.__limaYT?.state?.() || {};
          const p = document.getElementById('movie_player');
          return JSON.stringify({ id: s.id, title: s.title, position: s.position, duration: s.duration, playing: s.playing, wanted: s.wanted, ad: s.ad,
            muted: (all.find(v => !v.paused) || all[0])?.muted ?? null, sounding: all.filter(v => !v.paused && !v.muted).length,
            rate: (all.find(v => !v.paused) || all[0])?.playbackRate ?? null, url: location.href,
            status: p?.getPlayerResponse?.()?.playabilityStatus?.status ?? null, state: p?.getPlayerState?.() ?? null,
            next: window.__limaYT?.upNext?.().items.slice(0, 3).map(i => i.id) ?? [] }); })()
        """
        let raw = try? await player.webView?.evaluateJavaScript(page) as? String
        let state = raw.flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) }
        let views = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
        func count(_ view: UIView) -> Int { (view is WKWebView ? 1 : 0) + view.subviews.reduce(0) { $0 + count($1) } }
        var out: [String: Any] = [
            "n": number, "page": state ?? NSNull(), "webViews": views.reduce(0) { $0 + count($1) },
            "active": UIApplication.shared.applicationState.rawValue, "inWindow": player.webView?.window != nil,
            "queue": player.queue.videos.map(\.id), "upNext": player.upNext.prefix(3).map(\.id),
            "feed": YouTubeFeeds.shared.videos[.home]?.count ?? 0, "feedLoading": YouTubeFeeds.shared.loading,
            "list": await VideoVoice.shared.list().map(\.id), "found": VideoVoice.shared.found?.videos.map(\.id) ?? [],
            "rate": player.rate, "repeating": player.repeating,
            "tab": AppRouter.shared.page.rawValue, "watching": player.watching, "front": player.front?.url?.absoluteString ?? "",
        ]
        if let result { out["result"] = "\(result)" }
        if let now = player.nowPlaying { out["now"] = ["id": now.id, "title": now.title, "playing": now.playing, "position": now.position] }
        if let last = YouTubePlayer.LastPlayed.read() { out["last"] = ["id": last.video.id, "position": last.position] }
        if let data = try? JSONSerialization.data(withJSONObject: out) {
            try? data.write(to: caches.appendingPathComponent("car-answer.json"), options: .atomic)
        }
    }
}
#endif
