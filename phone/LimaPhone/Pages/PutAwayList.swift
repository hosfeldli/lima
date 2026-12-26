import SwiftUI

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
        LimaList {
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
                ContentUnavailableView("Nothing put away", systemImage: "tray", description: Text("Pages you haven't opened for a while can be put away from the page list."))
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
