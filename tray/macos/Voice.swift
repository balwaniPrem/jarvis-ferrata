// Voice for Jarvis on this Mac: a session that keeps listening while it is on (full duplex), speaks replies with the
// Mac's own voice, and stops talking the moment the person talks over it (barge-in). Recognition and speech both run
// on the device; nothing leaves the Mac. The AI chosen in setup does the understanding and the acting.
//
// The microphone runs with the system's voice processing (echo cancellation), so Jarvis does not hear itself.
import AppKit
import AVFoundation
import Speech

/// The microphone for speech recognition. Whatever the device gives (several channels, voice processing, any rate),
/// every buffer is converted to mono Float32 before it reaches the recognizer. While it runs it logs the level once a
/// second (a number, never sound), says when no sound arrives, and falls back from voice processing when that input
/// stays silent. A recording can be sent through the same converter (checks only).
final class MicInput {
    static let deniedMessage = "The microphone is not allowed for Jarvis. Open System Settings, Privacy & Security, Microphone, and turn on Jarvis."
    static let noSoundMessage = "I can't hear the microphone: check that Jarvis is allowed in Microphone settings and the right input is chosen in Sound settings."

    /// Ask for the Microphone the first time; nil when allowed, else what to do.
    static func permission(_ done: @escaping (String?) -> Void) {
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized: done(nil)
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .audio) { ok in
                DispatchQueue.main.async { appLog("microphone permission asked granted=\(ok)"); done(ok ? nil : MicInput.deniedMessage) }
            }
        default: appLog("microphone permission denied or restricted"); done(MicInput.deniedMessage)
        }
    }

    private var engine = AVAudioEngine()
    private var converters: [String: AVAudioConverter] = [:]
    private let lock = NSLock()
    private(set) var running = false
    private(set) var voiceProcessing = false
    private var wantEchoCancel = true
    private var label = "session"
    private var timer: Timer?
    // Levels, written from the audio thread under the lock.
    private var peak: Float = 0
    private var everSound = false
    private var silentSince = Date()
    private var startedAt = Date()
    private var warnedNoSound = false
    /// The loudest recent sample that sounded like a voice, for "I hear sound but no words yet".
    private(set) var lastVoiceAt: Date?

    /// Mono Float32 buffers for the recognizer.
    var onBuffer: ((AVAudioPCMBuffer) -> Void)?
    /// Something to tell the person (no sound at all).
    var onHint: ((String) -> Void)?

    func start(echoCancel: Bool, label: String) -> String? {
        self.label = label
        wantEchoCancel = echoCancel
        if let problem = open(echoCancel: echoCancel) { return problem }
        startedAt = Date(); silentSince = Date(); everSound = false; warnedNoSound = false; lastVoiceAt = nil
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in self?.tick() }
        return nil
    }

    private func open(echoCancel: Bool) -> String? {
        engine = AVAudioEngine()
        let input = engine.inputNode
        if echoCancel {
            try? input.setVoiceProcessingEnabled(true)
            // Listening should not make the person's music or call quieter than it must.
            if #available(macOS 14.0, *) { input.voiceProcessingOtherAudioDuckingConfiguration = .init(enableAdvancedDucking: false, duckingLevel: .min) }
        }
        voiceProcessing = echoCancel && input.isVoiceProcessingEnabled
        let inFormat = input.outputFormat(forBus: 0)
        guard inFormat.sampleRate > 0, inFormat.channelCount > 0 else {
            appLog("mic \(label): no input format (rate \(inFormat.sampleRate), channels \(inFormat.channelCount))")
            return "The microphone gave no sound. Check the input chosen in System Settings, Sound."
        }
        appLog("mic \(label): input \(inFormat.channelCount) ch \(Int(inFormat.sampleRate)) Hz \(inFormat.commonFormat == .pcmFormatFloat32 ? "float32" : "format \(inFormat.commonFormat.rawValue)")\(inFormat.isInterleaved ? " interleaved" : ""), voice processing \(voiceProcessing ? "on" : "off"); recognizer gets mono float32")
        input.installTap(onBus: 0, bufferSize: 4096, format: inFormat) { [weak self] buf, _ in self?.handle(buf) }
        engine.prepare()
        do { try engine.start() } catch {
            input.removeTap(onBus: 0)
            appLog("mic \(label): could not start (\((error as NSError).code))")
            return "The microphone could not be opened. Check that Jarvis is allowed in System Settings, Privacy & Security, Microphone."
        }
        running = true
        return nil
    }

    func stop() {
        timer?.invalidate(); timer = nil
        guard running else { return }
        running = false
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        appLog("mic \(label): stopped")
    }

    /// Any buffer, in any format, as mono Float32 at its own rate.
    func mono(_ buf: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        let f = buf.format
        if f.channelCount == 1 && f.commonFormat == .pcmFormatFloat32 && !f.isInterleaved { return buf }
        guard let out = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: f.sampleRate, channels: 1, interleaved: false) else { return nil }
        let key = "\(f.commonFormat.rawValue)-\(f.sampleRate)-\(f.channelCount)-\(f.isInterleaved)"
        lock.lock()
        var conv = converters[key]
        if conv == nil, let c = AVAudioConverter(from: f, to: out) {
            // Several channels become one by taking the first. With voice processing the input comes as several channels
            // (nine on a MacBook Pro) and only the first carries the processed voice: averaging them buries it near zero.
            // Without it, the first channel of a microphone array is a working microphone on its own.
            if f.channelCount > 1 { c.channelMap = [0] }
            converters[key] = c; conv = c
        }
        lock.unlock()
        guard let c = conv, let o = AVAudioPCMBuffer(pcmFormat: out, frameCapacity: buf.frameLength + 32) else { return nil }
        var given = false
        var err: NSError?
        c.convert(to: o, error: &err) { _, status in
            if given { status.pointee = .noDataNow; return nil }
            given = true; status.pointee = .haveData; return buf
        }
        return err == nil && o.frameLength > 0 ? o : nil
    }

    /// Send a buffer through the converter and on to the recognizer, measuring it on the way.
    func handle(_ buf: AVAudioPCMBuffer) {
        guard let m = mono(buf), let ch = m.floatChannelData else { return }
        var p: Float = 0
        for i in 0..<Int(m.frameLength) { p = max(p, abs(ch[0][i])) }
        lock.lock()
        peak = max(peak, p)
        if p > 0.0002 { everSound = true; silentSince = Date() }
        if p > 0.02 { lastVoiceAt = Date() }
        lock.unlock()
        onBuffer?(m)
    }

    private func tick() {
        lock.lock(); let p = peak; peak = 0; let sound = everSound; let quiet = Date().timeIntervalSince(silentSince); lock.unlock()
        appLog(String(format: "mic level %@ peak=%.4f", label, p))
        // Voice processing that delivers only silence on this device: listen without it (our own-voice filter stays).
        if voiceProcessing && !sound && quiet >= 2 {
            appLog("mic \(label): silent for 2 s with voice processing; listening without it")
            stop()
            if open(echoCancel: false) == nil {
                silentSince = Date(); startedAt = Date()
                timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in self?.tick() }
            }
            return
        }
        if !sound && Date().timeIntervalSince(startedAt) >= 3 && !warnedNoSound {
            warnedNoSound = true
            appLog("mic \(label): no sound after 3 s")
            onHint?(MicInput.noSoundMessage)
        }
    }

    /// Checks only: a recording through the same converter and on to the recognizer, at about real time.
    func inject(_ path: String, done: @escaping () -> Void) {
        DispatchQueue.global().async { [weak self] in
            guard let self = self, let file = try? AVAudioFile(forReading: URL(fileURLWithPath: path)) else { appLog("inject: cannot read the file"); DispatchQueue.main.async(execute: done); return }
            let chunk: AVAudioFrameCount = 4096
            var n = 0
            appLog("inject: \(file.processingFormat.channelCount) ch \(Int(file.processingFormat.sampleRate)) Hz through the converter")
            while let buf = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: chunk), (try? file.read(into: buf, frameCount: chunk)) != nil, buf.frameLength > 0 {
                self.handle(buf); n += 1
                usleep(UInt32(Double(buf.frameLength) / file.processingFormat.sampleRate * 1_000_000))
            }
            appLog("inject: \(n) buffers sent")
            DispatchQueue.main.async(execute: done)
        }
    }
}

