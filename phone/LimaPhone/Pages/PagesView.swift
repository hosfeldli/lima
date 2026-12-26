import SwiftUI

/// Pages: the pages open on this iPhone (with Clean Up, and Send to your Mac),
/// those it put away, and the pages open on your Macs.
struct PagesView: View {
    @State private var path: [SettingsRoute] = []
    @State private var browser = Browser.shared
    @State private var putAway = PutAwayPages.shared
    @State private var tabs = PhoneTabs.shared
    private let sync = PhoneSync.shared

    var body: some View {
        NavigationStack(path: $path) {
            List {
                phoneSection
                if !putAway.pages.isEmpty {
                    SwiftUI.Section {
                        NavigationLink {
                            PutAwayList()
                        } label: {
                            LabeledContent {
                                Text(putAway.pages.count, format: .number)
                            } label: {
                                Label("Put Away", systemImage: "tray.full")
                            }
                        }
                        .accessibilityIdentifier("put-away")
                    } footer: {
                        Text("Pages Clean Up put away. Nothing is deleted; open one to bring it back.")
                    }
                }
                if sync.paired { macSections } else { pairSection }
            }
            .listStyle(.insetGrouped)
            .navigationTitle("Pages")
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Clean Up") { putAway.cleanUp() }
                        .disabled(!browser.tabs.contains { $0.hasPage })
                        .accessibilityIdentifier("clean-up")
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Settings", systemImage: "gearshape") { path = [.settings] }
                }
            }
            .navigationDestination(for: SettingsRoute.self) { route in
                switch route {
                case .settings: SettingsView()
                case .sync: SyncView()
                }
            }
            .task { await tabs.refreshOthers() }
            .refreshable { await tabs.refreshOthers() }
        }
    }

    // MARK: On this iPhone

    @ViewBuilder
    private var phoneSection: some View {
        let open = browser.tabs.filter(\.hasPage)
        SwiftUI.Section("On this iPhone") {
            if open.isEmpty {
                Text("No pages open. Pages you open in Search show here.").foregroundStyle(.secondary)
            }
            ForEach(open) { tab in
                HStack(spacing: 8) {
                    Button { show(tab) } label: {
                        PageRow(title: tab.displayTitle, detail: detail(tab))
                    }
                    .buttonStyle(.plain)
                    Menu {
                        menu(tab)
                    } label: {
                        Image(systemName: "ellipsis").frame(width: 36, height: 36).contentShape(Rectangle())
                    }
                    .foregroundStyle(.secondary)
                    .accessibilityLabel("More for \(tab.displayTitle)")
                }
                .contextMenu { menu(tab) }
                .swipeActions {
                    Button("Close", systemImage: "xmark", role: .destructive) { browser.close(tab) }
                }
            }
        }
    }

    @ViewBuilder
    private func menu(_ tab: BrowserTab) -> some View {
        if tabs.canSend, let url = tab.url, PhoneTabs.syncable(url.absoluteString) {
            Button(tabs.sendTitle, systemImage: "laptopcomputer") {
                tabs.send(url, title: tab.syncTitle, closing: tab)
            }
        }
        if let url = tab.url {
            Button("Copy Link", systemImage: "link") { UIPasteboard.general.url = url }
        }
        Button("Close Page", systemImage: "xmark", role: .destructive) { browser.close(tab) }
    }

    private func detail(_ tab: BrowserTab) -> String {
        let site = MacPages.site(tab.url?.absoluteString ?? "")
        guard tab.lastUsed > 0 else { return site }
        let when = Date(timeIntervalSince1970: tab.lastUsed / 1000).formatted(.relative(presentation: .named))
        return "\(site) · \(when)"
    }

    private func show(_ tab: BrowserTab) {
        browser.select(tab)
        AppRouter.shared.page = .search
    }

    // MARK: Your Macs

    @ViewBuilder
    private var macSections: some View {
        let mine = Set(browser.tabs.compactMap { PhoneTabs.pageKey($0.url) })
        let pages = MacPages.pages(tabs.macs, excluding: mine, limit: 12)
        let devices = pages.reduce(into: [String]()) { if !$0.contains($1.device) { $0.append($1.device) } }
        if devices.isEmpty {
            SwiftUI.Section("Your Macs") {
                Text("Pages open on your Macs show here while Lima is open on them.").foregroundStyle(.secondary)
            }
        }
        ForEach(devices, id: \.self) { device in
            let list = pages.filter { $0.device == device }
            SwiftUI.Section(list.first?.name ?? "Your Mac") {
                ForEach(list) { page in
                    Button { open(page) } label: { PageRow(title: page.title, detail: page.site) }
                        .buttonStyle(.plain)
                }
            }
        }
    }

    private var pairSection: some View {
        SwiftUI.Section {
            Button("Pair with Your Mac") { path = [.sync] }
        } footer: {
            Text("Once paired, your Macs show this iPhone's pages in an iPhone container, and their pages show here.")
        }
    }

    private func open(_ page: MacPages.Page) {
        guard let url = URL(string: page.url) else { return }
        // A Mac's page opens as an ordinary page, never in a private one.
        if let front = browser.frontPage, !front.hasPage { front.load(url) } else { browser.newTab(url: url, select: true) }
        AppRouter.shared.page = .search
    }
}

/// A page's title and, under it, its site and when.
struct PageRow: View {
    let title: String
    let detail: String

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).foregroundStyle(.primary).lineLimit(1)
            if !detail.isEmpty { Text(detail).font(.footnote).foregroundStyle(.secondary).lineLimit(1) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 2)
        .contentShape(Rectangle())
    }
}

/// What Clean Up put away: open one to bring it back.
struct PutAwayList: View {
    @State private var putAway = PutAwayPages.shared

    var body: some View {
        List {
            ForEach(putAway.pages) { page in
                Button {
                    putAway.restore(page)
                    LimaToast.shared.show("Opened again", detail: page.title)
                } label: {
                    PageRow(title: page.title.isEmpty ? page.site : page.title,
                            detail: "\(page.site) · put away \(Date(timeIntervalSince1970: page.at / 1000).formatted(.relative(presentation: .named)))")
                }
                .buttonStyle(.plain)
                .swipeActions {
                    Button("Forget", systemImage: "trash", role: .destructive) { putAway.forget(page) }
                }
            }
            if putAway.pages.isEmpty {
                ContentUnavailableView("Nothing put away", systemImage: "tray", description: Text("Clean Up puts pages here that you haven't opened in two days."))
            }
        }
        .navigationTitle("Put Away")
        .toolbar {
            if !putAway.pages.isEmpty {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Button("Open All Again", systemImage: "arrow.uturn.backward") { putAway.restoreAll() }
                        Button("Forget All", systemImage: "trash", role: .destructive) { putAway.forgetAll() }
                    } label: { Image(systemName: "ellipsis.circle") }
                    .accessibilityLabel("More")
                }
            }
        }
    }
}
