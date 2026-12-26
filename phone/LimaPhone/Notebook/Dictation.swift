import AVFoundation
import Foundation
import Observation
import Speech

/// Dictation into a note, recognized on this iPhone only. On iOS 26 and later
/// it's SpeechAnalyzer's SpeechTranscriber, which runs on the device (its model
/// comes from Apple once per language, as the keyboard's does); on iOS 18 to 25
/// it's SFSpeechRecognizer with `requiresOnDeviceRecognition`. When neither can
/// do the language on the device, Lima says so; it never falls back to a server.
/// No audio or text leaves the phone.
protocol DictationEngine: AnyObject, Sendable {
    /// Starts listening. The stream gives the whole transcript so far, each time
    /// it changes, and ends after `stop()` once the last words are in.
    func start(locale: Locale) async throws -> AsyncThrowingStream<String, any Error>
    /// Stops listening; the stream ends with the final transcript.
    func stop()
    /// Stops at once, without the final transcript.
    func cancel()
}

enum DictationError: LocalizedError, Equatable {
    case microphoneNotAllowed
    case speechNotAllowed
    case notOnDevice(language: String)
    case failed(String)

    var errorDescription: String? {
        switch self {
        case .microphoneNotAllowed: "Lima can't use the microphone. Allow it in Settings › Apps › Lima."
        case .speechNotAllowed: "Lima can't use speech recognition. Allow it in Settings › Apps › Lima."
        case .notOnDevice(let language): "Dictation in \(language) can't run on this iPhone, and Lima doesn't send your voice anywhere else."
        case .failed(let message): message
        }
    }

    static func language(_ locale: Locale) -> String {
        Locale.current.localizedString(forIdentifier: locale.identifier) ?? locale.identifier
    }
}

/// One dictation: what you've said so far, shown live, and at the end the
/// transcript cleaned by DictationCleaner.
@Observable
@MainActor
final class Dictation {
    enum State: Equatable {
        case idle
        case starting
        case listening
        case finishing
        case failed(String)
    }

    private(set) var state: State = .idle
    /// The transcript so far, as recognized.
    private(set) var live = ""
    @ObservationIgnored private let makeEngine: @MainActor () -> any DictationEngine
    @ObservationIgnored private var engine: (any DictationEngine)?
    @ObservationIgnored private var listening: Task<Void, Never>?
    @ObservationIgnored private var finished: ((String) -> Void)?

    init(engine: @escaping @MainActor () -> any DictationEngine = Dictation.systemEngine) {
        self.makeEngine = engine
    }

    var isActive: Bool { state == .starting || state == .listening || state == .finishing }

    /// The engine for this phone. A DEBUG build plays `LIMA_DICTATION_SCRIPT`
    /// instead of listening, for the UI tests (the Simulator has no voice).
    static func systemEngine() -> any DictationEngine {
        #if DEBUG
        if let script = ProcessInfo.processInfo.environment["LIMA_DICTATION_SCRIPT"] { return ScriptedDictation(script) }
        #endif
        if #available(iOS 26, *) { return AnalyzerDictation() }
        return RecognizerDictation()
    }

    /// Listens until `finish()`; then `done` gets the raw transcript (empty if nothing was heard).
    func start(locale: Locale = .current, done: @escaping (String) -> Void) {
        guard !isActive else { return }
        let engine = makeEngine()
        self.engine = engine
        finished = done
        live = ""
        state = .starting
        listening = Task { [weak self] in
            do {
                let stream = try await engine.start(locale: locale)
                if self?.state == .starting { self?.state = .listening }
                for try await text in stream { self?.live = text }
                self?.complete()
            } catch {
                self?.fail(error)
            }
        }
    }

    /// Stops listening and hands over what was said.
    func finish() {
        guard state == .listening || state == .starting else { return }
        state = .finishing
        engine?.stop()
    }

    /// Stops without keeping anything.
    func cancel() {
        engine?.cancel()
        listening?.cancel()
        finished = nil
        engine = nil
        live = ""
        state = .idle
    }

    func dismissError() { if case .failed = state { state = .idle } }

    private func complete() {
        let text = live.trimmingCharacters(in: .whitespacesAndNewlines)
        let done = finished
        finished = nil
        engine = nil
        state = .idle
        live = ""
        done?(text)
    }