final class VoiceSession: NSObject, AVSpeechSynthesizerDelegate {
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var recognizer: SFSpeechRecognizer?
    private var lastPartial = ""
    private var generation = 0
    private var silence: Timer?
    private let synth = AVSpeechSynthesizer()
    private(set) var on = false
    private(set) var micOn = false
    /// What is being said aloud now, so a partial that only echoes it is not taken for the person.
    private var speakingText = ""

    var onUtterance: ((String) -> Void)?
    var onPartial: ((String) -> Void)?
    var onBargeIn: (() -> Void)?
    var onSpeaking: ((Bool) -> Void)?

    override init() {
        super.init()
        synth.delegate = self
    }

    var speaking: Bool { synth.isSpeaking }

    /// Start the session. With `mic` false (checks only) it listens to recordings handed to `feed`, not the microphone.
    let mic = MicInput()
    var onHint: ((String) -> Void)?
    private var hintTimer: Timer?
    private var lastWordsAt = Date()
    private var hintedNoWords = false

    func start(mic useMic: Bool, _ done: @escaping (String?) -> Void) {
        on = true
        guard useMic else { appLog("voice session on (recordings only)"); done(nil); return }
        MicInput.permission { problem in
            if let problem = problem { self.on = false; done(problem); return }
            self.startRecognition(done)
        }
    }

