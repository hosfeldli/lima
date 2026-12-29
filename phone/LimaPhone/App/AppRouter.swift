import Foundation
import Observation
import UIKit

/// Lima's settings on the phone: which page Lima opens on (Search, as it always
/// has, another page or the page you were on), the search engine, blocking, links
/// from other apps and YouTube's. Kept in `settings.json` under Application
/// Support/Lima, on this phone only (the phone syncs no settings).
struct AppSettings: Codable, Equatable, Sendable {
    /// Where a link from another app opens (Lima as your default browser).
    enum LinkOpening: String, Codable, CaseIterable, Identifiable, Sendable {
        case newPage, privatePage
        var id: String { rawValue }
        var title: String {
            switch self {
            case .newPage: "New Page"
            case .privatePage: "Private Page"
            }
        }
    }

    enum StartPage: String, Codable, CaseIterable, Identifiable, Sendable {
        case search, youtube, notebook, cookbook, lastUsed
        var id: String { rawValue }

        var title: String {
            switch self {
            case .lastUsed: "Where I Left Off"
            default: LimaPage(rawValue: rawValue)?.title ?? rawValue
            }
        }
    }

    /// Light, dark, or as the iPhone is.
    enum Appearance: String, Codable, CaseIterable, Identifiable, Sendable {
        case system, light, dark
        var id: String { rawValue }
        var title: String {
            switch self {
            case .system: "Automatic"
            case .light: "Light"
            case .dark: "Dark"
            }
        }
    }

    /// How long a page goes unopened before Clean Up puts it away.
    enum CleanUpAge: Int, Codable, CaseIterable, Identifiable, Sendable {
        case day = 1, twoDays = 2, week = 7, month = 30
        var id: Int { rawValue }
        var title: String {
            switch self {
            case .day: "1 Day"
            case .twoDays: "2 Days"
            case .week: "1 Week"
            case .month: "30 Days"
            }
        }
        var milliseconds: Double { Double(rawValue) * 86_400_000 }
    }

    var startPage: StartPage = .search
    var appearance: Appearance = .system
    var cleanUpAfter: CleanUpAge = .twoDays
    /// The page on screen last, for "Where I Left Off".
    var lastPage: LimaPage?
    /// Where web searches go: Google unless you choose another.
    var searchEngine: SearchEngine = .google
    /// Lima's ad and tracker lists on Search and browse's pages. YouTube in Lima
    /// stays without ads either way.
    var blockAds = true
    /// Links from other apps: in a new page, or a private one.
    var linksOpenIn: LinkOpening = .newPage
    /// YouTube's links, from other apps and from web pages, open in Lima's YouTube.
    /// Off until you turn it on: Apple has a default browser open every link at
    /// its own address unless you choose otherwise.
    var youTubeLinksInYouTube = false
    /// YouTube skips sponsor segments (SponsorBlock).
    var skipSponsors = true
    /// YouTube plays on, from where it was, when the iPhone connects to CarPlay.
    var playInCar = true

    /// YouTube's videos show their numbers, for playing one by number with Siri.
    var numberVideos = true

    init(startPage: StartPage = .search, lastPage: LimaPage? = nil) {
        self.startPage = startPage
        self.lastPage = lastPage
    }

