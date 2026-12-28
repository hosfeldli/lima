import AppIntents
import SwiftUI

/// Settings, Siri: what you can say, and that iOS asks once before Siri may run any of
/// it. Until that's answered with Turn On, Siri seems not to understand; Lima can't read
/// the answer, so it says so every time.
struct SiriSettings: View {
    struct Group: Identifiable {
        var title: String
        var phrases: [String]
        var id: String { title }
    }

    static let groups = [
        Group(title: "Cooking", phrases: [
            "Cook chocolate chip cookies with Lima", "Next step in Lima", "Say that again in Lima", "Last step in Lima",
            "How much butter in Lima", "Done cooking in Lima",
        ]),
        Group(title: "Timers", phrases: [
            "Time this step in Lima", "How long is left in Lima", "More time in Lima", "Pause timing in Lima", "Resume timing in Lima", "Stop timing in Lima",
        ]),
        Group(title: "YouTube", phrases: [
            "Pick a video in Lima", "Play number three in Lima", "Read the videos in Lima", "Next video in Lima", "Previous video in Lima",
            "Pause the video in Lima", "Resume the video in Lima",
        ]),
        Group(title: "Shopping", phrases: ["Shop for chocolate chip cookies in Lima", "What do I need to buy in Lima"]),
        Group(title: "Notes and the Web", phrases: ["Quick note in Lima", "Search in Lima"]),
    ]

    var body: some View {
        LimaList {
            SwiftUI.Section("First Time") {
                Text("Say one of these to Siri. When it asks to turn on Lima's shortcuts, tap Turn On. It asks only once.")
            }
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
