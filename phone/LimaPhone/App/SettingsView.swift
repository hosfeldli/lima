import SwiftUI
import WebKit

/// Settings as a sheet, from the page list's gear and the bars' menus.
struct SettingsSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State private var path = AppRouter.shared.settingsPath

    var body: some View {
        NavigationStack(path: $path) {
            SettingsView()
                .navigationDestination(for: SettingsRoute.self) { route in
                    switch route {
                    case .sync: SyncView().toolbar { done }
                    }
                }
                .toolbar { done }
        }
    }

    private var done: some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) { Button("Done") { dismiss() }.fontWeight(.semibold) }
    }
}

/// Lima's settings on the phone, from the page list's gear and the bars' menus. What
/// you change most is on the first screen; the rest is a page for each part of Lima.
/// Kept in `settings.json` (AppSettings), on this phone only.
struct SettingsView: View {
    private let sync = PhoneSync.shared
    @Bindable private var router = AppRouter.shared
    @Environment(\.scenePhase) private var phase
    @Environment(\.openURL) private var openURL
    @State private var isDefault: Bool?

    var body: some View {
        LimaList {
            if DefaultBrowser.granted, isDefault != true {
                SwiftUI.Section {
                    Button { DefaultBrowser.openSettings(openURL) } label: {
                        SettingsLabel("Make Lima Your Default Browser", "safari", detail: "In iOS Settings, choose Default Browser App, then Lima.")
                    }
                    .foregroundStyle(.primary)
                    .accessibilityIdentifier("settings-default-browser")
                }
            }
            SwiftUI.Section {
                Picker(selection: $router.startPage) {
                    ForEach(AppSettings.StartPage.allCases) { page in Text(page.title).tag(page) }
                } label: {
                    SettingsLabel("Open Lima To", "house")
                }
                .accessibilityIdentifier("settings-start-page")
                Picker(selection: router.binding(\.appearance)) {
                    ForEach(AppSettings.Appearance.allCases) { look in Text(look.title).tag(look) }
                } label: {
                    SettingsLabel("Appearance", "circle.lefthalf.filled")
                }
                .accessibilityIdentifier("settings-appearance")
            }
            SwiftUI.Section {
                NavigationLink { BrowsingSettings() } label: { SettingsLabel("Search and Pages", "magnifyingglass") }
                    .accessibilityIdentifier("settings-browsing")
                NavigationLink { YouTubeSettings() } label: { SettingsLabel("YouTube", "play.rectangle") }
                    .accessibilityIdentifier("settings-youtube")
                NavigationLink { PrivacySettings() } label: { SettingsLabel("Privacy", "hand.raised") }
                    .accessibilityIdentifier("settings-privacy")
                NavigationLink { SiriSettings() } label: { SettingsLabel("Siri", "mic") }
                    .accessibilityIdentifier("settings-siri")
                NavigationLink(value: SettingsRoute.sync) {
                    LabeledContent { Text(sync.paired ? "On" : "Off") } label: { SettingsLabel("Sync", "arrow.triangle.2.circlepath") }
                }
                .accessibilityIdentifier("settings-sync")
            }
            SwiftUI.Section {
                Button { if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) } } label: {
                    SettingsLabel("Permissions in iOS Settings", "gearshape")
                }
                Button { open("https://lima.liamhosfeld.com/help/") } label: { SettingsLabel("Help", "questionmark.circle") }
            }
            .foregroundStyle(.primary)
            SwiftUI.Section {
                LabeledContent("Version", value: DefaultBrowser.version)
            } footer: {
                Text("No accounts, ads or tracking. Your notes, recipes and pages stay on your devices.")
            }
        }
        .navigationTitle("Settings")
        .navigationBarTitleDisplayMode(.inline)
        .task { isDefault = DefaultBrowser.isLima() }
        // Back from iOS's Settings: whether Lima is the default now.
        .onChange(of: phase) { _, now in if now == .active { isDefault = DefaultBrowser.isLima() } }
    }

    private func open(_ address: String) {
        guard let url = URL(string: address) else { return }
        router.showingSettings = false
        router.openWeb(url)
    }
}

