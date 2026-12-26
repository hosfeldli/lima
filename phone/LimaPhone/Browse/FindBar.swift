import SwiftUI

/// The one bar in Search and browse, at the bottom. At rest it names the page. A tap
/// opens the list above it, ready to type; its page count opens the list alone;
/// holding it or sliding up opens the list under the same finger, and letting go on a
/// page goes there; a swipe along it goes to the page beside.
struct FindBar: View {
    let tab: BrowserTab
    let pages: Int
    let slide: PageSlide
    /// The list is open, so this is the field for it.
    let finding: Bool
    @Binding var text: String
    @Binding var selection: TextSelection?
    var editing: FocusState<Bool>.Binding
    var actions: Actions

    struct Actions {
        var submit: () -> Void
        /// Opens the list, with the keyboard or without.
        var find: (_ typing: Bool) -> Void
        var leave: () -> Void
        var choose: (PageAim) -> Void
        var swiped: (DragGesture.Value) -> Void
        /// The swipe ended; nil when iOS took the touch away.
        var swipeEnded: (DragGesture.Value?) -> Void
        var newPage: () -> Void
        var newPrivatePage: () -> Void
    }

    private enum Touch { case slide, swipe }
    /// The end of the bar that shows how many pages are open.
    private static let countWidth: CGFloat = 48

    @GestureState private var pressing = false
    @State private var touch: Touch?
    @State private var hold: Task<Void, Never>?
    /// When the drag last saw a touch end.
    @State private var lastTouch = ContinuousClock.now - .seconds(1)
    @State private var pressed = Date.now
    @State private var frame = CGRect.zero
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    // Not until the finger that opened the list is up: the touch belongs to the name.
    private var showsField: Bool { finding && !slide.active }

    var body: some View {
        HStack(spacing: 6) {
            if !showsField {
                button("Back", "chevron.backward") { tab.webView?.goBack() }.disabled(!tab.canGoBack)
                if tab.canGoForward { button("Forward", "chevron.forward") { tab.webView?.goForward() } }
            }
            pill
            if editing.wrappedValue || (showsField && tab.hasPage) {
                Button("Cancel", action: actions.leave).padding(.horizontal, 6).frame(minHeight: 44)
            } else {
                menu
            }
        }
        .padding(.leading, showsField ? 12 : 6)
        .padding(.trailing, 6)
        .limaBar(isPrivate: tab.isPrivate)
        .animation(Motion.quick(reduceMotion), value: showsField)
        .animation(Motion.quick(reduceMotion), value: tab.canGoForward)
    }

    private func button(_ title: String, _ symbol: String, action: @escaping () -> Void) -> some View {
        Button(title, systemImage: symbol, action: action)
            .labelStyle(.iconOnly)
            .font(.title3)
            .frame(width: 40, height: 44)
            .contentShape(.rect)
    }

