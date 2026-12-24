import SwiftUI

struct PagesView: View {
    @State private var settings = false
    @State private var openSync = false
    private let sync = PhoneSync.shared

    var body: some View {
        NavigationStack {
            ContentUnavailableView {
                Label(sync.paired ? "Paired with your Macs" : "Pair with your Mac", systemImage: "macbook.and.iphone")
            } description: {
                Text("Pages in linked containers on your Macs show here, live.")
            } actions: {
                if !sync.paired {
                    Button("Pair with Your Mac") { openSync = true; settings = true }
                        .buttonStyle(.borderedProminent)
                }
            }
            .navigationTitle("From your Macs")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Settings", systemImage: "gearshape") { openSync = false; settings = true }
                }
            }
            .sheet(isPresented: $settings) { SettingsView(sync: openSync) }
        }
    }
}