/// A row's name beside its symbol as in Settings on the Mac.
private struct SettingsLabel: View {
    let title: String
    let symbol: String
    let detail: String?

    init(_ title: String, _ symbol: String, detail: String? = nil) {
        self.title = title
        self.symbol = symbol
        self.detail = detail
    }

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: symbol)
                .foregroundStyle(Theme.secondary)
                .frame(width: 26)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                if let detail { Text(detail).font(.footnote).foregroundStyle(.secondary) }
            }
        }
    }
}

private struct BrowsingSettings: View {
    private let router = AppRouter.shared

    var body: some View {
        LimaList {
            SwiftUI.Section {
                Picker("Search Engine", selection: router.binding(\.searchEngine)) {
                    ForEach(SearchEngine.allCases) { engine in Text(engine.title).tag(engine) }
                }
                .accessibilityIdentifier("settings-search-engine")
            } footer: {
                Text("Searches go straight from this iPhone to your search engine; Lima never sees them.")
            }
            SwiftUI.Section {
                Picker("Put Pages Away After", selection: router.binding(\.cleanUpAfter)) {
                    ForEach(AppSettings.CleanUpAge.allCases) { age in Text(age.title).tag(age) }
                }
                .accessibilityIdentifier("settings-clean-up")
                Picker("Open Links from Other Apps In", selection: router.binding(\.linksOpenIn)) {
                    ForEach(AppSettings.LinkOpening.allCases) { place in Text(place.title).tag(place) }
                }
                .accessibilityIdentifier("settings-links-open-in")
            } header: {
                Text("Pages")
            } footer: {
                Text("The page list folds up the pages you haven't opened for this long, and can put them away. Nothing is deleted.")
            }
        }
        .navigationTitle("Search and Pages")
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct YouTubeSettings: View {
    private let router = AppRouter.shared
    @State private var confirming = false
    @State private var done = false

    var body: some View {
        LimaList {
            SwiftUI.Section {
                Toggle("Open YouTube Links Here", isOn: router.binding(\.youTubeLinksInYouTube)).accessibilityIdentifier("settings-youtube-links")
            } footer: {
                Text("YouTube links from other apps and from websites open in Lima's YouTube.")
            }
            SwiftUI.Section {
                Toggle("Skip Sponsors", isOn: router.binding(\.skipSponsors)).accessibilityIdentifier("settings-skip-sponsors")
            } footer: {
                Text("Sponsor segments come from SponsorBlock, asked without telling it which video you watch.")
            }
            SwiftUI.Section {
                Toggle("Play When CarPlay Connects", isOn: router.binding(\.playInCar)).accessibilityIdentifier("settings-play-in-car")
            } footer: {
                Text("YouTube carries on in the car from where you were.")
            }
            SwiftUI.Section {
                Toggle("Number Videos", isOn: router.binding(\.numberVideos)).accessibilityIdentifier("settings-number-videos")
                    .onChange(of: router.settings.numberVideos) { _, on in YouTubePlayer.shared.showNumbers(on) }
            } footer: {
                Text("Say \"Play number three in Lima\" to Siri to play the video with that number.")
            }
            SwiftUI.Section {
                Button(done ? "Signed Out of YouTube" : "Sign Out and Clear YouTube Data", role: .destructive) { confirming = true }
                    .disabled(done)
                    .accessibilityIdentifier("settings-clear-youtube")
            } footer: {
                Text("YouTube keeps its own sign-in, apart from Search's websites.")
            }
        }
        .navigationTitle("YouTube")
        .navigationBarTitleDisplayMode(.inline)
        .confirmationDialog("Sign out of YouTube?", isPresented: $confirming, titleVisibility: .visible) {
            Button("Sign Out and Clear", role: .destructive) { Task { await DefaultBrowser.signOutOfYouTube(); done = true } }
        }
    }
}

private struct PrivacySettings: View {
    private let router = AppRouter.shared
    @State private var browser = Browser.shared
    @State private var confirming = false
    @State private var done = false

    var body: some View {
        LimaList {
            SwiftUI.Section {
                Toggle("Block Ads and Trackers", isOn: Binding(get: { router.settings.blockAds }, set: { on in
                    router.update { $0.blockAds = on }
                    Task { await Browser.shared.setBlocking(on) }
                }))
                .accessibilityIdentifier("settings-block-ads")
            } footer: {
                Text("The same lists as Lima on your Mac. Changing this reloads your open pages. YouTube in Lima stays without ads either way.")
            }
            SwiftUI.Section {
                Button("Clear Recently Closed", role: .destructive) { browser.forgetClosed() }
                    .disabled(browser.closed.isEmpty)
                Button(done ? "Website Data Cleared" : "Clear Cookies and Website Data", role: .destructive) { confirming = true }
                    .disabled(done)
                    .accessibilityIdentifier("settings-clear-data")
            } footer: {
                Text("Clearing website data signs you out of websites in Search. YouTube has its own, in YouTube's settings.")
            }
            SwiftUI.Section {
                Link("Privacy Policy", destination: URL(string: "https://lima.liamhosfeld.com/legal/privacy.html")!)
            }
        }
        .navigationTitle("Privacy")
        .navigationBarTitleDisplayMode(.inline)
        .confirmationDialog("Clear cookies and website data?", isPresented: $confirming, titleVisibility: .visible) {
            Button("Clear Website Data", role: .destructive) { Task { await DefaultBrowser.clearWebsiteData(); done = true } }
        } message: {
            Text("This signs you out of websites and forgets what they saved on this iPhone. Your open pages, notes, recipes and YouTube sign-in stay.")
        }
    }
}

extension AppRouter {
    /// A binding to one of AppSettings' fields, saved as it changes.
    func binding<Value: Equatable>(_ field: WritableKeyPath<AppSettings, Value>) -> Binding<Value> {
        Binding(get: { self.settings[keyPath: field] }, set: { value in self.update { $0[keyPath: field] = value } })
    }
}

/// Lima as the iPhone's default browser: whether it is, and iOS's Settings to
/// choose it. Lima is offered there only once Apple grants the app the
/// com.apple.developer.web-browser entitlement (docs/architecture/phone.md).
@MainActor
enum DefaultBrowser {
    /// Apple has given Lima the entitlement, so iOS lists it as a browser. Until
    /// then Settings doesn't offer what iOS won't show.
    static let granted = false

    /// Whether Lima is the default browser; nil when iOS can't say (before iOS
    /// 18.2, or asked too often: iOS limits how often an app may ask).
    static func isLima() -> Bool? {
        guard #available(iOS 18.2, *) else { return nil }
        return try? UIApplication.shared.isDefault(.webBrowser)
    }

    /// iOS's Default Apps settings (iOS 18.3 and later), else Lima's own page in Settings.
    static func openSettings(_ openURL: OpenURLAction) {
        let address = if #available(iOS 18.3, *) { UIApplication.openDefaultApplicationsSettingsURLString } else { UIApplication.openSettingsURLString }
        if let url = URL(string: address) { openURL(url) }
    }

    /// YouTube's own store: its sign-in, cookies and caches. Its page starts again at home.
    static func signOutOfYouTube() async {
        await YouTubePlayer.dataStore.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
        YouTubePlayer.shared.goHome()
    }

    /// Every website's cookies, storage and caches on this iPhone (private pages
    /// keep their own, which go when they close).
    static func clearWebsiteData() async {
        await WKWebsiteDataStore.default().removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
    }

    static var version: String {
        let info = Bundle.main.infoDictionary
        let short = info?["CFBundleShortVersionString"] as? String ?? "?"
        let build = info?["CFBundleVersion"] as? String ?? "?"
        return "\(short) (\(build))"
    }
}
