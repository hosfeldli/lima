import AppIntents
import SwiftUI

/// Settings, Siri: what you can say. There's nothing to turn on here; iOS has its
/// own switches for Siri and each app.
struct SiriSettings: View {
    struct Group: Identifiable {
        var title: String
        var phrases: [String]
        var id: String { title }
    }

    static let groups = [
        Group(title: "Cooking", phrases: [
            "Cook chocolate chip cookies with Lima", "Next step in Lima", "Repeat the step in Lima", "Go back a step in Lima",
            "How much butter in Lima", "Stop cooking in Lima",
        ]),
        Group(title: "Timers", phrases: [
            "Start the timer in Lima", "How long is left in Lima", "Add five minutes in Lima", "Pause the timer in Lima", "Stop the timer in Lima",
        ]),
        Group(title: "Shopping", phrases: ["Add chocolate chip cookies to my Lima shopping list", "Read my Lima shopping list"]),
        Group(title: "YouTube", phrases: [
            "Play number three in Lima", "Pick a video in Lima", "Read the videos in Lima", "Next video in Lima", "Pause the video in Lima", "Resume the video in Lima",
        ]),
        Group(title: "Notes and the Web", phrases: ["Take a note in Lima", "Search in Lima"]),
    ]

    var body: some View {
        LimaList {
            ForEach(Self.groups) { group in
                SwiftUI.Section(group.title) {
                    ForEach(group.phrases, id: \.self) { Text("\"\($0)\"") }
                }
            }
            SwiftUI.Section {
                ShortcutsLink().shortcutsLinkStyle(.automaticOutline)
                    .frame(maxWidth: .infinity)
                    .listRowBackground(Color.clear)
            } footer: {
                Text("Say \"Lima\" each time, so Siri knows which app you mean; \"Lima Browser\" works too, if it thinks of the city. Your iPhone must be unlocked, except for YouTube: Cook along keeps the screen on while you cook. A video's number is on its picture, and on its row in CarPlay. Locked notes are never offered to Siri. The Shortcuts app has more: read, open or add to a note, and open a recipe.")
            }
        }
        .navigationTitle("Siri")
        .navigationBarTitleDisplayMode(.inline)
    }
}
