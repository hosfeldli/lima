import SwiftUI

/// A page as it last looked, or its symbol: beside its name, and while a swipe moves it.
struct PagePicture: View {
    let tab: BrowserTab

    var body: some View {
        Theme.card
            .overlay(alignment: .top) {
                if let snapshot = tab.snapshot {
                    Image(uiImage: snapshot).resizable().scaledToFill()
                }
            }
            .overlay {
                if tab.snapshot == nil {
                    Image(systemName: tab.hasPage ? "globe" : "magnifyingglass")
                        .font(.largeTitle)
                        .foregroundStyle(.tertiary)
                }
            }
            .clipped()
    }
}

/// What a finger is over in the page list.
enum PageAim: Hashable { case page(UUID), mac(URL), newPage }

/// Hold the bar, slide up to a page and let go: what the finger is over.
@MainActor
@Observable
final class PageSlide {
    private(set) var aim: PageAim?
    /// A finger that opened the list is still down.
    var active = false
    /// Where each row is in the "browse" space; not observed, so scrolling redraws nothing.
    @ObservationIgnored var rows: [PageAim: CGRect] = [:]
    /// The part of the list on screen.
    @ObservationIgnored var list = CGRect.zero

    /// Only how high the finger is counts, so a thumb can stay at the edge.
    func move(to point: CGPoint) {
        let next = rows.first { aim, frame in
            frame.minY <= point.y && point.y < frame.maxY && (aim == .newPage || (list.minY <= point.y && point.y < list.maxY))
        }?.key
        if next != aim { aim = next }
    }

    func end() -> PageAim? {
        defer { aim = nil; active = false }
        return aim
    }
}

/// Everything you can go to, in one list above the bar. With nothing typed it's the
/// open pages, the latest nearest your thumb, under your Macs' tabs; with words, what matches them: open
/// pages, then your notes, recipes and Macs' pages, then the web (SearchResults).
/// Pages opened from one another stay together, without your making a group; those
/// Clean Up would put away are folded into one row at the top.
struct PagesPanel: View {
    let browser: Browser
    let slide: PageSlide
    /// The words typed in the bar.
    let query: String
    /// How tall it may be: some of the page stays in view behind it.
    let limit: CGFloat
    var open: (BrowserTab) -> Void
    var go: (URL) -> Void
    var openMac: (URL) -> Void
    var newPage: () -> Void
    var newPrivatePage: () -> Void
    var reopened: () -> Void
    /// How tall the list is, for the toast above it.
    var tall: (CGFloat) -> Void

    /// The groups' order when the list opened, so nothing moves under your finger.
    @State private var order: [UUID]
    @State private var showingOlder = false
    @State private var showingClosed = false
    /// The Macs whose tabs are all shown, by device.
    @State private var wholeMacs: Set<String> = []
    @State private var contentHeight: CGFloat = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init(browser: Browser, slide: PageSlide, query: String, limit: CGFloat, open: @escaping (BrowserTab) -> Void, go: @escaping (URL) -> Void, openMac: @escaping (URL) -> Void,
         newPage: @escaping () -> Void, newPrivatePage: @escaping () -> Void, reopened: @escaping () -> Void, tall: @escaping (CGFloat) -> Void) {
        self.browser = browser
        self.slide = slide
        self.query = query
        self.limit = limit
        self.open = open
        self.go = go
        self.openMac = openMac
        self.tall = tall
        self.newPage = newPage
        self.newPrivatePage = newPrivatePage
        self.reopened = reopened
        _order = State(initialValue: PageGroup.byUse(browser.tabs, front: browser.selectedID).map(\.id))
    }