    private var pill: some View {
        ZStack {
            // Always here, so it can take the keyboard the moment the list opens.
            field
                .opacity(showsField ? 1 : 0)
                .allowsHitTesting(showsField)
                .accessibilityHidden(!showsField)
            if !showsField { name.opacity(pressing ? 0.6 : 1) }
        }
        .barField(isPrivate: tab.isPrivate)
        .overlay(alignment: .bottom) { BarProgress(value: tab.progress, loading: tab.isLoading && !showsField) }
        .contentShape(.rect)
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("browse")) } action: { frame = $0 }
        .gesture(gesture, including: showsField ? .subviews : .all)
        // A quick tap can begin and end between two frames, unseen by the drag:
        // iOS's own tap catches it.
        .simultaneousGesture(SpatialTapGesture(coordinateSpace: .named("browse")).onEnded { tap in
            Task {
                try? await Task.sleep(for: .milliseconds(60))
                guard touch == nil, !finding, ContinuousClock.now - lastTouch > .milliseconds(400) else { return }
                actions.find(!onCount(tap.location))
            }
        }, including: showsField ? .subviews : .all)
        .onChange(of: pressing) { _, now in
            hold?.cancel()
            if now {
                pressed = .now
                hold = Task {
                    try? await Task.sleep(for: .milliseconds(260))
                    if !Task.isCancelled, touch == nil { beginSlide() }
                }
            } else {
                // iOS took the touch away (a call, an alert): nothing is chosen.
                Task {
                    if touch == .swipe { actions.swipeEnded(nil) }
                    if touch == .slide { _ = slide.end() }
                    touch = nil
                }
            }
        }
    }

    // MARK: One touch: tap, hold, slide up or swipe along

    private var gesture: some Gesture {
        DragGesture(minimumDistance: 0, coordinateSpace: .named("browse"))
            .updating($pressing) { _, state, _ in state = true }
            .onChanged { drag in
                let across = abs(drag.translation.width), up = -drag.translation.height
                if touch == nil {
                    if up > 12, up > across { beginSlide() } else if across > 14, across > abs(up) * 1.4 { hold?.cancel(); touch = .swipe }
                }
                switch touch {
                case .slide: slide.move(to: drag.location)
                case .swipe: actions.swiped(drag)
                case nil: break
                }
            }
            .onEnded { drag in
                hold?.cancel()
                lastTouch = .now
                switch touch {
                case .slide:
                    if let aim = slide.end() {
                        actions.choose(aim)
                    } else if drag.time.timeIntervalSince(pressed) < 0.6, max(across(drag), abs(drag.translation.height)) < 10, !onCount(drag.startLocation) {
                        // Only a slow tap: ready to type, as any tap.
                        actions.find(true)
                    }
                case .swipe: actions.swipeEnded(drag)
                // A fast swipe can end before it was seen to move.
                case nil where abs(drag.translation.width) > max(14, abs(drag.translation.height) * 1.4):
                    actions.swiped(drag)
                    actions.swipeEnded(drag)
                case nil where drag.translation.height < -12: actions.find(false)
                case nil: actions.find(!onCount(drag.startLocation))
                }
                touch = nil
            }
    }

    private func onCount(_ point: CGPoint) -> Bool { point.x >= frame.maxX - Self.countWidth }
    private func across(_ drag: DragGesture.Value) -> CGFloat { abs(drag.translation.width) }

    private func beginSlide() {
        hold?.cancel()
        touch = .slide
        slide.active = true
        actions.find(false)
    }

    // MARK: What the bar says

    private var name: some View {
        HStack(spacing: 0) {
            BlockedBadge(count: tab.blocked)
                .frame(width: Self.countWidth - 10, alignment: .leading)
            VStack(spacing: 1) {
                Text(tab.displayTitle)
                    .font(.subheadline.weight(.semibold))
                    .accessibilityAddTraits(.isButton)
                    .accessibilityHint("Search, enter an address or go to an open page")
                    .accessibilityAction { actions.find(true) }
                HStack(spacing: 3) {
                    if tab.isPrivate {
                        Text("Private ·")
                            .fontWeight(.semibold)
                            .accessibilityLabel("Private")
                            .accessibilityIdentifier("private-marker")
                    }
                    if tab.url?.scheme == "https" { Image(systemName: "lock.fill").imageScale(.small) }
                    Text(AddressInput.displayHost(tab.url))
                }
                .font(.caption2)
                .foregroundStyle(.secondary)
            }
            .lineLimit(1)
            .frame(maxWidth: .infinity)
            Image(systemName: "square.on.square")
                .overlay {
                    if pages > 1 {
                        Text(pages < 100 ? "\(pages)" : "∞").font(.system(size: 9, weight: .bold)).offset(x: 2.5, y: 2.5)
                    }
                }
                .foregroundStyle(Theme.accent)
                .frame(width: Self.countWidth, height: 44)
                .contentShape(.rect)
                .accessibilityElement()
                .accessibilityLabel("Pages")
                .accessibilityValue("\(pages) open")
                .accessibilityHint("Hold the bar and slide up to go to a page")
                .accessibilityAddTraits(.isButton)
                .accessibilityAction { actions.find(false) }
                .accessibilityIdentifier("show-pages")
        }
        .padding(.leading, 10)
        .accessibilityElement(children: .contain)
    }

    private var field: some View {
        HStack(spacing: 8) {
            if tab.isPrivate {
                Image(systemName: "hand.raised.fill")
                    .foregroundStyle(.secondary)
                    .accessibilityLabel("Private")
                    .accessibilityIdentifier("private-marker")
            } else {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
            }
            TextField(tab.isPrivate ? "Private search or address" : "Search, address or open page", text: $text, selection: $selection)
                .accessibilityIdentifier("address")
                .accessibilityHidden(!showsField)
                .focused(editing)
                .keyboardType(.webSearch)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.go)
                .onSubmit(actions.submit)
            if !text.isEmpty {
                Button("Clear", systemImage: "xmark.circle.fill") { text = ""; editing.wrappedValue = true }
                    .labelStyle(.iconOnly)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(.horizontal, 12)
    }

    private var menu: some View {
        Menu {
            if tab.hasPage {
                if let url = tab.url {
                    ShareLink(item: url, subject: Text(tab.displayTitle)) { Label("Share", systemImage: "square.and.arrow.up") }
                    Button("Copy Link", systemImage: "link") { UIPasteboard.general.url = url }
                    if !tab.isPrivate { SendToMacButton(tab: tab, url: url) }
                }
                Button("Find in Page", systemImage: "doc.text.magnifyingglass") { tab.findInPage() }
                Button(tab.isLoading ? "Stop" : "Reload", systemImage: tab.isLoading ? "xmark" : "arrow.clockwise") { tab.reloadOrStop() }
                Divider()
            }
            Button("New Page", systemImage: "plus", action: actions.newPage)
            Button("New Private Page", systemImage: "hand.raised", action: actions.newPrivatePage)
                .accessibilityIdentifier("new-private-page")
            Divider()
            Button("Settings", systemImage: "gearshape") { AppRouter.shared.showingSettings = true }
            if tab.blocked > 0 { Text("\(tab.blocked) ads and trackers blocked") }
        } label: {
            Label("More", systemImage: "ellipsis.circle").labelStyle(.iconOnly).font(.title3).frame(width: 40, height: 44)
        }
        .accessibilityIdentifier("browse-more")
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
            .lineLimit(1)
            .animation(.default, value: count)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(count) ads and trackers blocked")
        }
    }
}

/// How far a page has loaded, along the foot of a bar's name.
struct BarProgress: View {
    let value: Double
    let loading: Bool

    var body: some View {
        GeometryReader { geometry in
            Capsule()
                .fill(Theme.accent)
                .frame(width: geometry.size.width * max(0.05, value), height: 2)
                .animation(.easeOut(duration: 0.2), value: value)
        }
        .frame(height: 2)
        .padding(.horizontal, 10)
        .opacity(loading ? 1 : 0)
        .animation(.easeInOut(duration: 0.3), value: loading)
        .accessibilityHidden(true)
    }
}
