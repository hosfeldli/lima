import SwiftUI

struct PagesView: View {
    var body: some View {
        NavigationStack {
            ContentUnavailableView("Pair with your Mac", systemImage: "macbook.and.iphone",
                                   description: Text("Pages in linked containers on your Macs show here, live."))
                .navigationTitle("From your Macs")
        }
    }
}
