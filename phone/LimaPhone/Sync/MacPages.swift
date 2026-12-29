import Foundation

/// Pages on your Macs, from the `tabs` states they already put on the relay
/// for each other (LimaTabHandoff: `{ name, tabs, at, active }`, each tab
/// `{ key, url, title, selected, used, since, took, viewing }`). Pure, for the
/// tests: what Continue from your Mac shows, and the Macs' pages that Search
/// and Pages list. Nothing here is sent anywhere.
enum MacPages {
    /// How long after a Mac last had a page in front Search offers it (tab-elsewhere `IN_USE_MS`).
    static let freshFor: Double = 10 * 60_000

    /// "Continue from your Mac": the page one of your Macs had in front.
    struct Card: Equatable, Identifiable {
        var device: String
        var name: String
        var key: String
        var url: String
        var title: String
        /// When the page came to front on that Mac.
        var since: Double
        /// When that Mac last said anything (its state's `at`).
        var at: Double
        /// That Mac is connected and Lima is the app in front there: it's in use now.
        var now: Bool

        /// Opening (or closing) the card hides this one; the same page coming to
        /// front again on that Mac later is a new card.
        var id: String { "\(device)|\(key)|\(Int(since))" }
        var site: String { MacPages.site(url) }
        /// When it shows again by itself: once it's no longer fresh.
        var expires: Double { now ? .infinity : at + MacPages.freshFor }
    }

    /// One page open on a Mac.
    struct Page: Equatable, Identifiable {
        var device: String
        var name: String
        var key: String
        var url: String
        var title: String
        var used: Double
        /// The tab in front there.
        var front = false
        var id: String { "\(device)|\(key)" }
        var site: String { MacPages.site(url) }
    }

    /// A Mac and everything open on it.
    struct Mac: Equatable {
        var device: String
        var name: String
        /// When it last said so, and whether it's connected now.
        var at: Double
        var connected: Bool
        /// The page in front first, then the latest.
        var pages: [Page]
    }

    /// Each Mac that shares its tabs, by name.
    static func macs(_ states: [JSON]) -> [Mac] {
        let pages = pages(states)
        return states.compactMap { state in
            guard state["phone"].bool != true, let device = state["device"].string else { return nil }
            let mine = pages.filter { $0.device == device }
            return Mac(device: device, name: state["name"].string.flatMap { $0.isEmpty ? nil : $0 } ?? "Your Mac", at: state["at"].number ?? 0,
                       connected: state["connected"].bool == true, pages: mine.filter(\.front) + mine.filter { !$0.front })
        }
        .sorted { ($0.name, $0.device) < ($1.name, $1.device) }
    }

    /// The one card to show, or nil. Each Mac's page in front, if that Mac said
    /// so in the last ten minutes (or is in use right now), unless it's already
    /// the page in front here or you opened or closed that card; of several,
    /// the Mac used last. Phones' states and anything but web pages are left out.
    static func continueCard(_ macs: [JSON], phoneFront: String? = nil, dismissed: Set<String> = [], now: Double) -> Card? {
        var best: Card?
        for mac in macs where mac["phone"].bool != true {
            guard let device = mac["device"].string, !device.isEmpty,
                  let tab = mac["tabs"].items.first(where: { $0["selected"].bool == true }),
                  let url = tab["url"].string, let key = PhoneTabs.pageKey(URL(string: url)) else { continue }
            let at = min(mac["at"].number ?? 0, now)
            let inUse = mac["connected"].bool == true && mac["active"].bool == true
            guard inUse || now - at < freshFor else { continue }
            if key == phoneFront { continue }
            let title = tab["title"].textValue.trimmingCharacters(in: .whitespacesAndNewlines)
            let card = Card(device: device, name: mac["name"].string.flatMap { $0.isEmpty ? nil : $0 } ?? "your Mac", key: key, url: url,
                            title: title.isEmpty ? site(url) : title, since: tab["since"].number ?? tab["used"].number ?? 0, at: at, now: inUse)
            guard !dismissed.contains(card.id) else { continue }
            if let known = best, (known.at, known.since) >= (card.at, card.since) { continue }
            best = card
        }
        return best
    }

    /// The Macs' open web pages, most recently used first on each Mac, at most
    /// `limit` a Mac; pages in `excluding` (the phone's own) are left out.
    static func pages(_ macs: [JSON], excluding: Set<String> = [], limit: Int = 400) -> [Page] {
        var out: [Page] = []
        for mac in macs where mac["phone"].bool != true {
            guard let device = mac["device"].string else { continue }
            let name = mac["name"].string.flatMap { $0.isEmpty ? nil : $0 } ?? "your Mac"
            var seen = Set<String>(), count = 0
            let tabs = mac["tabs"].items.sorted { ($0["used"].number ?? 0) > ($1["used"].number ?? 0) }
            for tab in tabs where count < limit {
                guard let url = tab["url"].string, let key = PhoneTabs.pageKey(URL(string: url)),
                      !excluding.contains(key), seen.insert(key).inserted else { continue }
                let title = tab["title"].textValue
                out.append(Page(device: device, name: name, key: key, url: url, title: title.isEmpty ? site(url) : title, used: tab["used"].number ?? 0,
                                front: tab["selected"].bool == true))
                count += 1
            }
        }
        return out
    }

    /// "seriouseats.com" for https://www.seriouseats.com/….
    static func site(_ url: String) -> String {
        guard let host = URL(string: url)?.host()?.lowercased() else { return url }
        return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
    }

    /// A scroll position as SessionStore keeps it ("x,y"), for the page script.
    static func scroll(_ text: String?) -> JSON? {
        let parts = (text ?? "").split(separator: ",").compactMap { Int($0) }
        guard parts.count == 2, parts.allSatisfy({ $0 >= 0 }), parts != [0, 0] else { return nil }
        return ["scroll": ["x": .number(Double(parts[0])), "y": .number(Double(parts[1]))]]
    }
}
