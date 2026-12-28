import Foundation
import Observation
import os
import UIKit

/// YouTube by voice: which video "number three" is, finding one by what it's called,
/// and what Siri says about it (VideoIntents.swift). The numbers are the ones you see:
/// on the page's pictures on the phone (youtube-numbers.js), on the rows in CarPlay.
/// CarPlay follows what's found and chosen here (CarPlayScene).
@MainActor
@Observable
final class VideoVoice {
    static let shared = VideoVoice()
    typealias Video = YouTubePlayer.Video
    private static let log = Logger(subsystem: "dev.lima.phone", category: "siri")

    /// What a search by voice found: CarPlay's first section, and the numbers Siri reads.
    struct Found: Equatable {
        var words: String
        var videos: [Video]
        var at = Date()
    }

    private(set) var found: Found?
    /// Goes up when Siri starts a video: CarPlay shows Now Playing.
    private(set) var started = 0
    /// Goes up when Siri reads a list: CarPlay shows it.
    private(set) var listShown = 0
    /// CarPlay is on its Home tab, not Up Next.
    @ObservationIgnored var carShowsHome = false

    private var player: YouTubePlayer { .shared }
    private let search: @MainActor (String) async -> [Video]?

    init(search: @escaping @MainActor (String) async -> [Video]? = { await YouTubeFeeds.search($0) }) { self.search = search }

    // MARK: The numbers

    /// The videos "number three" counts in: the car's rows when it's connected; on the
    /// phone what Siri just found, else the page's, else what YouTube listed last.
    func list() async -> [Video] {
        if player.inCar { return carShowsHome ? CarPlaySceneDelegate.homeRows() : CarPlaySceneDelegate.upNextRows().flatMap(\.videos) }
        if let found, Date().timeIntervalSince(found.at) < 120 { return found.videos }
        let page = await player.numbered()
        if !page.isEmpty { return page }
        let known = Self.unique(player.queue.videos + player.upNext)
        return known.isEmpty ? YouTubeFeeds.shared.videos[.home] ?? [] : known
    }

    func video(_ number: Int, in videos: [Video]) throws -> Video {
        guard !videos.isEmpty else { throw SiriFailure.other("No videos are listed. Open YouTube in Lima first.") }
        guard videos.indices.contains(number - 1) else {
            throw SiriFailure.other(videos.count == 1 ? "There's only one video on the list." : "The list only goes up to \(videos.count).")
        }
        return videos[number - 1]
    }

    // MARK: Finding

    enum Answer: Equatable { case one(Video), several([Video]) }

    /// By number, else by what it's called: in the lists you have first, then on YouTube.
    func find(_ query: String) async throws -> Answer {
        if let number = Self.number(in: query) { return .one(try video(number, in: await list())) }
        try mayRead()
        let known = Self.unique(await list() + player.queue.videos + player.upNext + (YouTubeFeeds.shared.videos[.home] ?? []))
        let here = Self.matches(query, in: known)
        if let answer = Self.answer(query, here) { return keep(answer, for: query) }
        let results = try await CookVoice.within(seconds: 18) { await self.search(query) }
        guard let results else { throw SiriFailure.other("YouTube didn't answer. Check your connection and try again.") }
        guard let answer = Self.answer(query, results) else { throw SiriFailure.other("I couldn't find \(query) on YouTube.") }
        return keep(answer, for: query)
    }