    private func fail(_ error: any Error) {
        engine?.cancel()
        engine = nil
        // What was heard before it failed still counts.
        if !live.isEmpty, finished != nil { complete(); return }
        finished = nil
        state = .failed((error as? LocalizedError)?.errorDescription ?? error.localizedDescription)
    }
}

// MARK: Permissions and audio

enum DictationAudio {
    static func microphone() async -> Bool {
        if #available(iOS 17, *) { return await AVAudioApplication.requestRecordPermission() }
        return await withCheckedContinuation { done in AVAudioSession.sharedInstance().requestRecordPermission { done.resume(returning: $0) } }
    }

    static func speech() async -> Bool {
        switch SFSpeechRecognizer.authorizationStatus() {
        case .authorized: return true
        case .denied, .restricted: return false
        default: return await withCheckedContinuation { done in SFSpeechRecognizer.requestAuthorization { done.resume(returning: $0 == .authorized) } }
        }
    }

    static func activate() throws {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.record, mode: .measurement, options: [.duckOthers])
        try session.setActive(true, options: .notifyOthersOnDeactivation)
    }

    static func deactivate() {
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    /// The microphone's buffers to `handle`, on the audio thread.
    static func tap(_ engine: AVAudioEngine, _ handle: @escaping @Sendable (AVAudioPCMBuffer) -> Void) throws -> AVAudioFormat {
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else { throw DictationError.failed("This iPhone has no microphone Lima can use.") }
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 2048, format: format) { buffer, _ in handle(buffer) }
        engine.prepare()
        try engine.start()
        return format
    }

    static func untap(_ engine: AVAudioEngine) {
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        deactivate()
    }
}

// MARK: iOS 18 to 25: SFSpeechRecognizer on the device

final class RecognizerDictation: DictationEngine, @unchecked Sendable {
    private let audio = AVAudioEngine()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private let lock = NSLock()

    func start(locale: Locale) async throws -> AsyncThrowingStream<String, any Error> {
        guard await DictationAudio.microphone() else { throw DictationError.microphoneNotAllowed }
        guard await DictationAudio.speech() else { throw DictationError.speechNotAllowed }
        guard let recognizer = SFSpeechRecognizer(locale: locale), recognizer.supportsOnDeviceRecognition else {
            throw DictationError.notOnDevice(language: DictationError.language(locale))
        }
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = true
        request.addsPunctuation = true
        request.taskHint = .dictation
        self.request = request
        try DictationAudio.activate()
        nonisolated(unsafe) let feed = request
        _ = try DictationAudio.tap(audio) { buffer in feed.append(buffer) }
        let (stream, continuation) = AsyncThrowingStream<String, any Error>.makeStream()
        let heard = Heard()
        task = recognizer.recognitionTask(with: request) { result, error in
            if let result {
                heard.text = result.bestTranscription.formattedString
                continuation.yield(heard.text)
                if result.isFinal { continuation.finish() }
            } else if let error {
                // "No speech detected" and the like after you stop: what was heard stands.
                if heard.text.isEmpty, (error as NSError).code != 1110, (error as NSError).code != 301 {
                    continuation.finish(throwing: DictationError.failed(error.localizedDescription))
                } else {
                    continuation.finish()
                }
            }
        }
        return stream
    }

    func stop() {
        DictationAudio.untap(audio)
        request?.endAudio()
    }

    func cancel() {
        DictationAudio.untap(audio)
        task?.cancel()
        request = nil
        task = nil
    }
}

private final class Heard: @unchecked Sendable {
    var text = ""
}

// MARK: iOS 26 and later: SpeechAnalyzer

@available(iOS 26, *)
final class AnalyzerDictation: DictationEngine, @unchecked Sendable {
    private let audio = AVAudioEngine()
    private var analyzer: SpeechAnalyzer?
    private var input: AsyncStream<AnalyzerInput>.Continuation?
    private var results: Task<Void, Never>?

