import SwiftUI

/// Lima for iPhone: search and browse, YouTube without Shorts or ads, the Notebook,
/// the Cookbook and pages from your Macs. See docs/architecture/phone.md.
@main
struct LimaApp: App {
    @Environment(\.scenePhase) private var phase

    init() {
        Speed.watchMainThread()
        Speed.mark("app init")
        #if DEBUG
        CarDriver.start()
        #endif
        // The widgets' snapshot follows the Notebook and the timers.
        NotebookStore.shared.onWrite = { WidgetPublisher.shared.update() }
        CookTimers.shared.onSettle = { WidgetPublisher.shared.update() }
        // A timer's alarm or Live Activity (CookTimerIntent), run in the app: done
        // to the timer now, and synced, unless the phone is locked.
        TimerInbox.handler = { action, sid, at in
            guard UIApplication.shared.isProtectedDataAvailable else { return false }
            let timers = CookTimers.shared
            timers.applyLeftActions()
            timers.apply(action, to: sid, at: at)
            await timers.publish()
            return true
        }
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .tint(Theme.accent)
        }
        .onChange(of: phase, initial: true) { _, now in
            // Your Notebook, Cookbook and recipe timers from your Macs: read on
            // launch and on coming back, heard live while Lima is in front (iOS
            // stops it in the background). Nothing polls.
            let timers = CookTimers.shared
            let notebook = PhoneNotebookSync.shared, records = PhoneRecordSync.shared
            switch now {
            case .active:
                timers.load()
                timers.applyLeftActions()
                timers.watchAlarms(true)
                WidgetPublisher.shared.update()
                Task {
                    // Your notes and recipes are read away from the main thread
                    // first, so the first screen never waits on them.
                    await NotebookStore.shared.preload()
                    await CookbookStore.shared.preload()
                    SiriWords.shared.watch()
                    await records.syncNow()
                    await notebook.pull()
                    await timers.pull()
                }
                PhoneSync.shared.startListening()
                // The ad and tracker lists, ready before the first page opens,
                // once the first screen is up.
                Task {
                    try? await Task.sleep(for: .seconds(1))
                    ContentBlocker.shared.warm()
                }
                // YouTube, open in the background from the start, so it's ready to
                // play on the phone and in the car (YouTubePlayer).
                Task {
                    try? await Task.sleep(for: .seconds(1.5))
                    await YouTubePlayer.shared.start()
                }
                // Search and browse's pages as your Macs' iPhone container (PhoneTabs).
                let tabs = PhoneTabs.shared
                if tabs.browser == nil { tabs.attach(Browser.shared) } else { Task { await tabs.everything() } }
            case .background:
                PhoneSync.shared.stopListening()
                timers.watchAlarms(false)
            default:
                break
            }
        }
    }
}

/// The tab bar's pages (LimaPage, shared with the widgets).
typealias Section = LimaPage

struct RootView: View {
    @Bindable private var router = AppRouter.shared
    @State private var browser = Browser.shared

    var body: some View {
        TabView(selection: Binding(get: { router.page }, set: { router.tapped($0) })) {
            ForEach(Section.tabs) { item in
                Tab(item.title, systemImage: item.symbol, value: item) {
                    // The toast, and the mini player above the tab bar (AppChrome.swift).
                    screen(for: item).sectionChrome(item) { YouTubePlayer.shared.expand(); router.page = .youtube }
                }
            }
        }
        // A widget's or the control's link: it wins over the page Lima opened on.
        // A web link from another app (Lima as your default browser) opens in
        // Search and browse, straight to its address.
        .onOpenURL { url in
            if !router.open(url) { router.openWeb(url) }
        }
        .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
            if let url = activity.webpageURL { router.openWeb(url) }
        }
        .sheet(item: $router.quickNote) { _ in QuickNoteSheet() }
        .sheet(isPresented: $router.showingSettings, onDismiss: { router.settingsPath = [] }) { SettingsSheet() }
        // Quick note from anywhere: the Notebook's +, a long press on its tab, a link.
        .background { TabLongPress(title: Section.notebook.title) { router.newQuickNote() } }
        // A private page in front: the whole app is dark (every tab, sheet and menu),
        // so you can tell at a glance. Set on the windows, which SwiftUI's own
        // preferredColorScheme doesn't always undo.
        .onChange(of: browser.selected.isPrivate, initial: true) { _, isPrivate in
            Self.style(isPrivate, router.settings.appearance)
        }
        .onChange(of: router.settings.appearance) { _, appearance in
            Self.style(browser.selected.isPrivate, appearance)
        }
    }

    /// Dark for a private page, else as Settings says.
    static func style(_ isPrivate: Bool, _ appearance: AppSettings.Appearance) {
        let style: UIUserInterfaceStyle = isPrivate || appearance == .dark ? .dark : appearance == .light ? .light : .unspecified
        for scene in UIApplication.shared.connectedScenes {
            guard let scene = scene as? UIWindowScene else { continue }
            for window in scene.windows { window.overrideUserInterfaceStyle = style }
        }
        // A keyboard that came up a moment before (a new private page's) keeps its old look.
        DispatchQueue.main.async { UIApplication.shared.sendAction(#selector(UIResponder.refreshKeyboard), to: nil, from: nil, for: nil) }
    }

    @ViewBuilder
    private func screen(for item: Section) -> some View {
        switch item {
        case .search, .pages: BrowseView()
        case .youtube: YouTubeView()
        case .notebook: NotebookView()
        case .cookbook: CookbookView()
        }
    }
}

extension UIResponder {
    /// Sent to whatever is being typed in, so its keyboard follows a change of light or dark.
    @objc fileprivate func refreshKeyboard() { if isFirstResponder { reloadInputViews() } }
}
