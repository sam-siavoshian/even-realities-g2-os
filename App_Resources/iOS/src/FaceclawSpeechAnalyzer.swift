@preconcurrency import AVFoundation
import CoreMedia
import Foundation
import Speech

/// On-device transcription with SpeechAnalyzer (iOS 26+): SpeechTranscriber,
/// or DictationTranscriber for the languages only that one knows,
/// for continuous capture (Transcribe, Teleprompter, Calculator) and, once its
/// model is installed, push-to-talk: FaceclawSpeech's SFSpeechRecognizer only
/// handles short dictations and gets more words wrong. It takes
/// the same 16 kHz mono PCM16LE the cloud providers get (see
/// app/native/speech-analyzer-stt.ios.ts) and reports JSON events on the main
/// queue through eventHandler:
///
///   {"kind":"status","message":String}
///   {"kind":"ready","locale":String}           audio is accepted from here on
///   {"kind":"transcript","text":String,"final":Bool,
///    "start":Double?,"end":Double?,  the result's audio range
///    "firstWordEnd":Double?,         when its first word ends
///    "speechEnd":Double?,            when its last word ends
///    "language":String,              the one it was heard as, of those asked for
///    "confidence":Double?}           of a final, 0 to 1
///   {"kind":"live","text":String,"final":Bool,"start":Double?,"end":Double?,
///    "words":[{"text":String,"start":Double,"end":Double}]}   of a final
///   {"kind":"finished"}                         after finish(), once the last result is in
///   {"kind":"error","message":String}
///
/// The model works through audio in pieces of about 4 s, or 1 s with
/// .fastResults, which gets more words wrong. So two analyzers hear the same
/// audio: the fast one's text ("live") is shown until the other's settles it.
/// (Transcribers in one analyzer share one setting.) Without the fast one the
/// other's volatile results are reported instead.
///
/// Times are seconds of audio since start. Volatile results (final: false)
/// cover all audio not finalized yet, replacing the previous volatile one;
/// their word times are only as fine as the result's range. A final's first
/// word reaches back into the silence before it, so only word ends are
/// reported.
///
/// DictationTranscriber is quick by itself and settles its text at each pause.
/// Asked for several languages ("es,en"), every one gets a transcriber that
/// hears all of the audio, and the listener keeps the language whose finals come
/// out most confident (app/native/heard-language.ts).
///
/// There is no way to settle SpeechTranscriber's text at a pause: on macOS 26.4 any mid-stream
/// SpeechAnalyzer.finalize(through:) left the next phrase's final as dots,
/// while the model splits its finals at pauses on its own.
/// Called from JavaScript, so on the main thread.
@MainActor
@objc(FaceclawSpeechAnalyzer)
@objcMembers
public class FaceclawSpeechAnalyzer: NSObject {
    public var eventHandler: ((String) -> Void)?
    // An AnalyzerEngine, typed loosely so the class itself loads before iOS 26.
    private var engine: AnyObject?

    /// Whether this device can transcribe with SpeechTranscriber (iOS 26 and supported hardware).
    public static func isSupported() -> Bool {
        if #available(iOS 26.0, *) { return SpeechTranscriber.isAvailable }
        return false
    }

    /// The languages (ISO 639-1 codes) this device can transcribe, once loadLanguages has asked.
    public private(set) static var languages: [String] = []

    /// Ask the system which languages it can transcribe; `languages` has them from the completion on.
    public static func loadLanguages(completion: @escaping () -> Void) {
        guard #available(iOS 26.0, *), isSupported() else { return completion() }
        Task { @MainActor in
            languages = await AnalyzerEngine.languages()
            completion()
        }
    }

    /// Whether the model for the language last given to checkModel is on the device.
    public private(set) static var isModelInstalled = false

    static func modelInstalled() { isModelInstalled = true }

