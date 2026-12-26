import SwiftUI
import WebKit

/// Search and browse: one box for the web and your own things, and the pages you
/// open from it. Web results come from your search engine (Google unless you chose another). The bars follow
/// Safari on the iPhone: the address at the top, back, forward, share and pages below.
struct BrowseView: View {
    @State private var browser = Browser.shared
    @Environment(\.scenePhase) private var phase
    @State private var text = ""
    @State private var selection: TextSelection?
    @State private var showingTabs = false
    /// Where the page is on screen, for the pages' zoom.
    @State private var pageFrame = CGRect.zero
    /// How far a swipe along the address bar has moved the page.
    @State private var swipe: CGFloat = 0
    @State private var swiping = false
    @FocusState private var editing: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var tab: BrowserTab { browser.selected }

    var body: some View {
        VStack(spacing: 0) {
            AddressBar(tab: tab, text: $text, selection: $selection, editing: $editing, submit: submit)
                .simultaneousGesture(betweenPages, including: editing ? .subviews : .all)
            ZStack {
                if tab.hasPage {
                    PageView(tab: tab)
                        .id(tab.id)
                        .transition(.opacity)
                        .overlay(alignment: .top) { if !tab.isPrivate { HeldBar(tab: tab) } }
                }
                if !tab.hasPage || editing {
                    SearchResults(query: editing ? text : "", open: { open($0) }, continued: { editing = false }, isPrivate: tab.isPrivate)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(Color(uiColor: .systemBackground))
                        .transition(.opacity)
                }
            }
            .offset(x: swipe)
            .overlay { if swipe != 0 { besides } }
            .frame(maxHeight: .infinity)
            .clipped()
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("browse")) } action: { pageFrame = $0 }
            if !editing {
                BrowseToolbar(tab: tab, pages: tab.isPrivate ? browser.privateTabs.count : browser.tabs.count,
                              showTabs: showTabs, newPage: newPage, newPrivatePage: newPrivatePage)
                    .transition(Motion.slide(.bottom, reduceMotion))
                    // A swipe up from the bar shows the pages, as in Safari.
                    .simultaneousGesture(DragGesture(minimumDistance: 24).onEnded { drag in
                        if drag.translation.height < -36, abs(drag.translation.height) > abs(drag.translation.width) { showTabs() }
                    })
            }
        }
        .animation(Motion.quick(reduceMotion), value: editing)
        .animation(Motion.fade, value: tab.id)
        .accessibilityHidden(showingTabs)
        .overlay {
            if showingTabs {
                TabOverview(browser: browser, pageFrame: pageFrame, newPage: newPage, newPrivatePage: newPrivatePage) { showingTabs = false }
                    .transition(.identity)
            }
        }
        .coordinateSpace(.named("browse"))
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
        }
        .onDisappear { PhoneTabs.shared.setVisible(false) }
        .onChange(of: phase) { _, now in PhoneTabs.shared.setVisible(now == .active) }
        .onChange(of: editing) { _, isEditing in
            if isEditing {
                text = tab.url?.absoluteString ?? ""
                selection = TextSelection(range: text.startIndex..<text.endIndex)
            }
        }
    }

    private func submit() {
        guard let url = Self.destination(for: text) else { return }
        open(url)
    }

    private func open(_ url: URL) {
        editing = false
        tab.load(url)
    }

    private func newPage() {
        browser.newTab()
        text = ""
        editing = true
    }

    private func newPrivatePage() {
        browser.newPrivateTab()
        text = ""
        editing = true
    }

    // MARK: Swiping along the address bar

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
                        .background(Color(uiColor: .systemGroupedBackground))
                        .offset(x: swipe + space.size.width)
                }
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private var betweenPages: some Gesture {
        DragGesture(minimumDistance: 14)
            .onChanged { drag in
                if !swiping {
                    guard abs(drag.translation.width) > abs(drag.translation.height) * 1.4 else { return }
                    swiping = true
                    let leaving = tab
                    Task { await leaving.takeSnapshot() }
                }
                let width = drag.translation.width
                // Nothing that way (before the first page, or a new page beside an empty one): it only gives a little.
                swipe = canSwipe(width < 0 ? 1 : -1) ? width : width / 5
            }
            .onEnded { drag in
                guard swiping else { return }
                swiping = false
                let side = swipe < 0 ? 1 : -1
                let far = abs(drag.predictedEndTranslation.width) > pageFrame.width * 0.45 && drag.predictedEndTranslation.width * swipe > 0
                guard far, canSwipe(side), pageFrame.width > 0 else {
                    withAnimation(Motion.settle(reduceMotion)) { swipe = 0 }
                    return
                }
                let next = browser.neighbour(side)
                withAnimation(Motion.quick(reduceMotion), completionCriteria: .logicallyComplete) {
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
    }

    private func canSwipe(_ side: Int) -> Bool { browser.neighbour(side) != nil || (side == 1 && tab.hasPage) }

    private func showTabs() {
        guard !showingTabs else { return }
        editing = false
        Task {
            await tab.takeSnapshot()
            showingTabs = true
        }
    }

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
                .background(.regularMaterial, in: .rect(cornerRadius: 14))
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

/// The address and search box. Shows the page's title and host until you tap it.
private struct AddressBar: View {
    let tab: BrowserTab
    @Binding var text: String
    @Binding var selection: TextSelection?
    var editing: FocusState<Bool>.Binding
    var submit: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            ZStack {
                field
                    .opacity(showsField ? 1 : 0)
                if !showsField {
                    summary
                        .contentShape(Rectangle())
                        .onTapGesture { editing.wrappedValue = true }
                }
            }
            .frame(height: 44)
            .background(tab.isPrivate ? Color.white.opacity(0.12) : Color(uiColor: .secondarySystemBackground), in: .rect(cornerRadius: 14))
            .overlay(alignment: .bottom) { progress }
            if editing.wrappedValue {
                Button("Cancel") { editing.wrappedValue = false }
                    .transition(.move(edge: .trailing).combined(with: .opacity))
            }
        }
        .padding(.horizontal, 14)
        .padding(.top, 6)
        .padding(.bottom, 8)
        // A private page: the bar goes graphite (drawn dark), as Safari's does.
        .background { if tab.isPrivate { Theme.privateChrome.ignoresSafeArea(edges: .top) } }
        .environment(\.colorScheme, tab.isPrivate ? .dark : colorScheme)
    }

    @Environment(\.colorScheme) private var colorScheme

    private var showsField: Bool { editing.wrappedValue || !tab.hasPage }

    private var field: some View {
        HStack(spacing: 8) {
            if tab.isPrivate {
                Image(systemName: "hand.raised.fill")
                    .foregroundStyle(.secondary)
                    .accessibilityLabel("Private")
                    .accessibilityIdentifier("private-marker")
            } else {
                Image(systemName: "magnifyingglass")
                    .foregroundStyle(.secondary)
            }
            TextField(tab.isPrivate ? "Private search or address" : "Search or enter address", text: $text, selection: $selection)
                .accessibilityIdentifier("address")
                .focused(editing)
                .keyboardType(.webSearch)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.go)
                .onSubmit(submit)
            if editing.wrappedValue, !text.isEmpty {
                Button("Clear", systemImage: "xmark.circle.fill") { text = "" }
                    .labelStyle(.iconOnly)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(.horizontal, 12)
    }

    private var summary: some View {
        HStack(spacing: 8) {
            BlockedBadge(count: tab.blocked)
                .frame(width: 44, alignment: .leading)
            VStack(spacing: 1) {
                Text(tab.displayTitle)
                    .font(.subheadline.weight(.semibold))
                HStack(spacing: 3) {
                    if tab.isPrivate {
                        Text("Private ·")
                            .fontWeight(.semibold)
                            .accessibilityLabel("Private")
                            .accessibilityIdentifier("private-marker")
                    }
                    if tab.url?.scheme == "https" {
                        Image(systemName: "lock.fill").imageScale(.small)
                    }
                    Text(AddressInput.displayHost(tab.url))
                }
                .font(.caption2)
                .foregroundStyle(.secondary)
            }
            .lineLimit(1)
            .frame(maxWidth: .infinity)
            Button(tab.isLoading ? "Stop" : "Reload", systemImage: tab.isLoading ? "xmark" : "arrow.clockwise") {
                tab.reloadOrStop()
            }
            .labelStyle(.iconOnly)
            .font(.subheadline.weight(.medium))
            .frame(width: 44, height: 44)
        }
        .padding(.leading, 12)
        .accessibilityElement(children: .contain)
        .accessibilityAction(named: "Edit Address") { editing.wrappedValue = true }
    }

    private var progress: some View {
        GeometryReader { geometry in
            Capsule()
                .fill(Theme.accent)
                .frame(width: geometry.size.width * max(0.05, tab.progress), height: 2)
                .animation(.easeOut(duration: 0.2), value: tab.progress)
        }
        .frame(height: 2)
        .padding(.horizontal, 10)
        .opacity(tab.isLoading && !editing.wrappedValue ? 1 : 0)
        .animation(.easeInOut(duration: 0.3), value: tab.isLoading)
        .accessibilityHidden(true)
    }
}

/// How many ads and trackers Lima stopped on this page. Quiet: a small lime shield.
private struct BlockedBadge: View {
    let count: Int

    var body: some View {
        if count > 0 {
            HStack(spacing: 2) {
                Image(systemName: "shield.lefthalf.filled")
                Text(count, format: .number)
                    .contentTransition(.numericText())
            }
            .font(.caption2.weight(.semibold))
            .foregroundStyle(Theme.signal)
            .animation(.default, value: count)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(count) ads and trackers blocked")
        }
    }
}

/// Back, forward, share, pages and the page menu.
private struct BrowseToolbar: View {
    let tab: BrowserTab
    let pages: Int
    var showTabs: () -> Void
    var newPage: () -> Void
    var newPrivatePage: () -> Void

    var body: some View {
        HStack {
            Button("Back", systemImage: "chevron.backward") { tab.webView?.goBack() }
                .disabled(!tab.canGoBack)
            Spacer()
            Button("Forward", systemImage: "chevron.forward") { tab.webView?.goForward() }
                .disabled(!tab.canGoForward)
            Spacer()
            if let url = tab.url {
                ShareLink(item: url, subject: Text(tab.displayTitle)) {
                    Label("Share", systemImage: "square.and.arrow.up")
                }
            } else {
                Label("Share", systemImage: "square.and.arrow.up").foregroundStyle(.tertiary)
            }
            Spacer()
            Button(action: showTabs) {
                Label("Pages", systemImage: "square.on.square")
                    .overlay {
                        if pages > 1 {
                            Text(pages < 100 ? "\(pages)" : "∞")
                                .font(.system(size: 9, weight: .bold))
                                .offset(x: 2.5, y: 2.5)
                        }
                    }
            }
            .accessibilityValue("\(pages) open")
            .accessibilityIdentifier("show-pages")
            Spacer()
            Menu {
                Button("New Page", systemImage: "plus", action: newPage)
                Button("New Private Page", systemImage: "hand.raised", action: newPrivatePage)
                    .accessibilityIdentifier("new-private-page")
                if tab.hasPage {
                    Button("Find in Page", systemImage: "doc.text.magnifyingglass") { tab.findInPage() }
                    if let url = tab.url {
                        Button("Copy Link", systemImage: "link") { UIPasteboard.general.url = url }
                        if !tab.isPrivate { SendToMacButton(tab: tab, url: url) }
                    }
                    Button(tab.isLoading ? "Stop" : "Reload", systemImage: tab.isLoading ? "xmark" : "arrow.clockwise") {
                        tab.reloadOrStop()
                    }
                }
                if tab.blocked > 0 {
                    Divider()
                    Text("\(tab.blocked) ads and trackers blocked")
                }
            } label: {
                Label("More", systemImage: "ellipsis.circle")
            }
            .accessibilityIdentifier("browse-more")
        }
        .labelStyle(.iconOnly)
        .font(.title3)
        .padding(.horizontal, 22)
        .frame(height: 46)
        .background {
            if tab.isPrivate { Theme.privateChrome } else { Rectangle().fill(.bar) }
        }
        .environment(\.colorScheme, tab.isPrivate ? .dark : colorScheme)
    }

    @Environment(\.colorScheme) private var colorScheme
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
