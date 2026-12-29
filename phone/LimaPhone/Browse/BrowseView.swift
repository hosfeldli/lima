import SwiftUI
import WebKit

/// Search and browse: the page, and one bar under it (FindBar). The bar opens one
/// list (PagesPanel) for everything you can go to: the pages open here and, as you
/// type, your own things and the web. An empty page is that list with nothing behind.
struct BrowseView: View {
    @State private var browser = Browser.shared
    @Bindable private var router = AppRouter.shared
    @Environment(\.scenePhase) private var phase
    @State private var text = ""
    /// The page's own address, as put in the field: not something you typed.
    @State private var given = ""
    @State private var selection: TextSelection?
    @State private var finding = false
    @State private var slide = PageSlide()
    /// Where the page is on screen.
    @State private var pageFrame = CGRect.zero
    /// How far a swipe along the bar has moved the page.
    @State private var swipe: CGFloat = 0
    @State private var swiping = false
    @FocusState private var editing: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private static let bar: CGFloat = 56

    private var tab: BrowserTab { browser.selected }
    private var showsList: Bool { finding || !tab.hasPage }
    private var query: String { text == given ? "" : text.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        VStack(spacing: 0) {
            ZStack {
                if tab.hasPage {
                    PageView(tab: tab)
                        .id(tab.id)
                        .transition(.opacity)
                        .overlay(alignment: .top) { if !tab.isPrivate { HeldBar(tab: tab) } }
                } else {
                    SearchResults(query: "", open: open, continued: leave, isPrivate: tab.isPrivate)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(Theme.page)
                        .transition(.opacity)
                }
            }
            .offset(x: swipe)
            .overlay { if swipe != 0 { besides } }
            .frame(maxHeight: .infinity)
            .accessibilityHidden(finding && tab.hasPage)
            .overlay {
                if finding, tab.hasPage {
                    Color.black.opacity(0.22)
                        .contentShape(.rect)
                        .onTapGesture(perform: leave)
                        .accessibilityHidden(true)
                        .transition(.opacity)
                }
            }
            .overlay(alignment: .bottom) {
                if showsList {
                    PagesPanel(browser: browser, slide: slide, query: query, limit: pageFrame.height * (editing || !query.isEmpty ? 1 : tab.hasPage ? 0.74 : 0.6),
                               open: show, go: open, openMac: openMac, newPage: newPage, newPrivatePage: newPrivatePage, reopened: leave,
                               tall: { LimaToast.shared.lift = Self.bar + $0 })
                        .transition(Motion.slide(.bottom, reduceMotion))
                }
            }
            .clipped()
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("browse")) } action: { pageFrame = $0 }
            FindBar(tab: tab, pages: tab.isPrivate ? browser.privateTabs.count : browser.tabs.count(where: \.hasPage), slide: slide,
                    finding: showsList, text: $text, selection: $selection, editing: $editing,
                    actions: .init(submit: submit, find: find, leave: leave, choose: choose, swiped: swiped, swipeEnded: swipeEnded,
                                   newPage: newPage, newPrivatePage: newPrivatePage))
        }
        .animation(Motion.quick(reduceMotion), value: editing)
        .animation(Motion.fade, value: tab.id)
        .coordinateSpace(.named("browse"))
        .barScreen(isPrivate: tab.isPrivate)
        // A private page is covered while Lima isn't in front, so the app
        // switcher's picture (which iOS keeps on disk) never shows it.
        .overlay {
            if tab.isPrivate && phase != .active { PrivateCover() }
        }
        #if DEBUG
        // For checking by hand without tapping: -LimaShowYouTube YES [-LimaYouTubeOpen <address>]
        .fullScreenCover(isPresented: .constant(UserDefaults.standard.bool(forKey: "LimaShowYouTube"))) {
            YouTubeView()
        }
        #endif
        // Your Macs see the page in front only while Search and browse is on screen.
        .onAppear {
            Speed.mark("first screen")
            PhoneTabs.shared.attach(browser)
            PhoneTabs.shared.setVisible(phase == .active)
            // The toast stays above the bar.
            LimaToast.shared.lift = Self.bar
        }
        .onDisappear {
            PhoneTabs.shared.setVisible(false)
            LimaToast.shared.lift = 0
        }
        .onChange(of: phase) { _, now in PhoneTabs.shared.setVisible(now == .active) }
        .onChange(of: editing) { _, isEditing in
            guard isEditing else { return }
            finding = true
            // The page's own address is selected, so typing replaces it.
            if text == given { selection = TextSelection(range: text.startIndex..<text.endIndex) }
        }
        // `lima://open/pages`: the list. Search's own tab tapped again: ready to type.
        .onChange(of: router.showingPages, initial: true) { _, show in
            guard show else { return }
            router.showingPages = false
            find(false)
        }
        .onChange(of: router.tapsAgain) {
            guard router.page == .search else { return }
            if editing { leave() } else if tab.hasPage, !finding { find(true) } else { editing = true }
        }
        // Gone to a page from elsewhere (Pages, a link from another app).
        .onChange(of: browser.visits) { if finding, !editing { leave() } }
        // The page in front closed, from the list or by a Mac: the list stays, and
        // the bar has the next page's address.
        .onChange(of: tab.id) {
            guard text == given else { return }
            text = finding ? tab.url?.absoluteString ?? "" : ""
            given = text
        }
    }

    // MARK: The list

    private func find(_ typing: Bool) {
        text = tab.url?.absoluteString ?? ""
        given = text
        withAnimation(Motion.settle(reduceMotion)) { finding = true }
        if typing { editing = true }
        let front = tab
        Task { await front.takeSnapshot() }
    }

    private func leave() {
        editing = false
        text = ""
        given = ""
        withAnimation(Motion.settle(reduceMotion)) { finding = false }
    }

    private func submit() {
        guard let url = Self.destination(for: text) else { return }
        open(url)
    }

    private func open(_ url: URL) {
        leave()
        tab.load(url)
    }

    private func show(_ page: BrowserTab) {
        leave()
        browser.select(page)
    }

    private func openMac(_ url: URL) {
        leave()
        browser.openFromMac(url)
    }

    /// Where a slide from the bar ended.
    private func choose(_ aim: PageAim) {
        switch aim {
        case .newPage: newPage()
        case .mac(let url): openMac(url)
        // Its pages are in the list now.
        case .place: break
        case .page(let id):
            if let page = (browser.tabs + browser.privateTabs).first(where: { $0.id == id }) { show(page) }
        }
    }

    private func newPage() {
        // An empty page already open is used again, so they never pile up.
        if let empty = browser.tabs.first(where: { !$0.hasPage }) { browser.select(empty) } else { browser.newTab() }
        startTyping()
    }

    private func newPrivatePage() {
        if let empty = browser.privateTabs.first(where: { !$0.hasPage }) { browser.select(empty) } else { browser.newPrivateTab() }
        startTyping()
    }

    private func startTyping() {
        text = ""
        given = ""
        editing = true
    }

    // MARK: Swiping along the bar

    /// The pages either side of the one in front, as they were, while a swipe shows them.
    private var besides: some View {
        GeometryReader { space in
            ForEach([-1, 1], id: \.self) { side in
                if let next = browser.neighbour(side) {
                    PagePicture(tab: next)
                        .frame(width: space.size.width, height: space.size.height)
                        .offset(x: swipe + CGFloat(side) * space.size.width)
                } else if side == 1 {
                    Image(systemName: "plus")
                        .font(.largeTitle)
                        .foregroundStyle(.secondary)
                        .frame(width: space.size.width, height: space.size.height)
                        .background(Theme.side)
                        .offset(x: swipe + space.size.width)
                }
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private func swiped(_ drag: DragGesture.Value) {
        if !swiping {
            swiping = true
            let leaving = tab
            Task { await leaving.takeSnapshot() }
        }
        let width = drag.translation.width
        // Nothing that way (before the first page, or a new page beside an empty one): it only gives a little.
        swipe = canSwipe(width < 0 ? 1 : -1) ? width : width / 5
    }

    private func swipeEnded(_ drag: DragGesture.Value?) {
        guard swiping else { return }
        swiping = false
        let side = swipe < 0 ? 1 : -1
        let end = drag?.predictedEndTranslation.width ?? 0
        guard abs(end) > pageFrame.width * 0.45, end * swipe > 0, canSwipe(side), pageFrame.width > 0 else {
            withAnimation(Motion.follow(reduceMotion)) { swipe = 0 }
            return
        }
        let next = browser.neighbour(side)
        withAnimation(Motion.follow(reduceMotion), completionCriteria: .logicallyComplete) {
            swipe = -CGFloat(side) * pageFrame.width
        } completion: {
            // A swipe begun meanwhile, or the page closed: nothing to land on.
            guard !swiping else { return }
            var still = Transaction()
            still.disablesAnimations = true
            withTransaction(still) {
                swipe = 0
                if let next, browser.siblings.contains(where: { $0.id == next.id }) { browser.select(next) }
            }
            if next == nil { tab.isPrivate ? newPrivatePage() : newPage() }
        }
    }

    private func canSwipe(_ side: Int) -> Bool { browser.neighbour(side) != nil || (side == 1 && tab.hasPage) }

    /// An address opens directly; anything else searches your search engine.
    static func destination(for text: String) -> URL? {
        AddressInput.destination(for: text, engine: AppRouter.shared.settings.searchEngine)
    }
}

/// The page itself, made the first time it's shown.
private struct PageView: View {
    let tab: BrowserTab

    var body: some View {
        Group {
            if let view = tab.webView {
                WebViewHost(view: view)
            } else {
                PagePicture(tab: tab)
            }
        }
        .overlay {
            if let failure = tab.failure {
                ContentUnavailableView {
                    Label("\(AddressInput.displayHost(tab.url)) didn't open", systemImage: "wifi.exclamationmark")
                } description: {
                    Text(failure)
                } actions: {
                    Button("Try Again") { tab.retry() }.buttonStyle(.borderedProminent).foregroundStyle(Theme.onAccent)
                    if tab.canLeaveFailure { Button("Go Back") { tab.leaveFailure() } }
                }
                .background(Theme.page)
                .accessibilityIdentifier("page-failed")
            }
        }
        .task { await tab.start() }
    }
}

/// A page one of your Macs has in front: it follows that Mac here, view only,
/// and the first tap (or the button) takes it over. Shown only then.
private struct HeldBar: View {
    let tab: BrowserTab
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private var tabs: PhoneTabs { .shared }

    var body: some View {
        let held = PhoneTabs.pageKey(tab.url).flatMap { tabs.held[$0] }
        ZStack {
            if let held {
                HStack(spacing: 10) {
                    Image(systemName: "lock.fill").imageScale(.small).foregroundStyle(.secondary)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(held.title).font(.footnote.weight(.semibold))
                        Text(held.detail).font(.caption2).foregroundStyle(.secondary)
                    }
                    .lineLimit(1)
                    Spacer(minLength: 0)
                    if held.busy {
                        ProgressView().tint(Theme.signal)
                    } else if !held.action.isEmpty {
                        Button(held.action) { Task { await tabs.takeOver(tab) } }
                            .font(.footnote.weight(.semibold))
                            .accessibilityIdentifier("held-action")
                    }
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 9)
                .floatingCard()
                .padding(.horizontal, 10)
                .padding(.top, 6)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("held-bar")
                .transition(reduceMotion ? .opacity : .move(edge: .top).combined(with: .opacity))
            }
        }
        .animation(reduceMotion ? .easeInOut(duration: 0.2) : .snappy(duration: 0.25), value: held)
    }
}

/// Over a private page while Lima isn't in front (the app switcher).
private struct PrivateCover: View {
    var body: some View {
        ZStack {
            Theme.privateChrome.ignoresSafeArea()
            Label("Private", systemImage: "hand.raised.fill")
                .font(.headline)
                .foregroundStyle(.white.opacity(0.8))
        }
        .accessibilityHidden(true)
    }
}

/// "Send to <your Mac>": the page opens there in the iPhone container, and
/// closes here (PhoneTabs.send). Only while the phone shows its pages on your Macs.
struct SendToMacButton: View {
    let tab: BrowserTab
    let url: URL
    private var tabs: PhoneTabs { .shared }

    var body: some View {
        if tabs.canSend, PhoneTabs.syncable(url.absoluteString) {
            Button(tabs.sendTitle, systemImage: "laptopcomputer") { tabs.send(url, title: tab.syncTitle, closing: tab) }
        }
    }
}
