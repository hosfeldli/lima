import AppIntents
import UIKit

// YouTube by voice (VideoVoice). Audio actions: iOS lets them start sound with Lima
// off the screen, and they work on a locked phone, as the car's own buttons do.

/// A place on the list. Siri's phrases take names, not numbers, so each one is named.
enum VideoNumber: Int, AppEnum {
    case one = 1, two, three, four, five, six, seven, eight, nine, ten, eleven, twelve, thirteen, fourteen, fifteen, sixteen, seventeen, eighteen, nineteen, twenty

    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Number"
    static let caseDisplayRepresentations: [VideoNumber: DisplayRepresentation] = [
        .one: DisplayRepresentation(title: "one", synonyms: ["1", "first"]),
        .two: DisplayRepresentation(title: "two", synonyms: ["2", "second"]),
        .three: DisplayRepresentation(title: "three", synonyms: ["3", "third"]),
        .four: DisplayRepresentation(title: "four", synonyms: ["4", "fourth"]),
        .five: DisplayRepresentation(title: "five", synonyms: ["5", "fifth"]),
        .six: DisplayRepresentation(title: "six", synonyms: ["6", "sixth"]),
        .seven: DisplayRepresentation(title: "seven", synonyms: ["7", "seventh"]),
        .eight: DisplayRepresentation(title: "eight", synonyms: ["8", "eighth"]),
        .nine: DisplayRepresentation(title: "nine", synonyms: ["9", "ninth"]),
        .ten: DisplayRepresentation(title: "ten", synonyms: ["10", "tenth"]),
        .eleven: DisplayRepresentation(title: "eleven", synonyms: ["11", "eleventh"]),
        .twelve: DisplayRepresentation(title: "twelve", synonyms: ["12", "twelfth"]),
        .thirteen: DisplayRepresentation(title: "thirteen", synonyms: ["13", "thirteenth"]),
        .fourteen: DisplayRepresentation(title: "fourteen", synonyms: ["14", "fourteenth"]),
        .fifteen: DisplayRepresentation(title: "fifteen", synonyms: ["15", "fifteenth"]),
        .sixteen: DisplayRepresentation(title: "sixteen", synonyms: ["16", "sixteenth"]),
        .seventeen: DisplayRepresentation(title: "seventeen", synonyms: ["17", "seventeenth"]),
        .eighteen: DisplayRepresentation(title: "eighteen", synonyms: ["18", "eighteenth"]),
        .nineteen: DisplayRepresentation(title: "nineteen", synonyms: ["19", "nineteenth"]),
        .twenty: DisplayRepresentation(title: "twenty", synonyms: ["20", "twentieth"]),
    ]
}

/// Plays a video by its number on the list, or by what it's called.
struct PlayVideoIntent: AudioPlaybackIntent {
    static let title: LocalizedStringResource = "Play a Video"
    static let description = IntentDescription("Plays a YouTube video by its number on the list you see, or by what it's called.", categoryName: "YouTube")

    @Parameter(title: "Number") var number: VideoNumber?
    @Parameter(title: "Title") var query: String?

    static var parameterSummary: some ParameterSummary { Summary("Play number \(\.$number) or \(\.$query)") }

    @MainActor
    func perform() async throws -> some IntentResult & ReturnsValue<String> & ProvidesDialog {
        let voice = VideoVoice.shared
        voice.asked(number?.rawValue, query)
        let video: YouTubePlayer.Video
        if query == nil, let number {
            video = try voice.video(number.rawValue, in: await voice.list())
        } else {
            let words = if let query { query } else { try await $query.requestValue("Say its number, or what it's called.") }
            switch try await voice.find(words) {
            case .one(let only): video = only
            case .several(let videos):
                let chosen = if let number { number } else {
                    try await $number.requestDisambiguation(among: Array(VideoNumber.allCases.prefix(videos.count)),
                                                                    dialog: "I found \(videos.count). \(VideoVoice.read(videos)) Which number?")
                }
                video = try voice.video(chosen.rawValue, in: videos)
            }
        }
        let said = voice.play(video)
        CookVoice.finishInBackground()
        return .result(value: said, dialog: "\(said)")
    }
}

enum VideoMove: String, AppEnum {
    case next, previous, pause, resume, list

    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Video"
    static let caseDisplayRepresentations: [VideoMove: DisplayRepresentation] = [
        .next: DisplayRepresentation(title: "Next", image: .init(systemName: "forward.end"), synonyms: ["Next video", "Skip this video", "Play the next video"]),
        .previous: DisplayRepresentation(title: "Previous", image: .init(systemName: "backward.end"), synonyms: ["Previous video", "Go back a video", "Last video"]),
        .pause: DisplayRepresentation(title: "Pause", image: .init(systemName: "pause"), synonyms: ["Pause the video", "Pause video", "Stop the video"]),
        .resume: DisplayRepresentation(title: "Resume", image: .init(systemName: "play"), synonyms: ["Resume the video", "Resume video", "Continue the video", "Play the video"]),
        .list: DisplayRepresentation(title: "Read the videos", image: .init(systemName: "list.number"), synonyms: ["Read the list", "What's on the list", "What videos are there"]),
    ]

    var move: VideoVoice.Move {
        switch self {
        case .next: .next
        case .previous: .previous
        case .pause: .pause
        case .resume: .resume
        case .list: .list
        }
    }
}

/// Next, previous, pause, resume, or the first five on the list.
struct VideoMoveIntent: AudioPlaybackIntent {
    static let title: LocalizedStringResource = "Control the Video"
    static let description = IntentDescription("Plays the next or previous YouTube video, pauses or resumes, or reads the first five on the list with their numbers.", categoryName: "YouTube")

    /// Next, as "Skip this video" and "Next video" are phrases of their own (LimaShortcuts).
    @Parameter(title: "Action", default: .next) var move: VideoMove

    static var parameterSummary: some ParameterSummary { Summary("\(\.$move)") }

    @MainActor
    func perform() async throws -> some IntentResult & ReturnsValue<String> & ProvidesDialog {
        let said = try await VideoVoice.shared.move(move.move)
        CookVoice.finishInBackground()
        return .result(value: said, dialog: "\(said)")
    }
}