    var body: some View {
        VStack(spacing: 0) {
            if query.isEmpty {
                ScrollView {
                    list
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { contentHeight = $0 }
                }
                .defaultScrollAnchor(.bottom)
                .scrollBounceBehavior(.basedOnSize)
                .scrollDismissesKeyboard(.immediately)
                .frame(height: min(contentHeight, max(0, limit - 56)))
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("browse")) } action: { slide.list = $0 }
                foot
            } else {
                SearchResults(query: query, open: go, isPrivate: browser.selected.isPrivate,
                              openPages: matching(browser.tabs.filter(\.hasPage) + browser.privateTabs.filter(\.hasPage)), show: open, openMac: openMac)
                    .scrollDismissesKeyboard(.immediately)
                    .frame(height: max(0, limit))
            }
        }
        .panelShape()
        // The toast sits above the list, covering none of it.
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { tall($0) }
        .onDisappear { tall(0); slide.rows = [:] }
        .sensoryFeedback(.selection, trigger: slide.aim)
        // What your Macs have open now.
        .task { await PhoneTabs.shared.refreshOthers() }
        .sheet(isPresented: $showingClosed) {
            ClosedPagesSheet(browser: browser) { page in
                browser.reopenClosed(page)
                reopened()
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("pages-panel")
        .accessibilityAction(.escape, reopened)
    }

    // MARK: The rows

    static func matches(_ query: String, title: String, address: String) -> Bool {
        query.split(whereSeparator: \.isWhitespace).allSatisfy { title.localizedStandardContains($0) || address.localizedStandardContains($0) }
    }

    private func matching(_ tabs: [BrowserTab]) -> [BrowserTab] {
        tabs.filter { $0.id != browser.selectedID && Self.matches(query, title: $0.displayTitle, address: $0.url?.absoluteString ?? "") }
    }

    private var list: some View {
        let stale = Set(PutAwayPages.shared.staleIDs())
        let pages = browser.tabs.filter(\.hasPage)
        let older = pages.filter { stale.contains($0.id) }
        let current = pages.filter { !stale.contains($0.id) }
        let hidden = browser.privateTabs
        let place = Dictionary(uniqueKeysWithValues: order.enumerated().map { ($1, $0) })
        let groups = PageGroup.of(current).sorted { (place[$0.id] ?? .max) < (place[$1.id] ?? .max) }
        let macs = macPages
        return VStack(spacing: 6) {
            ForEach(macs, id: \.first?.device) { macCard($0) }
            if !macs.isEmpty { Theme.line.frame(height: 0.5).padding(.horizontal, 10) }
            if !PhoneSync.shared.paired { pairRow }
            if !older.isEmpty { olderPages(older) }
            if !browser.selected.isPrivate { privatePages(hidden) }
            ForEach(groups) { group in card(group.tabs) }
            if browser.selected.isPrivate { privatePages(hidden) }
        }
        .padding(.horizontal, 8)
        .padding(.top, pages.isEmpty && hidden.isEmpty && macs.isEmpty ? 0 : 8)
        .padding(.bottom, pages.isEmpty && hidden.isEmpty && macs.isEmpty ? 0 : 8)
    }

    /// Pages that belong together; the first opened the others.
    private func card(_ tabs: [BrowserTab]) -> some View {
        VStack(spacing: 0) {
            if tabs.count > 1 {
                cardHeader("\(tabs.count) pages from \(AddressInput.displayHost(tabs[0].url))", action: "Close All") { close(tabs) }
            }
            rows(tabs)
        }
        .transition(Motion.pop(reduceMotion))
    }

    private func rows(_ tabs: [BrowserTab]) -> some View {
        ForEach(tabs) { tab in
            PageLine(tab: tab, front: tab.id == browser.selectedID, aimed: slide.aim == .page(tab.id),
                     open: { open(tab) }, close: { close([tab]) })
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("browse")) } action: { slide.rows[.page(tab.id)] = $0 }
                .onDisappear { slide.rows[.page(tab.id)] = nil }
                .transition(.opacity)
        }
    }

    private func cardHeader(_ title: String, action: String, perform: @escaping () -> Void) -> some View {
        HStack {
            Text(title).foregroundStyle(.secondary).lineLimit(1)
            Spacer()
            Button(action, action: perform).fontWeight(.semibold).frame(minHeight: 34)
        }
        .font(.caption.weight(.medium))
        .padding(.horizontal, 10)
    }

    @ViewBuilder
    private func privatePages(_ tabs: [BrowserTab]) -> some View {
        if !tabs.isEmpty {
            VStack(spacing: 0) {
                HStack {
                    Label("Private", systemImage: "hand.raised.fill").foregroundStyle(.secondary)
                        .accessibilityIdentifier("private-section")
                    Spacer()
                    Button("Close All") { withAnimation(Motion.settle(reduceMotion)) { browser.closeAllPrivate() } }
                        .fontWeight(.semibold)
                        .frame(minHeight: 34)
                        .accessibilityIdentifier("close-private")
                }
                .font(.caption)
                .padding(.horizontal, 10)
                rows(tabs)
            }
            .padding(4)
            .background(Theme.privateChrome, in: .rect(cornerRadius: Theme.Radius.card))
            .environment(\.colorScheme, .dark)
        }
    }

    // MARK: Your Macs' tabs

    private var pairRow: some View {
        Button { AppRouter.shared.pair() } label: {
            Label("Pair with Your Mac", systemImage: "laptopcomputer")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .padding(.horizontal, 10)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityHint("Its tabs show here, and this iPhone's pages there")
    }

    private static let macRows = 3

    /// Each Mac's open pages, the latest first; the phone's own are left out.
    private var macPages: [[MacPages.Page]] {
        let mine = Set(browser.tabs.compactMap { PhoneTabs.pageKey($0.url) })
        let all = MacPages.pages(PhoneTabs.shared.macs, excluding: mine)
        let devices = all.reduce(into: [String]()) { if !$0.contains($1.device) { $0.append($1.device) } }
        return devices.map { device in all.filter { $0.device == device } }
    }

    private func macCard(_ pages: [MacPages.Page]) -> some View {
        let device = pages.first?.device ?? ""
        let whole = wholeMacs.contains(device)
        return VStack(spacing: 0) {
            HStack {
                Label(pages.first?.name ?? "Your Mac", systemImage: "laptopcomputer").foregroundStyle(.secondary).lineLimit(1)
                Spacer()
                if pages.count > Self.macRows {
                    Button(whole ? "Show Fewer" : "Show All \(pages.count)") {
                        withAnimation(Motion.settle(reduceMotion)) { if whole { wholeMacs.remove(device) } else { wholeMacs.insert(device) } }
                    }
                    .fontWeight(.semibold)
                    .accessibilityIdentifier("mac-tabs-all")
                }
            }
            .font(.caption)
            .frame(minHeight: 34)
            .padding(.horizontal, 10)
            ForEach(whole ? pages : Array(pages.prefix(Self.macRows))) { page in
                if let url = URL(string: page.url) { macLine(page, url) }
            }
        }
    }

    private func macLine(_ page: MacPages.Page, _ url: URL) -> some View {
        Button { openMac(url) } label: {
            HStack(spacing: 12) {
                LetterTile(host: page.site)
                VStack(alignment: .leading, spacing: 1) {
                    Text(page.title).font(.subheadline)
                    Text(page.site).font(.caption).foregroundStyle(.secondary)
                }
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .background(slide.aim == .mac(url) ? Theme.pressed : .clear, in: .rect(cornerRadius: Theme.Radius.control))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .contextMenu { Button("Copy Link", systemImage: "link") { UIPasteboard.general.url = url } }
        .accessibilityHint("Opens it here")
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("browse")) } action: { slide.rows[.mac(url)] = $0 }
        .onDisappear { slide.rows[.mac(url)] = nil }
    }

    private func olderPages(_ tabs: [BrowserTab]) -> some View {
        VStack(spacing: 0) {
            HStack {
                Button {
                    withAnimation(Motion.settle(reduceMotion)) { showingOlder.toggle() }
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "chevron.right").font(.caption.weight(.semibold)).rotationEffect(.degrees(showingOlder ? 90 : 0))
                        Text(tabs.count == 1 ? "1 older page" : "\(tabs.count) older pages")
                    }
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("older-pages")
                Button("Put Away") { withAnimation(Motion.settle(reduceMotion)) { _ = PutAwayPages.shared.cleanUp() } }
                    .fontWeight(.semibold)
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("put-older-away")
            }
            .font(.subheadline)
            .padding(.horizontal, 10)
            if showingOlder { rows(tabs) }
        }
    }

    private var foot: some View {
        HStack(spacing: 4) {
            Button(action: newPage) {
                Label("New Page", systemImage: "plus")
                    .fontWeight(.semibold)
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .background(slide.aim == .newPage ? Theme.accent.opacity(0.22) : Theme.raised, in: .rect(cornerRadius: Theme.Radius.control))
            }
            .accessibilityIdentifier("new-page")
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("browse")) } action: { slide.rows[.newPage] = $0 }
            Button("New Private Page", systemImage: "hand.raised", action: newPrivatePage)
                .labelStyle(.iconOnly)
                .frame(width: 44, height: 44)
                .accessibilityIdentifier("panel-new-private")
            Button("Recently Closed", systemImage: "clock.arrow.circlepath") { showingClosed = true }
                .labelStyle(.iconOnly)
                .frame(width: 44, height: 44)
                .disabled(browser.closed.isEmpty && PutAwayPages.shared.pages.isEmpty)
                .accessibilityIdentifier("recently-closed")
            Button("Settings", systemImage: "gearshape") { AppRouter.shared.showingSettings = true }
                .labelStyle(.iconOnly)
                .frame(width: 44, height: 44)
                .accessibilityIdentifier("panel-settings")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
    }

    private func close(_ tabs: [BrowserTab]) {
        withAnimation(Motion.settle(reduceMotion)) { browser.closeWithUndo(tabs) }
    }
}