    private func keep(_ answer: Answer, for query: String) -> Answer {
        guard case .several(let videos) = answer else { return answer }
        let found = Found(words: query, videos: videos)
        self.found = found
        listShown += 1
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(600))
            if self?.found == found { self?.found = nil }
        }
        return answer
    }

    func clearFound() { if found != nil { found = nil } }

    /// The one it must be, or the first three to choose from by number.
    static func answer(_ query: String, _ videos: [Video]) -> Answer? {
        let wanted = CookVoice.words(query)
        let exact = videos.filter { CookVoice.words($0.title) == wanted || CookVoice.words(spoken($0.title)) == wanted }
        if exact.count == 1 { return .one(exact[0]) }
        if videos.count == 1 { return .one(videos[0]) }
        return videos.isEmpty ? nil : .several(Array(videos.prefix(3)))
    }

    private static let filler: Set<String> = ["the", "a", "an", "one", "video", "about", "with", "by", "from", "of", "on", "that", "play", "youtube", "called"]

    /// Videos with every word of `query` that says something in the title or channel.
    static func matches(_ query: String, in videos: [Video]) -> [Video] {
        let wanted = CookVoice.words(query).filter { !filler.contains($0) }
        guard !wanted.isEmpty else { return [] }
        return videos.filter { video in
            let have = CookVoice.words(video.title + " " + video.channel)
            return wanted.allSatisfy { word in have.contains { $0 == word || (word.count > 3 && $0.hasPrefix(word)) } }
        }
    }

    static func unique(_ videos: [Video]) -> [Video] {
        var seen = Set<String>()
        return videos.filter { seen.insert($0.id).inserted }
    }

    private static let cardinals = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen",
                                    "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"]
    private static let ordinals = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "eleventh", "twelfth",
                                   "thirteenth", "fourteenth", "fifteenth", "sixteenth", "seventeenth", "eighteenth", "nineteenth", "twentieth"]

    /// "3", "number three", "the third one": nil when more than a number was said.
    static func number(in text: String) -> Int? {
        var words = text.lowercased().split { !$0.isLetter && !$0.isNumber }.map(String.init)
        while let first = words.first, words.count > 1, ["play", "the", "number", "video"].contains(first) { words.removeFirst() }
        if words.count == 2, ["one", "video"].contains(words[1]) { words.removeLast() }
        guard words.count == 1, let word = words.first else { return nil }
        if let index = cardinals.firstIndex(of: word) ?? ordinals.firstIndex(of: word) { return index + 1 }
        let digits = word.replacing(/(st|nd|rd|th)$/, with: "")
        return Int(digits).flatMap { (1...99).contains($0) ? $0 : nil }
    }

    /// Which of Siri's phrases got here, for checking them (never the words themselves).
    func asked(_ number: Int?, _ query: String?) { Self.log.notice("asked number \(number ?? 0), \(query == nil ? "no title" : "a title", privacy: .public)") }

    // MARK: Playing

    func play(_ video: Video) -> String {
        Self.log.notice("play \(video.id, privacy: .public)")
        clearFound()
        player.unqueue(video.id)
        player.play(video)
        started += 1
        return "Playing \(Self.spoken(video.title))."
    }

    enum Move: Sendable { case next, previous, pause, resume, list }

    func move(_ move: Move) async throws -> String {
        Self.log.notice("move \(String(describing: move), privacy: .public)")
        switch move {
        case .next:
            player.next()
            started += 1
            return "Next video."
        case .previous:
            player.previous()
            return "Going back."
        case .pause:
            player.pause()
            return "Paused."
        case .resume:
            guard player.playOn() else { throw SiriFailure.other("There's nothing to play. Open YouTube in Lima first.") }
            started += 1
            return "Playing."
        case .list:
            try mayRead()
            let videos = await list()
            _ = try video(1, in: videos)
            listShown += 1
            return Self.read(Array(videos.prefix(5)))
        }
    }

    /// Titles aren't read out on a locked phone, unless the car already shows them.
    private func mayRead() throws {
        guard player.inCar || UIApplication.shared.isProtectedDataAvailable else { throw SiriFailure.other("Unlock your iPhone first, or say a number.") }
    }

    /// "1, Big Buck Bunny. 2, Sintel."
    static func read(_ videos: [Video]) -> String {
        videos.enumerated().map { "\($0.offset + 1), \(spoken($0.element.title))." }.joined(separator: " ")
    }

    /// A title as you'd say it: without emoji, or what follows a bar or a dash.
    static func spoken(_ title: String) -> String {
        let plain = String(title.unicodeScalars.filter { !($0.properties.isEmojiPresentation || $0.properties.generalCategory == .otherSymbol || $0.value == 0xFE0F) })
        var short = plain
        for bar in [" | ", " - ", " – ", " — ", " • ", " ("] {
            if let range = short.range(of: bar), short[..<range.lowerBound].split(separator: " ").count > 1 { short = String(short[..<range.lowerBound]) }
        }
        var words = short.split(separator: " ")
        while words.count > 1, words.joined(separator: " ").count > 70 { words.removeLast() }
        let said = words.joined(separator: " ").trimmingCharacters(in: CharacterSet(charactersIn: " .,:;-"))
        return said.isEmpty ? "a video" : said
    }
}