    /// Find out whether the language's model is installed, and with `install` download it if it isn't.
    public static func checkModel(language: String, install: Bool) {
        guard #available(iOS 26.0, *), isSupported() else { return }
        Task { @MainActor in
            isModelInstalled = false
            guard let hearing = await AnalyzerEngine.hearing(language) else { return }
            // Best effort: dictation keeps the older recognizer until this succeeds.
            do {
                if let request = try await AnalyzerEngine.installationRequest(for: [hearing]) {
                    guard install else { return }
                    try await request.downloadAndInstall()
                }
                isModelInstalled = true
            } catch {}
        }
    }

    /// `language` is a locale identifier ("en", "en-US"), several of them to
    /// tell apart ("es,en"), or "" for the device's preferred language.
    public func start(language: String) {
        cancel()
        guard #available(iOS 26.0, *) else {
            emit(["kind": "error", "message": "On-device transcription needs iOS 26 or later."])
            return
        }
        let engine = AnalyzerEngine { [weak self] event in self?.emit(event) }
        self.engine = engine
        engine.start(language: language)
    }

    /// 16 kHz mono PCM16LE; ignored until "ready".
    public func acceptPcm(_ pcm: Data) {
        if #available(iOS 26.0, *) { (engine as? AnalyzerEngine)?.accept(pcm) }
    }

    /// End of audio: finalize the rest, then report "finished".
    public func finish() {
        if #available(iOS 26.0, *) { (engine as? AnalyzerEngine)?.finish() }
    }

    /// Abandon the session without further events.
    public func cancel() {
        if #available(iOS 26.0, *) { (engine as? AnalyzerEngine)?.cancel() }
        engine = nil
    }

    private func emit(_ event: [String: Any]) {
        // JSONSerialization raises (not throws) on NaN and other invalid values.
        guard JSONSerialization.isValidJSONObject(event),
              let data = try? JSONSerialization.data(withJSONObject: event),
              let json = String(data: data, encoding: .utf8) else { return }
        eventHandler?(json)
    }
}

