import SwiftUI

struct PagesView: View {
    @State private var path: [SettingsRoute] = []
    private let sync = PhoneSync.shared

    var body: some View {
        NavigationStack(path: $path) {
            ContentUnavailableView {
                Label(sync.paired ? "Paired with your Macs" : "Pair with your Mac", systemImage: "macbook.and.iphone")
            } description: {
                Text("Pages in linked containers on your Macs show here, live.")
            } actions: {
                if !sync.paired {
                    Button("Pair with Your Mac") { path = [.sync] }
                        .buttonStyle(.borderedProminent)
                }
            }
            .navigationTitle("From your Macs")
            .toolbar {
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
        }
    }
}
