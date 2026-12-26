import SwiftUI
import WebKit

/// Lima's settings on the phone, pushed from Pages (its gear): Lima as your
/// default browser, which page Lima opens to, Search and browse's (search engine,
/// blocking, links from other apps, website data), YouTube's, Sync, and About.
/// Kept in `settings.json` (AppSettings), on this phone only.
struct SettingsView: View {
    private let sync = PhoneSync.shared
    @Bindable private var router = AppRouter.shared
    @Environment(\.scenePhase) private var phase
    @Environment(\.openURL) private var openURL
    @State private var isDefault: Bool?
    @State private var confirmClear = false
    @State private var cleared = false

    var body: some View {
        List {
            defaultBrowser
            general
            browsing
            youTube
            about
        }
        .navigationTitle("Settings")
        .navigationBarTitleDisplayMode(.inline)
        .task { isDefault = DefaultBrowser.isLima() }
        // Back from iOS's Settings: whether Lima is the default now.
        .onChange(of: phase) { _, now in if now == .active { isDefault = DefaultBrowser.isLima() } }
        .confirmationDialog("Clear cookies and website data?", isPresented: $confirmClear, titleVisibility: .visible) {
            Button("Clear Website Data", role: .destructive) {
                Task {
                    await DefaultBrowser.clearWebsiteData()
                    cleared = true
                }
            }
        } message: {
            Text("This signs you out of websites, YouTube included, and forgets what they saved on this iPhone. Your open pages, notes and recipes stay.")
        }
    }

    // MARK: Default browser

    private var defaultBrowser: some View {
        SwiftUI.Section {
            if isDefault == true {
                Label("Lima Is Your Default Browser", systemImage: "checkmark.seal.fill")
                    .foregroundStyle(.primary)
                    .accessibilityIdentifier("settings-default-browser")
            } else {
                Button {
                    DefaultBrowser.openSettings(openURL)
                } label: {
                    Label("Make Lima Your Default Browser", systemImage: "safari")
                }
                .accessibilityIdentifier("settings-default-browser")
            }
        } footer: {
            Text(isDefault == true
                 ? "Links you tap in other apps open in Lima. Change it in iOS Settings › Apps › Default Apps."
                 : "Opens iOS Settings: choose Default Browser App, then Lima. Links you tap in other apps then open in Lima.")
        }
    }

    // MARK: General

    private var general: some View {
        SwiftUI.Section {
            Picker(selection: $router.startPage) {
                ForEach(AppSettings.StartPage.allCases) { page in Text(page.title).tag(page) }
            } label: {
                Label("Open Lima To", systemImage: "rectangle.portrait.on.rectangle.portrait")
            }
            .accessibilityIdentifier("settings-start-page")
            NavigationLink(value: SettingsRoute.sync) {
                LabeledContent {
                    Text(sync.paired ? "On" : "Off")
                } label: {
                    Label("Sync with Your Macs", systemImage: "arrow.triangle.2.circlepath")
                }
            }
        } header: {
            Text("General")
        } footer: {
            Text("When Lima starts. Coming back to Lima keeps the page you were on, and a widget opens its own page.")
        }
    }

    // MARK: Search and browse

    private var browsing: some View {
        SwiftUI.Section {
            Picker(selection: setting(\.searchEngine)) {
                ForEach(SearchEngine.allCases) { engine in Text(engine.title).tag(engine) }
            } label: {
                Label("Search Engine", systemImage: "magnifyingglass")
            }
            .accessibilityIdentifier("settings-search-engine")
            Toggle(isOn: Binding(get: { router.settings.blockAds }, set: { on in
                router.update { $0.blockAds = on }
                Task { await Browser.shared.setBlocking(on) }
            })) {
                Label("Block Ads and Trackers", systemImage: "shield.lefthalf.filled")
            }
            .accessibilityIdentifier("settings-block-ads")
            Picker(selection: setting(\.linksOpenIn)) {
                ForEach(AppSettings.LinkOpening.allCases) { place in Text(place.title).tag(place) }
            } label: {
                Label("Open Links from Other Apps In", systemImage: "arrow.up.forward.app")
            }
            .accessibilityIdentifier("settings-links-open-in")
            Button(role: .destructive) {
                confirmClear = true
            } label: {
                Label(cleared ? "Website Data Cleared" : "Clear Cookies and Website Data", systemImage: "trash")
            }
            .disabled(cleared)
            .accessibilityIdentifier("settings-clear-data")
        } header: {
            Text("Search and Browse")
        } footer: {
            Text("Searches go straight from this iPhone to your search engine; Lima never sees them. Blocking uses the same lists as Lima on your Mac. YouTube in Lima stays without ads either way.")
        }
    }

    // MARK: YouTube

    private var youTube: some View {
        SwiftUI.Section {
            Toggle(isOn: setting(\.skipSponsors)) {
                Label("Skip Sponsors", systemImage: "forward.end")
            }
            .accessibilityIdentifier("settings-skip-sponsors")
            Toggle(isOn: setting(\.playInCar)) {
                Label("Play When CarPlay Connects", systemImage: "car")
            }
            .accessibilityIdentifier("settings-play-in-car")
        } header: {
            Text("YouTube")
        } footer: {
            Text("Sponsor segments come from SponsorBlock, asked without telling it which video you watch. In the car, YouTube carries on from where you were.")
        }
    }

    // MARK: About

    private var about: some View {
        SwiftUI.Section {
            LabeledContent("Version", value: DefaultBrowser.version)
            Button("Help") { open("https://lima.liamhosfeld.com/help/") }
            Button("Privacy Policy") { open("https://lima.liamhosfeld.com/legal/privacy.html") }
        } header: {
            Text("About Lima")
        } footer: {
            Text("No accounts, ads or tracking. Your notes, recipes and pages stay on your devices.")
        }
    }

    private func open(_ address: String) {
        if let url = URL(string: address) { router.openWeb(url) }
    }

    /// A binding to one of AppSettings' fields, saved as it changes.
    private func setting<Value: Equatable>(_ field: WritableKeyPath<AppSettings, Value>) -> Binding<Value> {
        Binding(get: { router.settings[keyPath: field] }, set: { value in router.update { $0[keyPath: field] = value } })
    }
}

/// Lima as the iPhone's default browser: whether it is, and iOS's Settings to
/// choose it. Lima is offered there only once Apple grants the app the
/// com.apple.developer.web-browser entitlement (docs/architecture/phone.md).
@MainActor
enum DefaultBrowser {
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