    private func startRecognition(_ done: @escaping (String?) -> Void) {
        SFSpeechRecognizer.requestAuthorization { st in
            DispatchQueue.main.async {
                guard st == .authorized else { self.on = false; done("Speech recognition is not allowed for Jarvis. Allow it in System Settings, Privacy & Security, Speech Recognition."); return }
                guard let rec = SFSpeechRecognizer(locale: Locale.current) ?? SFSpeechRecognizer(locale: Locale(identifier: "en-US")), rec.supportsOnDeviceRecognition else {
                    self.on = false; done("This Mac has no on-device speech model for its language yet. Turn on Dictation in System Settings, Keyboard, to download it."); return
                }
                self.recognizer = rec
                // Echo cancellation: Jarvis's own voice is not heard as the person. It also removes any other sound this Mac
                // plays, so checks that play recordings through the speakers may turn it off (checks mode only).
                let env = ProcessInfo.processInfo.environment
                let aec = !(env["JARVIS_EVIDENCE"] == "1" && env["JARVIS_CHECK_NO_ECHO_CANCEL"] == "1")
                self.mic.onBuffer = { [weak self] b in self?.request?.append(b) }
                self.mic.onHint = { [weak self] t in self?.onHint?(t) }
                if let problem = self.mic.start(echoCancel: aec, label: "session") { self.on = false; done(problem); return }
                self.lastWordsAt = Date(); self.hintedNoWords = false
                self.hintTimer?.invalidate()
                // Sound like a voice, but no words for five seconds: say so, once.
                self.hintTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
                    guard let self = self, !self.hintedNoWords, let v = self.mic.lastVoiceAt, v > self.lastWordsAt, Date().timeIntervalSince(self.lastWordsAt) >= 5 else { return }
                    self.hintedNoWords = true
                    appLog("voice: sound but no words for 5 s")
                    self.onHint?("I hear sound but no words yet.")
                }
                self.micOn = true
                self.listenAgain()
                appLog("voice session on (microphone, on-device recognition, echo cancellation)")
                done(nil)
            }
        }
    }

    func stop() {
        on = false
        silence?.invalidate()
        hintTimer?.invalidate(); hintTimer = nil
        task?.cancel(); task = nil; request = nil
        if micOn { mic.stop(); micOn = false }
        stopSpeaking(reason: "session off")
        appLog("voice session off")
    }

    private func listenAgain() {
        guard on, micOn, let rec = recognizer else { return }
        task?.cancel()
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.requiresOnDeviceRecognition = true
        req.shouldReportPartialResults = true
        request = req
        lastPartial = ""
        // Only the current recognition counts: a replaced one reports its cancellation as an error, and restarting on
        // that would cancel the new one, again and again, and nothing would ever be heard.
        generation += 1
        let mine = generation
        task = rec.recognitionTask(with: req) { [weak self] res, err in
            guard let self = self else { return }
            if let res = res {
                let text = res.bestTranscription.formattedString
                DispatchQueue.main.async { guard mine == self.generation else { return }; self.heardPartial(text, final: res.isFinal) }
            } else if let err = err {
                let code = (err as NSError).code
                // 1110 (no speech) and 216/301 (cancelled when the next utterance starts) are routine; others are logged.
                if ![1110, 216, 301].contains(code) { appLog("listening error: \((err as NSError).domain) \(code)") }
                DispatchQueue.main.async { if self.on && mine == self.generation { self.listenAgain() } }
            }
        }
    }

    private func heardPartial(_ text: String, final: Bool) {
        var t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty, t != lastPartial else { if final { finish() }; return }
        // Jarvis's own words coming back (on or just after its reply): not the person.
        if isEcho(t) { if lastPartial.isEmpty { appLog("ignored: Jarvis's own voice") }; lastPartial = ""; silence?.invalidate(); return }
        // Speech while Jarvis is talking, and not its own words: the person is talking over it. Its words at the start of
        // the transcript are dropped, so only what the person said remains.
        if speaking || bargedIn || (recentSpoken.map { $0.until > Date() } ?? false) {
            let spoken = speaking ? Set(VoiceSession.words(speakingText)) : recentSpoken?.words ?? []
            let mine = t.split(separator: " ").map(String.init)
            let firstTheirs = mine.firstIndex { !VoiceSession.words($0).allSatisfy { VoiceSession.said($0, in: spoken) } } ?? 0
            t = mine[firstTheirs...].joined(separator: " ")
        }
        if speaking { bargeIn() }
        if lastPartial.isEmpty { appLog("heard speech (live) chars=\(t.count)") }
        lastWordsAt = Date(); hintedNoWords = false
        lastPartial = t
        onPartial?(t)
        silence?.invalidate()
        if final { finish(); return }
        silence = Timer.scheduledTimer(withTimeInterval: 1.2, repeats: false) { [weak self] _ in self?.finish() }
    }

    private func finish() {
        silence?.invalidate()
        request?.endAudio()
        let t = lastPartial
        lastPartial = ""
        if !t.isEmpty && !isEcho(t) { onUtterance?(t) }
        if bargedIn { bargedIn = false; recentSpoken = nil }
        listenAgain()
    }

    /// Checks only: a recording through the microphone's converter into the live recognition, as if heard.
    func inject(_ path: String) {
        guard on, micOn else { appLog("inject: the session is not listening"); return }
        mic.inject(path) {}
    }

    /// A recording, through the same on-device recognition, handled exactly like the person speaking (checks).
    func feed(_ path: String) {
        guard let rec = SFSpeechRecognizer(locale: Locale(identifier: "en-US")) else { appLog("voice file: no recognizer"); return }
        SFSpeechRecognizer.requestAuthorization { st in
            DispatchQueue.main.async {
                guard st == .authorized else { appLog("voice file: speech recognition not allowed status=\(st.rawValue)"); return }
                let req = SFSpeechURLRecognitionRequest(url: URL(fileURLWithPath: path))
                req.requiresOnDeviceRecognition = true
                req.shouldReportPartialResults = false
                var handled = false
                _ = rec.recognitionTask(with: req) { [weak self] res, err in
                    guard let self = self, !handled else { return }
                    if let res = res, res.isFinal {
                        handled = true
                        let text = res.bestTranscription.formattedString
                        DispatchQueue.main.async {
                            appLog("voice file heard chars=\(text.count) on_device=true")
                            if self.speaking { self.bargeIn() }
                            self.onPartial?(text)
                            self.onUtterance?(text)
                        }
                    } else if let err = err {
                        handled = true
                        appLog("voice file failed \(err.localizedDescription)")
                    }
                }
            }
        }
    }

    // ---- own voice
    /// What Jarvis said and until when it may still be heard back (its reply plus a short tail).
    private var recentSpoken: (words: Set<String>, until: Date)?
    /// The person talked over the reply: what follows is theirs (never an echo), with the reply's words trimmed off the front.
    private var bargedIn = false

    static func words(_ t: String) -> [String] {
        t.lowercased().unicodeScalars.map { CharacterSet.alphanumerics.contains($0) ? Character($0) : " " }
            .reduce(into: "") { $0.append($1) }.split(separator: " ").map(String.init)
    }

    /// Every word heard is one Jarvis is saying or just said: its own voice, not the person.
    func isEcho(_ t: String) -> Bool {
        let heard = VoiceSession.words(t)
        guard !heard.isEmpty else { return true }
        if bargedIn { return false }
        let spoken: Set<String>
        if speaking { spoken = Set(VoiceSession.words(speakingText)) }
        else if let r = recentSpoken, r.until > Date() { spoken = r.words }
        else { return false }
        return heard.allSatisfy { VoiceSession.said($0, in: spoken) }
    }

    /// The recognizer hears Jarvis's words a little differently ("place" for "places"): a shared stem counts.
    static func said(_ w: String, in spoken: Set<String>) -> Bool {
        if spoken.contains(w) { return true }
        return spoken.contains { s in min(s.count, w.count) >= 3 && (s.hasPrefix(w) || w.hasPrefix(s)) }
    }

    // ---- speaking

    func speak(_ text: String) {
        guard on else { return }
        let u = AVSpeechUtterance(string: text)
        // Prefer the best installed English voice, retaining the system accent when possible.
        let locale = AVSpeechSynthesisVoice(language: "en-US")?.language ?? "en-US"
        let candidates = AVSpeechSynthesisVoice.speechVoices().filter { $0.language == locale }
        if let id = UserDefaults.standard.string(forKey: "JarvisVoice"), let selected = AVSpeechSynthesisVoice(identifier: id) {
            u.voice = selected
        } else if let best = candidates.max(by: { $0.quality.rawValue < $1.quality.rawValue }), best.quality != .default {
            u.voice = best
        }
        u.rate = AVSpeechUtteranceDefaultSpeechRate * 0.96
        speakingText = text
        recentSpoken = (Set(VoiceSession.words(text)), Date().addingTimeInterval(3600))
        synth.speak(u)
        appLog("speaking chars=\(text.count)")
    }

    func stopSpeaking(reason: String) {
        if synth.isSpeaking { synth.stopSpeaking(at: .immediate); appLog("speech stopped reason=\(reason)") }
        // A barge-in is the person: forget the reply at once so their words are never taken for its echo.
        speakingText = ""; if reason == "barge-in" { bargedIn = true }
    }

    private func bargeIn() {
        appLog("barge-in: the person talked over Jarvis")
        stopSpeaking(reason: "barge-in")
        onBargeIn?()
    }

    func speechSynthesizer(_ s: AVSpeechSynthesizer, didStart u: AVSpeechUtterance) { onSpeaking?(true) }
    func speechSynthesizer(_ s: AVSpeechSynthesizer, didFinish u: AVSpeechUtterance) { ended(); appLog("spoken"); onSpeaking?(false) }
    func speechSynthesizer(_ s: AVSpeechSynthesizer, didCancel u: AVSpeechUtterance) { ended(); onSpeaking?(false) }
    /// Its words may still come back for a moment after it stops.
    private func ended() {
        speakingText = ""
        if let r = recentSpoken { recentSpoken = (r.words, Date().addingTimeInterval(2.5)) }
        // A fresh transcript after the reply, so its words do not lead what the person says next.
        if on && micOn && lastPartial.isEmpty { listenAgain() }
    }
}