/// A site's first letter, for a page with no picture.
private struct LetterTile: View {
    let host: String

    var body: some View {
        Text(host.prefix(1).uppercased())
            .font(.headline)
            .foregroundStyle(.secondary)
            .frame(width: 34, height: 34)
            .background(Theme.raised, in: .rect(cornerRadius: Theme.Radius.inner))
            .accessibilityHidden(true)
    }
}

/// One page: how it last looked, its name and site. Swipe it aside to close it.
private struct PageLine: View {
    let tab: BrowserTab
    let front: Bool
    let aimed: Bool
    var open: () -> Void
    var close: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var away: CGFloat = 0
    /// This row is being swiped.
    @State private var swiped = false
    @State private var closed = 0

    private var name: String { tab.hasPage ? tab.displayTitle : "Search" }

    var body: some View {
        HStack(spacing: 12) {
            picture
            VStack(alignment: .leading, spacing: 1) {
                Text(name).font(.subheadline.weight(front ? .semibold : .regular))
                if tab.hasPage { Text(AddressInput.displayHost(tab.url)).font(.caption).foregroundStyle(.secondary) }
            }
            .lineLimit(1)
            .frame(maxWidth: .infinity, alignment: .leading)
            Button("Close", systemImage: "xmark", action: close)
                .labelStyle(.iconOnly)
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
                .frame(width: 44, height: 44)
                .contentShape(.rect)
                .buttonStyle(.plain)
        }
        .padding(.leading, 10)
        .padding(.vertical, 3)
        .background(aimed ? Theme.pressed : front ? Theme.selected : .clear, in: .rect(cornerRadius: Theme.Radius.control))
        .contentShape(.rect)
        .offset(x: away)
        .opacity(1 - min(0.7, abs(away) / 260))
        // One or the other: a touch that moved is never a tap too, so a swipe opens nothing.
        .simultaneousGesture(aside.exclusively(before: TapGesture().onEnded { if !swiped { open() } }))
        .sensoryFeedback(.impact(weight: .light), trigger: closed)
        .contextMenu {
            if let url = tab.url {
                Button("Copy Link", systemImage: "link") { UIPasteboard.general.url = url }
                if !tab.isPrivate { SendToMacButton(tab: tab, url: url) }
            }
            Button("Close Page", systemImage: "xmark", role: .destructive, action: close)
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel((tab.isPrivate ? "Private, " : "") + name)
        .accessibilityAddTraits(front ? [.isButton, .isSelected] : .isButton)
        .accessibilityAction(.default, open)
        .accessibilityAction(named: "Close Page", close)
    }

    private var aside: some Gesture {
        DragGesture(minimumDistance: 12)
            .onChanged { drag in
                guard swiped || abs(drag.translation.width) > abs(drag.translation.height) * 1.6 else { return }
                swiped = true
                away = drag.translation.width
            }
            .onEnded { drag in
                // A fast swipe can end before it was seen to move.
                let width = drag.translation.width
                guard swiped || abs(width) > abs(drag.translation.height) * 1.6 else { return }
                swiped = true
                if abs(drag.predictedEndTranslation.width) > 150, drag.predictedEndTranslation.width * width > 0 {
                    closed += 1
                    close()
                } else {
                    withAnimation(Motion.follow(reduceMotion)) { away = 0 }
                }
                // Undo brings this same row back, in its place.
                Task {
                    try? await Task.sleep(for: .milliseconds(300))
                    swiped = false
                    away = 0
                }
            }
    }

    /// The page as it last looked, or its site's first letter.
    private var picture: some View {
        Group {
            if tab.snapshot != nil {
                PagePicture(tab: tab)
            } else if tab.hasPage {
                LetterTile(host: AddressInput.displayHost(tab.url))
            } else {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
            }
        }
        .frame(width: 34, height: 34)
        .clipShape(.rect(cornerRadius: Theme.Radius.inner))
        .overlay { RoundedRectangle(cornerRadius: Theme.Radius.inner).strokeBorder(Theme.line, lineWidth: 0.5) }
        .accessibilityHidden(true)
    }
}

/// Pages you closed, newest first, and the way to those Clean Up put away.
private struct ClosedPagesSheet: View {
    let browser: Browser
    var open: (ClosedPage) -> Void
    @State private var putAway = PutAwayPages.shared
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            LimaList {
                if !putAway.pages.isEmpty {
                    SwiftUI.Section {
                        NavigationLink { PutAwayList() } label: {
                            LabeledContent { Text(putAway.pages.count, format: .number) } label: { Label("Put Away", systemImage: "tray.full") }
                        }
                        .accessibilityIdentifier("put-away")
                    }
                }
                ForEach(browser.closed) { page in
                Button {
                    dismiss()
                    open(page)
                } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(page.title.isEmpty ? MacPages.site(page.url) : page.title).foregroundStyle(.primary)
                        Text(MacPages.site(page.url)).font(.footnote).foregroundStyle(.secondary)
                    }
                    .lineLimit(1)
                }
                }
            }
            .overlay { if browser.closed.isEmpty, putAway.pages.isEmpty { ContentUnavailableView("Nothing Closed", systemImage: "clock.arrow.circlepath") } }
            .navigationTitle("Recently Closed")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { Button("Clear") { browser.forgetClosed() }.disabled(browser.closed.isEmpty) }
                ToolbarItem(placement: .topBarTrailing) { Button("Done") { dismiss() }.fontWeight(.semibold) }
            }
        }
        .presentationDetents([.medium, .large])
    }
}
