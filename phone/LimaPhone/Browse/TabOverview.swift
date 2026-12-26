import SwiftUI

/// A page as it last looked, or its symbol: for its card, and while it moves.
struct PagePicture: View {
    let tab: BrowserTab

    var body: some View {
        Color(uiColor: .secondarySystemBackground)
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

/// The open pages, as cards. The page in front shrinks into its card, and the one
/// you tap grows out of its own. Swipe a card away to close it (with Undo), hold
/// and drag to move it, or search by title and address.
struct TabOverview: View {
    let browser: Browser
    /// Where the page is behind this, in the "browse" space.
    let pageFrame: CGRect
    var newPage: () -> Void
    var newPrivatePage: () -> Void
    var done: () -> Void

    /// Where each card is; not observed, so scrolling redraws nothing.
    private final class Frames { var cards: [BrowserTab.ID: CGRect] = [:] }
    private struct Hero { var tab: BrowserTab; var frame: CGRect; var radius: CGFloat }

    @State private var frames = Frames()
    @State private var hero: Hero?
    @State private var shown = false
    @State private var leaving = false
    @State private var query = ""
    @State private var showingClosed = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private static let radius: CGFloat = 16
    private let columns = [GridItem(.adaptive(minimum: 150), spacing: 14)]

    var body: some View {
        ZStack(alignment: .topLeading) {
            VStack(spacing: 0) {
                header
                cards
                footer
            }
            .background(Color(uiColor: .systemGroupedBackground).ignoresSafeArea(edges: .top))
            .opacity(shown ? 1 : 0)
            if let hero {
                PagePicture(tab: hero.tab)
                    .frame(width: hero.frame.width, height: hero.frame.height)
                    .clipShape(.rect(cornerRadius: hero.radius))
                    .shadow(color: .black.opacity(0.18), radius: 14, y: 6)
                    .offset(x: hero.frame.minX, y: hero.frame.minY)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
        }
        .allowsHitTesting(!leaving)
        .task { await arrive() }
        .sheet(isPresented: $showingClosed) {
            ClosedPagesSheet(browser: browser) { page in
                browser.reopenClosed(page)
                leave(to: nil)
            }
        }
    }

    // MARK: The zoom

    private func arrive() async {
        let tab = browser.selected
        guard !reduceMotion, tab.snapshot != nil, pageFrame.width > 0 else {
            withAnimation(Motion.fade) { shown = true }
            return
        }
        hero = Hero(tab: tab, frame: pageFrame, radius: 0)
        // The grid scrolls to the card and is laid out before the page moves there.
        for _ in 0..<10 where frames.cards[tab.id] == nil { try? await Task.sleep(for: .milliseconds(16)) }
        guard !leaving else { return }
        withAnimation(Motion.zoom(false), completionCriteria: .logicallyComplete) {
            shown = true
            if let card = frames.cards[tab.id] { hero?.frame = card; hero?.radius = Self.radius }
        } completion: {
            if !leaving { hero = nil }
        }
    }

    /// Shows `tab` (or the page in front) and closes the overview.
    private func leave(to tab: BrowserTab?) {
        guard !leaving else { return }
        leaving = true
        if let tab { browser.select(tab) }
        if !reduceMotion, let tab, tab.snapshot != nil, let card = frames.cards[tab.id], pageFrame.width > 0 {
            hero = Hero(tab: tab, frame: card, radius: Self.radius)
        } else {
            hero = nil
        }
        withAnimation(Motion.zoom(reduceMotion), completionCriteria: .logicallyComplete) {
            shown = false
            if hero != nil { hero?.frame = pageFrame; hero?.radius = 0 }
        } completion: {
            done()
        }
    }

    // MARK: Around the cards

    private var header: some View {
        VStack(spacing: 10) {
            HStack {
                Menu {
                    if !browser.closed.isEmpty {
                        Button("Recently Closed", systemImage: "clock.arrow.circlepath") { showingClosed = true }
                    }
                    if browser.selected.hasPage, !browser.selected.isPrivate, browser.tabs.count > 1 {
                        Button("Close Other Pages", systemImage: "xmark.square") {
                            close(browser.tabs.filter { $0.id != browser.selectedID })
                        }
                    }
                    Button("Close All Pages", systemImage: "xmark", role: .destructive) { close(browser.tabs) }
                        .disabled(!browser.tabs.contains { $0.hasPage })
                } label: {
                    Image(systemName: "ellipsis.circle").font(.title3).frame(width: 44, height: 44)
                }
                .accessibilityLabel("More")
                .accessibilityIdentifier("pages-more")
                Spacer()
                Text(browser.tabs.count == 1 ? "1 Page" : "\(browser.tabs.count) Pages")
                    .font(.headline)
                    .contentTransition(.numericText())
                    .animation(Motion.quick(reduceMotion), value: browser.tabs.count)
                Spacer()
                Button("Done") { leave(to: browser.selected) }
                    .fontWeight(.semibold)
                    .frame(minWidth: 44, minHeight: 44)
            }
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                TextField("Search your pages", text: $query)
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
                    .submitLabel(.search)
                    .accessibilityIdentifier("search-pages")
                if !query.isEmpty {
                    Button("Clear", systemImage: "xmark.circle.fill") { query = "" }
                        .labelStyle(.iconOnly)
                        .foregroundStyle(.secondary)
                }
            }
            .padding(.horizontal, 12)
            .frame(height: 40)
            .background(Color(uiColor: .tertiarySystemFill), in: .rect(cornerRadius: 12))
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 8)
    }

    private var footer: some View {
        HStack {
            Button("New Private Page", systemImage: "hand.raised") { leave(to: nil); newPrivatePage() }
                .accessibilityIdentifier("overview-new-private")
            Spacer()
            Button("New Page", systemImage: "plus") { leave(to: nil); newPage() }
                .accessibilityIdentifier("new-page")
            Spacer()
            Button("Recently Closed", systemImage: "clock.arrow.circlepath") { showingClosed = true }
                .disabled(browser.closed.isEmpty)
                .accessibilityIdentifier("recently-closed")
        }
        .labelStyle(.iconOnly)
        .font(.title3)
        .padding(.horizontal, 28)
        .frame(height: 50)
        .background(.bar)
    }

    // MARK: The cards

    static func matches(_ query: String, title: String, address: String) -> Bool {
        query.split(whereSeparator: \.isWhitespace).allSatisfy { title.localizedStandardContains($0) || address.localizedStandardContains($0) }
    }

    private func matching(_ tabs: [BrowserTab]) -> [BrowserTab] {
        query.isEmpty ? tabs : tabs.filter { Self.matches(query, title: $0.displayTitle, address: $0.url?.absoluteString ?? "") }
    }

    private var cards: some View {
        let pages = matching(browser.tabs), hidden = matching(browser.privateTabs)
        return ScrollViewReader { scroll in
            ScrollView {
                grid(pages)
                // Private pages, apart from the rest, only while there are any.
                if !hidden.isEmpty {
                    HStack {
                        Label(browser.privateTabs.count == 1 ? "1 Private Page" : "\(browser.privateTabs.count) Private Pages",
                              systemImage: "hand.raised.fill")
                            .font(.headline)
                            .accessibilityIdentifier("private-section")
                        Spacer()
                        Button("Close All") { withAnimation(Motion.settle(reduceMotion)) { browser.closeAllPrivate() } }
                            .font(.subheadline.weight(.semibold))
                            .accessibilityIdentifier("close-private")
                    }
                    .padding(.horizontal, 16)
                    grid(hidden)
                }
                if pages.isEmpty, hidden.isEmpty { ContentUnavailableView.search(text: query).padding(.top, 40) }
            }
            .scrollDismissesKeyboard(.immediately)
            .onAppear { scroll.scrollTo(browser.selectedID, anchor: .center) }
        }
    }

    private func grid(_ tabs: [BrowserTab]) -> some View {
        LazyVGrid(columns: columns, spacing: 18) {
            ForEach(tabs) { tab in
                PageCard(tab: tab, selected: tab.id == browser.selectedID, open: { leave(to: tab) }, close: { close([tab]) })
                    .opacity(hero?.tab.id == tab.id ? 0 : 1)
                    .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("browse")) } action: { frame in
                        var picture = frame
                        picture.size.height = PageCard.height
                        frames.cards[tab.id] = picture
                    }
                    .onDisappear { frames.cards[tab.id] = nil }
                    .draggable(tab.id.uuidString) {
                        PagePicture(tab: tab).frame(width: 130, height: 170).clipShape(.rect(cornerRadius: Self.radius))
                    }
                    .dropDestination(for: String.self) { items, _ in
                        guard let id = items.first.flatMap(UUID.init(uuidString:)) else { return false }
                        withAnimation(Motion.settle(reduceMotion)) { browser.move(id, to: tab.id) }
                        return true
                    }
                    .transition(Motion.pop(reduceMotion))
                    .id(tab.id)
            }
        }
        .padding(16)
    }

