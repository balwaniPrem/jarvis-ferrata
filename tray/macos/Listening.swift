// The decisions behind listening, with no microphone and no recognizer in them, so they can be tested on their own
// (native/macos/Tests): when "Jarvis" was said to Jarvis, when the person has finished, whose turn it is, and which
// voice to speak with.
import Foundation

enum Wake {
    /// How the recognizer writes the name. It is told to expect it, but a noisy room still bends it.
    static let names: Set<String> = ["jarvis", "jervis", "jarvys", "jarvus", "jarviss", "javis"]
    /// Words that may come before it when someone is being spoken to.
    static let calls: Set<String> = ["hey", "hi", "hello", "ok", "okay", "oh", "so", "um", "uh", "and", "yo"]

    static func words(_ t: String) -> [String] {
        t.lowercased().replacingOccurrences(of: "\u{2019}", with: "'").split { !($0.isLetter || $0.isNumber || $0 == "'") }.map(String.init)
    }
    static func bare(_ w: String) -> String { w.lowercased().filter { $0.isLetter || $0.isNumber } }

    /// "Jarvis is great" talks about Jarvis; "Jarvis, is it raining?" talks to it.
    static let about: Set<String> = ["is", "was", "has", "had", "does", "did", "and", "or", "will", "would", "itself"]

    /// The words after "Jarvis" when the name opens a sentence ("Jarvis, open Mail", "OK Jarvis stop"); "" when only the
    /// name was said; nil when it was not said to Jarvis ("I told Jarvis about it", "Jarvis's plan").
    static func request(_ text: String) -> String? {
        let parts = text.split(separator: " ").map(String.init)
        // The latest sentence that opens with the name: people talk, then turn to Jarvis without a pause.
        let starts = [0] + parts.indices.dropFirst().filter { i in parts[i - 1].last.map { ".?!".contains($0) } ?? false }
        for from in starts.reversed() { if let r = opening(Array(parts[from...])) { return r } }
        return nil
    }
    private static func opening(_ parts: [String]) -> String? {
        for (i, p) in parts.enumerated() {
            if p.lowercased().contains("'s") || p.contains("\u{2019}s") { return nil }
            if names.contains(bare(p)) {
                let rest = Array(parts[(i + 1)...])
                if let next = rest.first, about.contains(bare(next)), !(p.last.map { ",.!?:".contains($0) } ?? false) { return nil }
                return rest.joined(separator: " ").trimmingCharacters(in: CharacterSet(charactersIn: " ,.!:;"))
            }
            if i >= 2 || !calls.contains(bare(p)) { return nil }
        }
        return nil
    }
}

/// When the person has finished a sentence. Sooner than a fixed wait when the room has gone quiet and the words sound
/// complete, later when they end on a word that is waiting for another.
enum Pause {
    static let hanging: Set<String> = ["and", "or", "but", "to", "the", "a", "an", "of", "for", "with", "in", "on", "at", "my", "from", "that", "then", "um", "uh", "so", "is", "about", "by", "called", "say", "saying", "tell", "please"]
    /// Seconds of quiet that end the sentence.
    static func quiet(after text: String) -> TimeInterval {
        let w = Wake.words(text)
        guard let last = w.last else { return 1.2 }
        if hanging.contains(last) { return 1.4 }
        return w.count <= 1 ? 0.8 : 0.6
    }
    /// The longest wait after the last new word, whatever the room sounds like (music, a fan, other people).
    static let longest: TimeInterval = 1.6

    static func ended(text: String, sinceWords: TimeInterval, sinceSound: TimeInterval) -> Bool {
        guard !text.isEmpty else { return false }
        // The recognizer runs a little behind the voice: never end on silence alone while words may still be coming.
        return (sinceWords >= 0.35 && sinceSound >= quiet(after: text)) || sinceWords >= max(longest, quiet(after: text))
    }
}

/// Whose turn it is while Jarvis waits for its name. Speech not meant for Jarvis is dropped here and goes nowhere: it is
/// not shown, logged or sent.
struct Attention {
    /// After "Jarvis" on its own, or while Jarvis is waiting for an answer: listening without the name.
    private(set) var openUntil: Date?
    /// Jarvis asked something, or is waiting for a yes: an answer needs no name for a while after the question. Later it
    /// does, so people talking near the Mac do not answer for the person.
    private(set) var askedUntil: Date?
    var asked: Bool { askedUntil != nil }
    mutating func ask(_ on: Bool, now: Date) { askedUntil = on ? now.addingTimeInterval(15) : nil }

    enum Heard: Equatable { case nothing, called, request(String) }

    func isOpen(_ now: Date) -> Bool { (askedUntil.map { $0 > now } ?? false) || (openUntil.map { $0 > now } ?? false) }
    mutating func open(for seconds: TimeInterval, now: Date) { openUntil = now.addingTimeInterval(seconds) }
    mutating func close() { openUntil = nil }

    /// What to show while the person is still talking: nil until it is known to be for Jarvis.
    func partial(_ text: String, now: Date) -> String? { Wake.request(text) ?? (isOpen(now) ? text : nil) }

    /// A finished sentence. `overReply`: it was said while Jarvis was speaking, with Jarvis's own words taken off.
    mutating func hear(_ text: String, overReply: Bool, now: Date) -> Heard {
        if let r = Wake.request(text) {
            if r.isEmpty { open(for: 8, now: now); return .called }
            close(); return .request(r)
        }
        // "Stop" said over the reply is for Jarvis even when its own voice covered the name.
        if overReply, ["stop", "stop it", "stop now", "never mind", "nevermind", "cancel", "enough", "quiet"].contains(Wake.words(text).joined(separator: " ")) { return .request("stop") }
        if isOpen(now) { close(); return .request(text) }
        return .nothing
    }
}

/// A voice installed on this Mac, for choosing one.
struct VoiceInfo: Equatable { let id: String; let name: String; let language: String; /** 1 default, 2 enhanced, 3 premium */ let quality: Int }

enum VoicePick {
    /// Sound effects and the old robotic families, which are never the default.
    static func isNovelty(_ v: VoiceInfo) -> Bool {
        let id = v.id.lowercased()
        return id.contains("eloquence") || id.contains("com.apple.speech.synthesis.voice") && v.name != "Daniel" || id.contains("personalvoice")
    }
    /// The best British English voice installed: Premium, then Enhanced, then Daniel, then any British one, then any English one.
    static func best(_ all: [VoiceInfo]) -> VoiceInfo? {
        let usable = all.filter { !isNovelty($0) }
        let british = usable.filter { $0.language == "en-GB" }.sorted { ($0.quality, $1.name) > ($1.quality, $0.name) }
        if let top = british.first, top.quality > 1 { return top }
        if let daniel = british.first(where: { $0.name.hasPrefix("Daniel") }) { return daniel }
        return british.first ?? usable.filter { $0.language.hasPrefix("en-") }.max { $0.quality < $1.quality }
    }
}