@available(iOS 26.0, *)
@MainActor
private final class AnalyzerEngine {
    private static let sampleRate = 16000.0
    private let emit: ([String: Any]) -> Void
    private let pcmFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: AnalyzerEngine.sampleRate, channels: 1, interleaved: true)!
    /// A language, as asked for, and the transcriber that knows it.
    struct Hearing {
        let language: String
        let locale: Locale
        let dictation: Bool
    }
    /// What the two kinds of transcriber have in common in their results.
    private struct Heard {
        let text: AttributedString
        let range: CMTimeRange
        let isFinal: Bool
    }
    /// One analyzer with its transcriber and the audio going into it.
    private struct Lane {
        let analyzer: SpeechAnalyzer
        let input: AsyncStream<AnalyzerInput>.Continuation
        let results: Task<Void, Never>

        func cancel() {
            input.finish()
            results.cancel()
            Task { await analyzer.cancelAndFinishNow() }
        }
    }
    private var accurate: [Lane] = []
    // Nil where a second analyzer can't run.
    private var live: Lane?
    private var analyzerFormat: AVAudioFormat?
    // Nil when the analyzer takes the input format as it is.
    private var converter: AVAudioConverter?
    private var ready = false
    private var finishing = false
    private var closed = false
    private var setup: Task<Void, Never>?
    // Accurate transcribers with results still to come.
    private var collecting = 0

    init(emit: @escaping ([String: Any]) -> Void) { self.emit = emit }

    func start(language: String) {
        setup = Task { [weak self] in await self?.prepare(language: language) }
    }

    /// Events stop once the session is cancelled, even from work still winding down.
    private func send(_ event: [String: Any]) {
        if !closed { emit(event) }
    }

    private static func identifier(for language: String) -> String {
        let preferred = Locale.preferredLanguages
        if language.isEmpty { return preferred.first ?? "en-US" }
        let asked = Locale.Language(identifier: language)
        if asked.region != nil { return language }
        // A bare "en" would give whichever English the system lists first.
        return preferred.first { Locale.Language(identifier: $0).languageCode == asked.languageCode } ?? asked.maximalIdentifier
    }

    /// The transcriber for a language, or nil when this device has none.
    static func hearing(_ language: String, dictation: Bool = false) async -> Hearing? {
        let locale = Locale(identifier: identifier(for: language))
        if !dictation, let known = await SpeechTranscriber.supportedLocale(equivalentTo: locale) {
            return Hearing(language: language, locale: known, dictation: false)
        }
        if let known = await DictationTranscriber.supportedLocale(equivalentTo: locale) {
            return Hearing(language: language, locale: known, dictation: true)
        }
        return dictation ? await hearing(language) : nil
    }

    static func languages() async -> [String] {
        let locales = await SpeechTranscriber.supportedLocales + DictationTranscriber.supportedLocales
        return Set(locales.compactMap { $0.language.languageCode?.identifier(.alpha2) }).sorted()
    }

    private static func transcriber(_ locale: Locale, fast: Bool) -> SpeechTranscriber {
        SpeechTranscriber(locale: locale, transcriptionOptions: [],
                          reportingOptions: fast ? [.volatileResults, .fastResults] : [.volatileResults],
                          attributeOptions: [.audioTimeRange, .transcriptionConfidence])
    }

    private static func dictationTranscriber(_ locale: Locale) -> DictationTranscriber {
        DictationTranscriber(locale: locale, contentHints: [], transcriptionOptions: [.punctuation],
                             reportingOptions: [.volatileResults, .frequentFinalization],
                             attributeOptions: [.audioTimeRange, .transcriptionConfidence])
    }

    private static func modules(for hearing: Hearing) -> [any SpeechModule] {
        hearing.dictation ? [dictationTranscriber(hearing.locale)]
            : [transcriber(hearing.locale, fast: false), transcriber(hearing.locale, fast: true)]
    }

    /// The download the languages' models still need, or nil when they are installed.
    static func installationRequest(for hearings: [Hearing]) async throws -> AssetInstallationRequest? {
        // Keep the models installed between sessions (best effort). An app may
        // hold only a few, so ones from languages used before make room.
        let wanted = hearings.map(\.locale)
        var reserved = await AssetInventory.reservedLocales
        for locale in wanted where !reserved.contains(locale) {
            while reserved.count >= AssetInventory.maximumReservedLocales, let old = reserved.firstIndex(where: { !wanted.contains($0) }) {
                await AssetInventory.release(reservedLocale: reserved.remove(at: old))
            }
            if (try? await AssetInventory.reserve(locale: locale)) != nil { reserved.append(locale) }
        }
        return try await AssetInventory.assetInstallationRequest(supporting: hearings.flatMap(modules(for:)))
    }

    private func prepare(language: String) async {
        let asked = language.split(separator: ",").map(String.init)
        var hearings: [Hearing] = []
        for one in asked.isEmpty ? [""] : asked {
            // Of several languages, all with the transcriber that settles its text at pauses.
            guard let hearing = await Self.hearing(one, dictation: asked.count > 1) else {
                fail("This iPhone can't transcribe \(Locale.current.localizedString(forLanguageCode: Locale.Language(identifier: Self.identifier(for: one)).languageCode?.identifier ?? one) ?? one).")
                return
            }
            hearings.append(hearing)
        }
        if closed { return }
        do {
            if let request = try await Self.installationRequest(for: hearings) {
                if closed { return }
                try await download(request)
            }
            if closed { return }
            FaceclawSpeechAnalyzer.modelInstalled()
            guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: hearings.flatMap(Self.modules(for:))) else {
                fail("On-device transcription has no usable audio format.")
                return
            }
            if closed { return }
            if format != pcmFormat {
                guard let converter = AVAudioConverter(from: pcmFormat, to: format) else {
                    fail("On-device transcription can't convert the microphone audio.")
                    return
                }
                self.converter = converter
            }
            analyzerFormat = format
            collecting = hearings.count
            for hearing in hearings {
                let lane = try await open(hearing, format)
                if closed { return lane.cancel() }
                accurate.append(lane)
            }
            if let only = hearings.first, hearings.count == 1, !only.dictation {
                let fast = Self.transcriber(only.locale, fast: true)
                let live = try? await open(fast, format) { [weak self] in await self?.collectLive(fast) }
                if closed { live?.cancel(); return }
                self.live = live
            }
            ready = true
            send(["kind": "ready", "locale": hearings.map(\.locale.identifier).joined(separator: ",")])
            if finishing { await finishAnalysis() }
        } catch {
            fail("On-device transcription: \(error.localizedDescription)")
        }
    }

    private func open(_ hearing: Hearing, _ format: AVAudioFormat) async throws -> Lane {
        if hearing.dictation {
            let transcriber = Self.dictationTranscriber(hearing.locale)
            return try await open(transcriber, format) { [weak self] in
                await self?.collect(hearing.language, transcriber.results) { Heard(text: $0.text, range: $0.range, isFinal: $0.isFinal) }
            }
        }
        let transcriber = Self.transcriber(hearing.locale, fast: false)
        return try await open(transcriber, format) { [weak self] in
            await self?.collect(hearing.language, transcriber.results) { Heard(text: $0.text, range: $0.range, isFinal: $0.isFinal) }
        }
    }

    private func open(_ transcriber: any SpeechModule, _ format: AVAudioFormat,
                      collect: @escaping @MainActor () async -> Void) async throws -> Lane {
        // Lingering: the next dictation starts without loading the model again.
        let analyzer = SpeechAnalyzer(modules: [transcriber], options: .init(priority: .userInitiated, modelRetention: .lingering))
        let (stream, input) = AsyncStream<AnalyzerInput>.makeStream()
        try await analyzer.prepareToAnalyze(in: format)
        try await analyzer.start(inputSequence: stream)
        return Lane(analyzer: analyzer, input: input, results: Task { await collect() })
    }

    /// Fetch the languages' models, reporting progress while it downloads.
    private func download(_ request: AssetInstallationRequest) async throws {
        let progress = request.progress
        let reporter = Task { [weak self] in
            while !Task.isCancelled {
                let percent = Int((progress.fractionCompleted * 100).rounded())
                self?.send(["kind": "status", "message": "Downloading speech model… \(percent)%"])
                try? await Task.sleep(nanoseconds: 1_000_000_000)
            }
        }
        defer { reporter.cancel() }
        try await request.downloadAndInstall()
    }

    func accept(_ pcm: Data) {
        guard ready, !finishing, !closed, let analyzerFormat else { return }
        let frames = AVAudioFrameCount(pcm.count / 2)
        guard frames > 0, let buffer = AVAudioPCMBuffer(pcmFormat: pcmFormat, frameCapacity: frames),
              let channel = buffer.int16ChannelData else { return }
        buffer.frameLength = frames
        pcm.withUnsafeBytes { raw in
            if let base = raw.baseAddress { memcpy(channel[0], base, Int(frames) * 2) }
        }
        guard let converter else { return feed(buffer) }
        let capacity = AVAudioFrameCount((Double(frames) * analyzerFormat.sampleRate / AnalyzerEngine.sampleRate).rounded(.up)) + 32
        guard let converted = AVAudioPCMBuffer(pcmFormat: analyzerFormat, frameCapacity: capacity) else { return }
        var consumed = false
        var error: NSError?
        // noDataNow, not endOfStream: the converter keeps its resampling state for the next chunk.
        converter.convert(to: converted, error: &error) { _, status in
            if consumed {
                status.pointee = .noDataNow
                return nil
            }
            consumed = true
            status.pointee = .haveData
            return buffer
        }
        if error == nil && converted.frameLength > 0 { feed(converted) }
    }

    private func feed(_ buffer: AVAudioPCMBuffer) {
        for lane in accurate { lane.input.yield(AnalyzerInput(buffer: buffer)) }
        live?.input.yield(AnalyzerInput(buffer: buffer))
    }

    func finish() {
        guard !finishing, !closed else { return }
        finishing = true
        // Before "ready", prepare() finishes once the analyzer is running.
        if ready { Task { await finishAnalysis() } }
    }

    private func finishAnalysis() async {
        live?.cancel()
        live = nil
        for lane in accurate { lane.input.finish() }
        do {
            for lane in accurate { try await lane.analyzer.finalizeAndFinishThroughEndOfInput() }
        } catch {
            fail("On-device transcription: \(error.localizedDescription)")
        }
        // collect() reports "finished" once the results sequence ends.
    }

    func cancel() {
        guard !closed else { return }
        closed = true
        setup?.cancel()
        accurate.forEach { $0.cancel() }
        live?.cancel()
        accurate = []
        live = nil
    }

    private func collect<Results: AsyncSequence>(_ language: String, _ results: Results,
                                                 heard: (Results.Element) -> Heard) async {
        do {
            for try await result in results {
                if closed { return }
                let result = heard(result)
                // Live text already covers what isn't settled, and is ahead.
                if result.isFinal || live == nil { send(event(for: result, language)) }
            }
            collecting -= 1
            if collecting == 0 { send(["kind": "finished"]) }
        } catch {
            fail("On-device transcription: \(error.localizedDescription)")
        }
    }

    private func collectLive(_ transcriber: SpeechTranscriber) async {
        // Best effort: when it fails, the accurate transcriber's volatile results take over.
        do {
            for try await result in transcriber.results {
                if closed || finishing { return }
                send(liveEvent(for: result))
            }
        } catch {}
        live = nil
    }

    private func liveEvent(for result: SpeechTranscriber.Result) -> [String: Any] {
        let text = result.text
        // Only a final's words have times of their own.
        let words: [[String: Any]] = !result.isFinal ? [] : text.runs.compactMap { run in
            let word = String(text[run.range].characters).trimmingCharacters(in: .whitespacesAndNewlines)
            guard !word.isEmpty, let range = run.audioTimeRange, let start = finite(range.start), let end = finite(range.end) else { return nil }
            return ["text": word, "start": start, "end": end]
        }
        return [
            "kind": "live",
            "text": String(text.characters),
            "final": result.isFinal,
            "start": finite(result.range.start) ?? NSNull(),
            "end": finite(result.range.end) ?? NSNull(),
            "words": words,
        ]
    }

    private func event(for result: Heard, _ language: String) -> [String: Any] {
        let text = result.text
        var firstWordEnd: Double?
        var speechEnd: Double?
        var confidences: [Double] = []
        for run in text.runs {
            guard let range = run.audioTimeRange,
                  !String(text[run.range].characters).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { continue }
            speechEnd = finite(range.end) ?? speechEnd
            firstWordEnd = firstWordEnd ?? speechEnd
            if let confidence = run.transcriptionConfidence, confidence.isFinite { confidences.append(confidence) }
        }
        return [
            "kind": "transcript",
            "text": String(text.characters),
            "final": result.isFinal,
            "start": finite(result.range.start) ?? NSNull(),
            "end": finite(result.range.end) ?? NSNull(),
            "firstWordEnd": firstWordEnd ?? NSNull(),
            "speechEnd": speechEnd ?? NSNull(),
            "language": language,
            "confidence": confidences.isEmpty ? NSNull() : confidences.reduce(0, +) / Double(confidences.count),
        ]
    }

    private func finite(_ time: CMTime) -> Double? {
        let seconds = time.seconds
        return seconds.isFinite ? seconds : nil
    }

    private func fail(_ message: String) {
        guard !closed else { return }
        emit(["kind": "error", "message": message])
        cancel()
    }
}