    private func close(_ tabs: [BrowserTab]) {
        withAnimation(Motion.settle(reduceMotion)) { browser.closeWithUndo(tabs) }
    }
}

/// One page's card.
private struct PageCard: View {
    static let height: CGFloat = 210

    let tab: BrowserTab
    let selected: Bool
    var open: () -> Void
    var close: () -> Void
    @State private var away: CGFloat = 0
    @State private var closed = 0

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            PagePicture(tab: tab)
                .frame(height: Self.height)
                .clipShape(.rect(cornerRadius: 16))
                .overlay {
                    RoundedRectangle(cornerRadius: 16)
                        .strokeBorder(selected ? Theme.accent : tab.isPrivate ? Theme.privateChrome : Color(uiColor: .separator),
                                      lineWidth: selected ? 2.5 : tab.isPrivate ? 1.5 : 0.5)
                }
                .overlay(alignment: .topTrailing) {
                    Button("Close", systemImage: "xmark", action: close)
                        .labelStyle(.iconOnly)
                        .font(.caption.weight(.bold))
                        .foregroundStyle(.primary)
                        .frame(width: 28, height: 28)
                        .background(.regularMaterial, in: .circle)
                        .frame(width: 44, height: 44)
                        .contentShape(.rect)
                        .buttonStyle(.plain)
                }
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 4) {
                    if tab.isPrivate { Image(systemName: "hand.raised.fill").foregroundStyle(.secondary) }
                    Text(tab.hasPage ? tab.displayTitle : (tab.isPrivate ? "Private" : "Search"))
                }
                .font(.footnote.weight(.semibold))
                Text(tab.hasPage ? AddressInput.displayHost(tab.url) : " ")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
            .lineLimit(1)
        }
        .contentShape(.rect)
        .offset(x: away)
        .rotationEffect(.degrees(away / 40))
        .opacity(1 - min(0.7, abs(away) / 260))
        .onTapGesture(perform: open)
        .simultaneousGesture(DragGesture(minimumDistance: 18)
            .onChanged { drag in
                guard away != 0 || abs(drag.translation.width) > abs(drag.translation.height) * 1.6 else { return }
                away = drag.translation.width
            }
            .onEnded { drag in
                guard away != 0 else { return }
                if abs(drag.predictedEndTranslation.width) > 150, drag.predictedEndTranslation.width * away > 0 {
                    closed += 1
                    close()
                } else {
                    withAnimation(.snappy(duration: 0.25)) { away = 0 }
                }
            })
        .sensoryFeedback(.impact(weight: .light), trigger: closed)
        .contextMenu {
            if let url = tab.url {
                Button("Copy Link", systemImage: "link") { UIPasteboard.general.url = url }
                if !tab.isPrivate { SendToMacButton(tab: tab, url: url) }
            }
            Button("Close Page", systemImage: "xmark", role: .destructive, action: close)
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel((tab.isPrivate ? "Private, " : "") + (tab.hasPage ? tab.displayTitle : "Search"))
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
        .accessibilityAction(.default, open)
        .accessibilityAction(named: "Close Page", close)
    }
}

/// Pages you closed, newest first.
private struct ClosedPagesSheet: View {
    let browser: Browser
    var open: (ClosedPage) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List(browser.closed) { page in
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
            .overlay { if browser.closed.isEmpty { ContentUnavailableView("Nothing Closed", systemImage: "clock.arrow.circlepath") } }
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