/// Audio for a realtime voice provider (OpenAI Realtime, Gemini Live): the microphone as 16-bit mono PCM at the
/// provider's rate, in small chunks, and the provider's 24 kHz replies played as they arrive. Barge-in empties the
/// player at once.
final class RealtimeAudio {
    private let engine = AVAudioEngine()
    private let player = AVAudioPlayerNode()
    private let playFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 24000, channels: 1, interleaved: false)!
    private var converter: AVAudioConverter?
    private(set) var running = false
    var onChunk: ((Data) -> Void)?

    func start(inputRate: Double) -> String? {
        let input = engine.inputNode
        try? input.setVoiceProcessingEnabled(true)
        let inFormat = input.outputFormat(forBus: 0)
        guard let out = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: inputRate, channels: 1, interleaved: true),
              let conv = AVAudioConverter(from: inFormat, to: out) else { return "The microphone's format could not be converted." }
        converter = conv
        input.installTap(onBus: 0, bufferSize: 2400, format: inFormat) { [weak self] buf, _ in
            guard let self = self, let conv = self.converter else { return }
            let cap = AVAudioFrameCount(Double(buf.frameLength) * inputRate / inFormat.sampleRate) + 16
            guard let o = AVAudioPCMBuffer(pcmFormat: out, frameCapacity: cap) else { return }
            var given = false
            conv.convert(to: o, error: nil) { _, status in
                if given { status.pointee = .noDataNow; return nil }
                given = true; status.pointee = .haveData; return buf
            }
            if let p = o.int16ChannelData, o.frameLength > 0 {
                self.onChunk?(Data(bytes: p[0], count: Int(o.frameLength) * 2))
            }
        }
        engine.attach(player)
        engine.connect(player, to: engine.mainMixerNode, format: playFormat)
        engine.prepare()
        do { try engine.start() } catch { input.removeTap(onBus: 0); return "The microphone could not be opened." }
        player.play()
        running = true
        return nil
    }

    func stop() {
        guard running else { return }
        running = false
        engine.inputNode.removeTap(onBus: 0)
        player.stop()
        engine.stop()
    }

    /// 16-bit little-endian mono PCM at 24 kHz from the provider.
    func play(_ pcm: Data) {
        guard running else { return }
        let frames = pcm.count / 2
        guard frames > 0, let buf = AVAudioPCMBuffer(pcmFormat: playFormat, frameCapacity: AVAudioFrameCount(frames)) else { return }
        buf.frameLength = AVAudioFrameCount(frames)
        pcm.withUnsafeBytes { raw in
            let s = raw.bindMemory(to: Int16.self)
            let f = buf.floatChannelData![0]
            for i in 0..<frames { f[i] = Float(Int16(littleEndian: s[i])) / 32768 }
        }
        player.scheduleBuffer(buf, completionHandler: nil)
        if !player.isPlaying { player.play() }
    }

    /// The person talked over the reply: silence at once.
    func flush() {
        player.stop()
        player.play()
        appLog("realtime playback cut: barge-in")
    }
}