    /// Fields this version doesn't know are dropped; one it doesn't have, or a
    /// value it doesn't know, is the default.
    init(from decoder: any Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        let defaults = AppSettings()
        startPage = (try? values.decode(StartPage.self, forKey: .startPage)) ?? .search
        lastPage = try? values.decode(LimaPage.self, forKey: .lastPage)
        appearance = (try? values.decode(Appearance.self, forKey: .appearance)) ?? defaults.appearance
        cleanUpAfter = (try? values.decode(CleanUpAge.self, forKey: .cleanUpAfter)) ?? defaults.cleanUpAfter
        searchEngine = (try? values.decode(SearchEngine.self, forKey: .searchEngine)) ?? defaults.searchEngine
        blockAds = (try? values.decode(Bool.self, forKey: .blockAds)) ?? defaults.blockAds
        linksOpenIn = (try? values.decode(LinkOpening.self, forKey: .linksOpenIn)) ?? defaults.linksOpenIn
        youTubeLinksInYouTube = (try? values.decode(Bool.self, forKey: .youTubeLinksInYouTube)) ?? defaults.youTubeLinksInYouTube
        skipSponsors = (try? values.decode(Bool.self, forKey: .skipSponsors)) ?? defaults.skipSponsors
        playInCar = (try? values.decode(Bool.self, forKey: .playInCar)) ?? defaults.playInCar
        numberVideos = (try? values.decode(Bool.self, forKey: .numberVideos)) ?? defaults.numberVideos
    }

    /// The page a cold launch opens on. A link (a widget's, the control's) wins.
    func launchPage(link: LimaLink? = nil) -> LimaPage {
        if let link { return link.page }
        switch startPage {
        case .lastUsed: return lastPage?.tab ?? .search
        default: return LimaPage(rawValue: startPage.rawValue) ?? .search
        }
    }

    static func load(from url: URL) -> AppSettings {
        guard let data = try? Data(contentsOf: url), let settings = try? JSONDecoder().decode(AppSettings.self, from: data) else { return AppSettings() }
        return settings
    }

    func save(to url: URL) {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        guard let data = try? encoder.encode(self) else { return }
        try? LocalFiles.write(data, to: url)
        Self.readableInCar(url)
    }

    /// Readable once the phone was unlocked after starting: CarPlay starts Lima on a
    /// locked phone, and needs Play When CarPlay Connects. Nothing private is in it.
    static func readableInCar(_ url: URL) {
        try? FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: url.path())
    }
}

/// Where the app is: the page on screen, chosen once at launch from your setting,
/// then moved by you and by `lima://` links.
///
/// The Notebook and the Cookbook watch `note` and `recipe` and open what they name,
/// then clear it. A quick note (`lima://note/new`) sets `quickNote`, which RootView
/// presents as a sheet over the Notebook (`QuickNoteSheet`), and posts
/// `.limaQuickNote`, so a Notebook screen can take it over instead.
@Observable
@MainActor
final class AppRouter {
    static let shared = AppRouter(file: LocalFiles.root.appendingPathComponent("settings.json"),
                                  leftOnYouTube: YouTubePlayer.LeftOff.read()?.onYouTube == true)

    struct QuickNote: Identifiable, Equatable { let id = UUID() }

    var page: LimaPage {
        didSet { remember(page) }
    }
    private(set) var settings: AppSettings
    var note: String?
    var recipe: String?
    /// A recipe to open in Cook along (Siri), whose run is already going.
    var cooking: String?
    var quickNote: QuickNote?
    /// Settings as a sheet over the page you're on.
    var showingSettings = false
    /// What Settings opens on: Sync, from Pair with Your Mac.
    @ObservationIgnored var settingsPath: [SettingsRoute] = []
    /// Search opens its list of pages (`lima://open/pages`), then clears it.
    var showingPages = false
    /// The tab you're on was tapped again.
    private(set) var tapsAgain = 0
    @ObservationIgnored private let file: URL