    func start(locale: Locale) async throws -> AsyncThrowingStream<String, any Error> {
        guard await DictationAudio.microphone() else { throw DictationError.microphoneNotAllowed }
        guard SpeechTranscriber.isAvailable, let supported = await SpeechTranscriber.supportedLocale(equivalentTo: locale) else {
            throw DictationError.notOnDevice(language: DictationError.language(locale))
        }
        let transcriber = SpeechTranscriber(locale: supported, transcriptionOptions: [], reportingOptions: [.volatileResults], attributeOptions: [])
        // The language's model, from Apple once, kept on the phone. Your voice isn't sent.
        if let install = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
            try await install.downloadAndInstall()
        }
        guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else {
            throw DictationError.notOnDevice(language: DictationError.language(locale))
        }
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        self.analyzer = analyzer
        let (inputs, feed) = AsyncStream<AnalyzerInput>.makeStream()
        input = feed
        try DictationAudio.activate()
        let convert = Converter(to: format)
        _ = try DictationAudio.tap(audio) { buffer in
            if let converted = convert.convert(buffer) { feed.yield(AnalyzerInput(buffer: converted)) }
        }
        try await analyzer.start(inputSequence: inputs)

        let (stream, continuation) = AsyncThrowingStream<String, any Error>.makeStream()
        results = Task {
            var settled = ""
            func joined(_ a: String, _ b: String) -> String {
                a.isEmpty ? b : b.isEmpty ? a : a.hasSuffix(" ") || b.hasPrefix(" ") ? a + b : a + " " + b
            }
            do {
                for try await result in transcriber.results {
                    let text = String(result.text.characters).trimmingCharacters(in: .whitespaces)
                    if result.isFinal {
                        settled = joined(settled, text)
                        continuation.yield(settled)
                    } else {
                        continuation.yield(joined(settled, text))
                    }
                }
                continuation.finish()
            } catch {
                continuation.finish(throwing: DictationError.failed(error.localizedDescription))
            }
        }
        return stream
    }

    func stop() {
        DictationAudio.untap(audio)
        input?.finish()
        nonisolated(unsafe) let analyzer = analyzer
        Task { try? await analyzer?.finalizeAndFinishThroughEndOfInput() }
    }

    func cancel() {
        DictationAudio.untap(audio)
        input?.finish()
        results?.cancel()
        nonisolated(unsafe) let analyzer = analyzer
        Task { await analyzer?.cancelAndFinishNow() }
    }
}

/// The microphone's buffers in the format the analyzer wants.
private final class Converter: @unchecked Sendable {
    private let format: AVAudioFormat
    private var converter: AVAudioConverter?

    init(to format: AVAudioFormat) { self.format = format }

    func convert(_ buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        if buffer.format == format { return buffer }
        if converter == nil || converter?.inputFormat != buffer.format { converter = AVAudioConverter(from: buffer.format, to: format) }
        guard let converter else { return nil }
        let capacity = AVAudioFrameCount((Double(buffer.frameLength) * format.sampleRate / buffer.format.sampleRate).rounded(.up)) + 16
        guard let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return nil }
        nonisolated(unsafe) var given = false
        var error: NSError?
        converter.convert(to: out, error: &error) { _, status in
            if given { status.pointee = .noDataNow; return nil }
            given = true
            status.pointee = .haveData
            return buffer
        }
        return error == nil && out.frameLength > 0 ? out : nil
    }
}

// MARK: For the UI tests

#if DEBUG
/// Says `script` word by word, as if you were speaking, then waits for Done.
final class ScriptedDictation: DictationEngine, @unchecked Sendable {
    private let script: String
    private var continuation: AsyncThrowingStream<String, any Error>.Continuation?
    private var playing: Task<Void, Never>?

    init(_ script: String) { self.script = script }

    func start(locale: Locale) async throws -> AsyncThrowingStream<String, any Error> {
        let (stream, continuation) = AsyncThrowingStream<String, any Error>.makeStream()
        self.continuation = continuation
        let words = script.split(separator: " ").map(String.init)
        playing = Task {
            var said: [String] = []
            for word in words {
                try? await Task.sleep(for: .milliseconds(120))
                if Task.isCancelled { return }
                said.append(word)
                continuation.yield(said.joined(separator: " "))
            }
        }
        return stream
    }

    func stop() {
        let continuation = continuation
        let script = script
        Task { [playing] in
            await playing?.value
            continuation?.yield(script)
            continuation?.finish()
        }
    }

    func cancel() {
        playing?.cancel()
        continuation?.finish()
    }
}
#endif