    init(file: URL, leftOnYouTube: Bool = false) {
        self.file = file
        let settings = AppSettings.load(from: file)
        self.settings = settings
        // You left while in YouTube, and iOS closed Lima since: back to it.
        self.page = leftOnYouTube ? .youtube : settings.launchPage()
        AppSettings.readableInCar(file)
        // There, but locked: read once it can be, before anything is saved over it.
        if FileManager.default.fileExists(atPath: file.path()), (try? Data(contentsOf: file)) == nil {
            unread = true
            NotificationCenter.default.addObserver(forName: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.readAgain() }
            }
        }
    }

    @ObservationIgnored private var unread = false

    private func readAgain() {
        guard unread, (try? Data(contentsOf: file)) != nil else { return }
        unread = false
        settings = AppSettings.load(from: file)
        AppSettings.readableInCar(file)
    }

    /// A tap in the tab bar. On the tab you're on it does that screen's own thing: Search
    /// is ready to type, YouTube goes to its top, then Home.
    func tapped(_ tab: LimaPage) {
        if tab == page { tapsAgain += 1 } else { page = tab }
    }

    /// Settings, straight at Sync.
    func pair() {
        settingsPath = [.sync]
        showingSettings = true
    }

    var startPage: AppSettings.StartPage {
        get { settings.startPage }
        set {
            readAgain()
            settings.startPage = newValue
            settings.lastPage = page
            settings.save(to: file)
        }
    }

    /// Changes the other settings (search engine, blocking, links, YouTube's), saved at once.
    func update(_ change: (inout AppSettings) -> Void) {
        readAgain()
        var next = settings
        change(&next)
        guard next != settings else { return }
        settings = next
        settings.save(to: file)
    }

    /// A link from another app (Lima as your default browser), or a web link
    /// another way: opened in Search and browse, in a new page or a private one
    /// as Settings says. YouTube's open in YouTube (`openYouTube`), unless your links
    /// open in private pages. False if it isn't a web address.
    @discardableResult
    func openWeb(_ url: URL, in browser: Browser = .shared) -> Bool {
        guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https", url.host?.isEmpty == false else { return false }
        if settings.linksOpenIn != .privatePage, openYouTube(url) { return true }
        page = .search
        browser.openFromAnotherApp(url, privately: settings.linksOpenIn == .privatePage)
        return true
    }

    /// Opens one of YouTube's links in Lima's YouTube, as YouTube's own app would; false
    /// if it isn't one, or Settings leaves them to Search and browse.
    @discardableResult
    func openYouTube(_ url: URL) -> Bool {
        guard settings.youTubeLinksInYouTube, let link = YouTubeLinks.inYouTube(url) else { return false }
        // First, so the page opens on it when YouTube wasn't open yet.
        showYouTube(link)
        page = .youtube
        return true
    }

    /// Replaced in unit tests, which open no YouTube.
    @ObservationIgnored var showYouTube: (URL) -> Void = { YouTubePlayer.shared.open($0) }

    private func remember(_ page: LimaPage) {
        guard settings.lastPage != page else { return }
        settings.lastPage = page
        // Only "Where I Left Off" needs it, so only then is it written each time.
        if settings.startPage == .lastUsed, !unread { settings.save(to: file) }
    }

    /// Opens a link; false if it isn't one of Lima's.
    @discardableResult
    func open(_ url: URL) -> Bool {
        guard let link = LimaLink(url: url) else { return false }
        open(link)
        return true
    }

    func open(_ link: LimaLink) {
        page = link.page
        switch link {
        case .page(let page): showingPages = page == .pages
        case .note(let id): note = id
        case .recipe(let id): recipe = id
        case .newNote: newQuickNote()
        }
    }

    /// Siri's Cook: the recipe in Cook along, in front of whatever was open.
    func cook(_ id: String) {
        showingSettings = false
        quickNote = nil
        page = .cookbook
        cooking = id
    }

    /// Opens the quick note sheet over whatever is showing: the Notebook's +,
    /// a long press on the Notebook tab, a widget's or the control's link.
    func newQuickNote() {
        quickNote = QuickNote()
        NotificationCenter.default.post(name: .limaQuickNote, object: nil)
    }

    /// The quick note sheet is showing.
    var showQuickNote: Bool { quickNote != nil }
}

extension Notification.Name {
    /// `lima://note/new`: a quick note was asked for (AppRouter.quickNote is set).
    static let limaQuickNote = Notification.Name("LimaQuickNote")
}
