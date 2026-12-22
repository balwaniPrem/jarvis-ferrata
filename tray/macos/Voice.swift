// Voice for Jarvis on this Mac: waiting for its name, a session that keeps listening while it is on (full duplex),
// spoken replies as they are written, and silence the moment the person talks over one (barge-in). Recognition runs on
// the device; what is said before "Jarvis" goes nowhere. The AI chosen in setup does the understanding and the acting.
//
// While Jarvis speaks, the microphone runs with the system's voice processing (echo cancellation), so it does not hear
// itself.
import AppKit
import CoreAudio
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

    /// The last moment that was louder than the room usually is.
    var lastSoundAt: Date { lock.lock(); defer { lock.unlock() }; return soundAt }
    private var soundAt = Date.distantPast
    /// The room's own noise, followed slowly.
    private var floor: Float = 0.004
    /// How loud it is now, 0 to 1, for the waveform.
    var level: Float { lock.lock(); defer { lock.unlock() }; return min(1, now * 6) }
    private var now: Float = 0
    private var ticks = 0
    private var changes: NSObjectProtocol?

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
        // Opening a Bluetooth headset's microphone turns its sound into a phone call's. Just waiting for a name is no
        // reason to do that to the person's music, so the Mac's own microphone is used then.
        if label == "wake" && !echoCancel { useBuiltInInsteadOfBluetooth(input) }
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
        if let c = changes { NotificationCenter.default.removeObserver(c) }
        // A headset connected or a new input chosen stops the engine without a word: open it again.
        changes = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
            guard let self = self, self.running, !self.engine.isRunning else { return }
            appLog("mic \(self.label): the sound device changed; opening it again")
            let vp = self.voiceProcessing
            self.stop()
            if self.open(echoCancel: vp) == nil { self.watchLevels() }
        }
        return nil
    }

    private func watchLevels() {
        timer?.invalidate()
        silentSince = Date(); startedAt = Date()
        timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in self?.tick() }
    }

    private func useBuiltInInsteadOfBluetooth(_ input: AVAudioInputNode) {
        func value<T>(_ dev: AudioObjectID, _ sel: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal, _ start: T) -> T? {
            var a = AudioObjectPropertyAddress(mSelector: sel, mScope: scope, mElement: kAudioObjectPropertyElementMain), v = start, n = UInt32(MemoryLayout<T>.size)
            return AudioObjectGetPropertyData(dev, &a, 0, nil, &n, &v) == noErr ? v : nil
        }
        let system = AudioObjectID(kAudioObjectSystemObject)
        guard let current: AudioObjectID = value(system, kAudioHardwarePropertyDefaultInputDevice, kAudioObjectPropertyScopeGlobal, 0),
              let kind: UInt32 = value(current, kAudioDevicePropertyTransportType, kAudioObjectPropertyScopeGlobal, 0),
              kind == kAudioDeviceTransportTypeBluetooth || kind == kAudioDeviceTransportTypeBluetoothLE else { return }
        var a = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDevices, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain), n: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(system, &a, 0, nil, &n) == noErr, n > 0 else { return }
        var all = [AudioObjectID](repeating: 0, count: Int(n) / MemoryLayout<AudioObjectID>.size)
        guard AudioObjectGetPropertyData(system, &a, 0, nil, &n, &all) == noErr else { return }
        for d in all where value(d, kAudioDevicePropertyTransportType, kAudioObjectPropertyScopeGlobal, UInt32(0)) == kAudioDeviceTransportTypeBuiltIn {
            var streams = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyStreams, mScope: kAudioObjectPropertyScopeInput, mElement: kAudioObjectPropertyElementMain), size: UInt32 = 0
            guard AudioObjectGetPropertyDataSize(d, &streams, 0, nil, &size) == noErr, size > 0, let unit = input.audioUnit else { continue }
            var dev = d
            let r = AudioUnitSetProperty(unit, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global, 0, &dev, UInt32(MemoryLayout<AudioObjectID>.size))
            appLog("mic wake: a Bluetooth input is chosen; using the Mac's own microphone (\(r))")
            return
        }
    }

    func stop() {
        timer?.invalidate(); timer = nil
        if let c = changes { NotificationCenter.default.removeObserver(c); changes = nil }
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
        now = p
        if p > max(0.006, floor * 3) { soundAt = Date() }
        // Down quickly, up slowly: a voice does not become the room.
        floor += (p - floor) * (p < floor ? 0.2 : 0.004)
        lock.unlock()
        onBuffer?(m)
    }

    private func tick() {
        lock.lock(); let p = peak; peak = 0; let sound = everSound; let quiet = Date().timeIntervalSince(silentSince); lock.unlock()
        // Once a second while the person is talking to Jarvis; once a minute while it only waits for its name.
        ticks += 1
        if label != "wake" || ticks % 60 == 1 { appLog(String(format: "mic level %@ peak=%.4f", label, p)) }
        // Voice processing that delivers only silence on this device: listen without it (our own-voice filter stays).
        // Not while only waiting for the name: it is on there just while Jarvis speaks, and must stay on.
        if label != "wake" && voiceProcessing && !sound && quiet >= 2 {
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

/// A provider's voice, played as it arrives: 24 kHz 16-bit mono PCM.
final class ReplyPlayer {
    private let engine = AVAudioEngine()
    private let player = AVAudioPlayerNode()
    private let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 24000, channels: 1, interleaved: false)!
    private var waiting = 0
    private var ending = false
    private var turn = 0
    private(set) var playing = false
    private var odd = Data()
    var onDone: (() -> Void)?

    func play(_ pcm: Data) {
        if !engine.isRunning {
            if player.engine == nil { engine.attach(player); engine.connect(player, to: engine.mainMixerNode, format: format) }
            do { try engine.start() } catch { appLog("reply player could not start"); return }
        }
        // A network chunk can end in the middle of a sample.
        var bytes = odd + pcm; odd = Data()
        if bytes.count % 2 == 1 { odd = Data([bytes.removeLast()]) }
        let n = bytes.count / 2
        guard n > 0, let buf = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(n)), let f = buf.floatChannelData?[0] else { return }
        buf.frameLength = AVAudioFrameCount(n)
        bytes.withUnsafeBytes { raw in for i in 0..<n { f[i] = Float(Int16(littleEndian: raw.loadUnaligned(fromByteOffset: i * 2, as: Int16.self))) / 32768 } }
        playing = true; waiting += 1
        let mine = turn
        player.scheduleBuffer(buf, completionCallbackType: .dataPlayedBack) { [weak self] _ in DispatchQueue.main.async { self?.played(mine) } }
        if !player.isPlaying { player.play() }
    }
    private func played(_ t: Int) { guard t == turn else { return }; waiting -= 1; if waiting <= 0 && ending { finish() } }
    /// No more audio is coming for this reply.
    func end() { ending = true; if waiting <= 0 { finish() } }
    private func finish() { guard playing || ending else { return }; playing = false; ending = false; odd = Data(); engine.pause(); onDone?() }
    func stop() { turn += 1; waiting = 0; ending = false; playing = false; odd = Data(); player.stop(); engine.pause() }
}

/// Listening and speaking. Two ways to listen, one at a time:
///   talk   a session the person turned on: everything said is for Jarvis, until they turn it off
///   wake   the default: only what follows "Jarvis" is for Jarvis. Everything else is dropped here, on this Mac
final class VoiceSession: NSObject, AVSpeechSynthesizerDelegate {
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var recognizer: SFSpeechRecognizer?
    private var lastPartial = ""
    private var generation = 0
    private let synth = AVSpeechSynthesizer()
    private let player = ReplyPlayer()
    /// A talk session is on.
    private(set) var on = false
    /// Waiting for "Jarvis".
    private(set) var waking = false
    private var running: Bool { on || waking }
    private(set) var micOn = false
    private(set) var attention = Attention()
    /// What is being said aloud now, so a partial that only echoes it is not taken for the person.
    private var speakingText = ""
    /// Sentences handed to the Mac's voice and not finished yet: a reply is spoken as it is written, piece by piece.
    private var queued = 0

    var onUtterance: ((String) -> Void)?
    var onPartial: ((String) -> Void)?
    var onBargeIn: (() -> Void)?
    var onSpeaking: ((Bool) -> Void)?
    /// The name was said, and nothing after it yet.
    var onCalled: (() -> Void)?

    override init() {
        super.init()
        synth.delegate = self
        player.onDone = { [weak self] in guard let self = self else { return }; self.ended(); appLog("spoken (provider voice)"); self.onSpeaking?(false) }
    }

    var speaking: Bool { queued > 0 || synth.isSpeaking || player.playing }

    /// Start the session. With `mic` false (checks only) it listens to recordings handed to `feed`, not the microphone.
    let mic = MicInput()
    var onHint: ((String) -> Void)?
    private var hintTimer: Timer?
    private var pulse: Timer?
    private var lastWordsAt = Date()
    private var hintedNoWords = false
    private var speechEndedAt = Date.distantPast

    // While waiting for the name, sound is kept for under a second and goes to the recognizer only when someone speaks, so
    // a quiet room costs nothing and the first syllable is not lost.
    private let feedLock = NSLock()
    private var feeding = false
    private var kept: [AVAudioPCMBuffer] = []

    func start(mic useMic: Bool, _ done: @escaping (String?) -> Void) {
        if waking { stopWake() }
        on = true
        guard useMic else { appLog("voice session on (recordings only)"); done(nil); return }
        MicInput.permission { problem in
            if let problem = problem { self.on = false; done(problem); return }
            self.startRecognition { p in if p != nil { self.on = false }; done(p) }
        }
    }

    /// Wait for "Jarvis". Recognition is on the device only: without an on-device model it does not start.
    func startWake(_ done: @escaping (String?) -> Void) {
        guard !on, !waking else { done(nil); return }
        waking = true
        attention = Attention()
        MicInput.permission { problem in
            if let problem = problem { self.waking = false; done(problem); return }
            guard self.waking else { done(nil); return }
            self.startRecognition { p in if p != nil { self.waking = false }; done(p) }
        }
    }
    func stopWake() {
        guard waking else { return }
        waking = false
        halt()
        appLog("wake word off")
    }

    private func startRecognition(_ done: @escaping (String?) -> Void) {
        SFSpeechRecognizer.requestAuthorization { st in
            DispatchQueue.main.async {
                guard self.running, !self.micOn else { done(nil); return }
                guard st == .authorized else { done("Speech recognition is not allowed for Jarvis. Allow it in System Settings, Privacy & Security, Speech Recognition."); return }
                guard let rec = SFSpeechRecognizer(locale: Locale.current) ?? SFSpeechRecognizer(locale: Locale(identifier: "en-US")), rec.supportsOnDeviceRecognition else {
                    done("This Mac has no on-device speech model for its language yet. Turn on Dictation in System Settings, Keyboard, to download it."); return
                }
                self.recognizer = rec
                // Echo cancellation: Jarvis's own voice is not heard as the person. It also removes any other sound this Mac
                // plays, so checks that play recordings through the speakers may turn it off (checks mode only). While only
                // waiting for the name Jarvis is silent, so the plain microphone is used: the person's music and calls are
                // left as they are. It is switched on before Jarvis speaks (speak, below).
                let env = ProcessInfo.processInfo.environment
                let aec = self.on && !(env["JARVIS_EVIDENCE"] == "1" && env["JARVIS_CHECK_NO_ECHO_CANCEL"] == "1")
                self.mic.onBuffer = { [weak self] b in self?.take(b) }
                self.mic.onHint = { [weak self] t in guard let self = self else { return }; if self.on { self.onHint?(t) } else { appLog("wake: the microphone gives no sound") } }
                if let problem = self.mic.start(echoCancel: aec, label: self.on ? "session" : "wake") { done(problem); return }
                self.lastWordsAt = Date(); self.hintedNoWords = false
                self.hintTimer?.invalidate()
                // Sound like a voice, but no words for five seconds: say so, once. Only when the person turned Talk on.
                self.hintTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
                    guard let self = self, self.on, !self.hintedNoWords, let v = self.mic.lastVoiceAt, v > self.lastWordsAt, Date().timeIntervalSince(self.lastWordsAt) >= 5 else { return }
                    self.hintedNoWords = true
                    appLog("voice: sound but no words for 5 s")
                    self.onHint?("I hear sound but no words yet.")
                }
                self.micOn = true
                self.pulse?.invalidate()
                self.pulse = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in self?.beat() }
                if self.on { self.listenAgain() }
                appLog(self.on ? "voice session on (microphone, on-device recognition, echo cancellation)" : "wake word on (on-device recognition only)")
                done(nil)
            }
        }
    }

    func stop() {
        on = false
        halt()
        appLog("voice session off")
    }

    private func halt() {
        hintTimer?.invalidate(); hintTimer = nil
        pulse?.invalidate(); pulse = nil
        rest()
        if micOn { mic.stop(); micOn = false }
        stopSpeaking(reason: "session off")
    }

    /// From the audio thread: to the recognizer, or kept for a moment while no one is speaking.
    private func take(_ b: AVAudioPCMBuffer) {
        feedLock.lock(); defer { feedLock.unlock() }
        if feeding { request?.append(b); return }
        guard let c = AVAudioPCMBuffer(pcmFormat: b.format, frameCapacity: b.frameLength), let from = b.floatChannelData, let to = c.floatChannelData else { return }
        c.frameLength = b.frameLength
        to[0].update(from: from[0], count: Int(b.frameLength))
        if let k = kept.first, k.format != c.format { kept.removeAll() }
        kept.append(c)
        var frames = kept.reduce(0) { $0 + Double($1.frameLength) }
        while frames > c.format.sampleRate * 0.8, kept.count > 1 { frames -= Double(kept.removeFirst().frameLength) }
    }

    /// Ten times a second: start recognizing when someone speaks, end their sentence when they stop, rest when it is quiet.
    private func beat() {
        guard running, micOn else { return }
        let now = Date(), quiet = now.timeIntervalSince(mic.lastSoundAt)
        if waking {
            feedLock.lock(); let fed = feeding; feedLock.unlock()
            if !fed { if quiet < 0.3 { listenAgain() } }
            else if lastPartial.isEmpty && quiet > 2 && !speaking { rest() }
            // Jarvis has been silent for a while: back to the plain microphone.
            if mic.voiceProcessing, !speaking, !attention.asked, lastPartial.isEmpty, now.timeIntervalSince(speechEndedAt) > 6 { reopen(echoCancel: false) }
        }
        if Pause.ended(text: lastPartial, sinceWords: now.timeIntervalSince(lastWordsAt), sinceSound: quiet) { finish() }
    }

    private func reopen(echoCancel: Bool) {
        rest()
        mic.stop()
        if let problem = mic.start(echoCancel: echoCancel, label: on ? "session" : "wake") {
            appLog("mic: could not reopen"); micOn = false; onHint?(problem)
        }
    }

    /// Stop recognizing and let go of what was heard.
    private func rest() {
        generation += 1
        task?.cancel(); task = nil
        feedLock.lock(); request = nil; feeding = false; kept.removeAll(); feedLock.unlock()
        lastPartial = ""
    }

    /// Jarvis asked something, or is waiting for a yes: the answer needs no "Jarvis" before it.
    func setAsked(_ asked: Bool) { attention.ask(asked, now: Date()) }

    private func listenAgain() {
        guard running, micOn, let rec = recognizer else { return }
        task?.cancel()
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.requiresOnDeviceRecognition = true
        req.shouldReportPartialResults = true
        req.contextualStrings = ["Jarvis"]
        req.addsPunctuation = true
        lastPartial = ""
        // Only the current recognition counts: a replaced one reports its cancellation as an error, and restarting on
        // that would cancel the new one, again and again, and nothing would ever be heard.
        generation += 1
        let mine = generation
        feedLock.lock()
        request = req
        for b in kept { req.append(b) }
        kept.removeAll(); feeding = true
        feedLock.unlock()
        task = rec.recognitionTask(with: req) { [weak self] res, err in
            guard let self = self else { return }
            if let res = res {
                let text = res.bestTranscription.formattedString
                DispatchQueue.main.async { guard mine == self.generation else { return }; self.heardPartial(text, final: res.isFinal) }
            } else if let err = err {
                let code = (err as NSError).code
                // 1110 (no speech) and 216/301 (cancelled when the next utterance starts) are routine; others are logged.
                if ![1110, 216, 301].contains(code) { appLog("listening error: \((err as NSError).domain) \(code)") }
                DispatchQueue.main.async {
                    guard self.running && mine == self.generation else { return }
                    if self.waking { self.rest() } else { self.listenAgain() }
                }
            }
        }
    }

    private func heardPartial(_ text: String, final: Bool) {
        var t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty, t != lastPartial else { if final { finish() }; return }
        // Jarvis's own words coming back (on or just after its reply): not the person.
        if isEcho(t) { if lastPartial.isEmpty { appLog("ignored: Jarvis's own voice") }; lastPartial = ""; return }
        // Speech while Jarvis is talking, and not its own words: the person is talking over it. Its words at the start of
        // the transcript are dropped, so only what the person said remains.
        let overReply = speaking || bargedIn || (recentSpoken.map { $0.until > Date() } ?? false)
        if overReply {
            let spoken = speaking ? Set(VoiceSession.words(speakingText)) : recentSpoken?.words ?? []
            let mine = t.split(separator: " ").map(String.init)
            // The name is always the person's: Jarvis does not call itself.
            let firstTheirs = mine.firstIndex { Wake.names.contains(Wake.bare($0)) || !VoiceSession.words($0).allSatisfy { VoiceSession.said($0, in: spoken) } } ?? 0
            t = mine[firstTheirs...].joined(separator: " ")
        }
        let shown = on ? t : attention.partial(t, now: Date())
        // Waiting for the name: people talking near the Mac do not cut a reply short, "Jarvis" or an answer does.
        if speaking && shown != nil { bargeIn() }
        if lastPartial.isEmpty && shown != nil { appLog("heard speech (live) chars=\(t.count)") }
        lastWordsAt = Date(); hintedNoWords = false
        lastPartial = t
        saidOverReply = overReply
        if let s = shown, !s.isEmpty { onPartial?(s) }
        if final { finish() }
        // A long conversation near the Mac: let go of it and listen afresh for the name.
        else if waking && shown == nil && t.split(separator: " ").count > 40 { lastPartial = ""; listenAgain() }
    }
    private var saidOverReply = false

    private func finish() {
        request?.endAudio()
        let t = lastPartial
        lastPartial = ""
        if !t.isEmpty && !isEcho(t) {
            if on { onUtterance?(t) }
            else {
                switch attention.hear(t, overReply: saidOverReply, now: Date()) {
                case .nothing: break
                case .called: appLog("called by name"); onCalled?()
                case .request(let r): if speaking { bargeIn() }; onUtterance?(r)
                }
            }
        }
        if bargedIn { bargedIn = false; recentSpoken = nil }
        listenAgain()
    }

    /// Checks only: a recording through the microphone's converter into the live recognition, as if heard.
    func inject(_ path: String) {
        guard running, micOn else { appLog("inject: the session is not listening"); return }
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

    /// Every voice installed on this Mac, for choosing one.
    static func installed() -> [VoiceInfo] {
        AVSpeechSynthesisVoice.speechVoices().map { VoiceInfo(id: $0.identifier, name: $0.name, language: $0.language, quality: $0.quality.rawValue) }
    }
    /// The one the person chose, else the best British English voice installed.
    static func chosen() -> AVSpeechSynthesisVoice? {
        if let id = UserDefaults.standard.string(forKey: "JarvisVoice"), let v = AVSpeechSynthesisVoice(identifier: id) { return v }
        return VoicePick.best(installed()).flatMap { AVSpeechSynthesisVoice(identifier: $0.id) }
    }
    private var voice: AVSpeechSynthesisVoice?

    /// What is about to be said, so its echo is known before the first sound. Sentences of one reply add up.
    private func expect(_ text: String) {
        if !speaking { speakingText = "" }
        speakingText += " " + text
        recentSpoken = (Set(VoiceSession.words(speakingText)), Date().addingTimeInterval(3600))
        // Never speak into a microphone without echo cancellation: Jarvis would hear itself.
        if waking && micOn && !mic.voiceProcessing && lastPartial.isEmpty { reopen(echoCancel: true) }
    }

    /// Said even when nothing is listening: the answer to a request made with the talk key held.
    func speak(_ text: String) {
        if !speaking { voice = VoiceSession.chosen() }
        expect(text)
        let u = AVSpeechUtterance(string: text)
        u.voice = voice
        u.rate = AVSpeechUtteranceDefaultSpeechRate * 0.98
        u.postUtteranceDelay = 0
        queued += 1
        synth.speak(u)
        appLog("speaking chars=\(text.count)")
    }

    /// A provider's voice: the words first (for the echo), then the sound as it arrives.
    func speakAudio(text: String?, pcm: Data?, last: Bool) {
        if let t = text, !t.isEmpty { expect(t) }
        if let d = pcm, !d.isEmpty { let first = !player.playing; player.play(d); if first && player.playing { appLog("speaking (provider voice)"); onSpeaking?(true) } }
        if last { player.end() }
    }

    func stopSpeaking(reason: String) {
        if speaking { appLog("speech stopped reason=\(reason)") }
        queued = 0
        if synth.isSpeaking { synth.stopSpeaking(at: .immediate) }
        if player.playing { player.stop(); onSpeaking?(false) }
        // A barge-in is the person: forget the reply at once so their words are never taken for its echo.
        speakingText = ""; speechEndedAt = Date(); if reason == "barge-in" { bargedIn = true }
    }

    private func bargeIn() {
        appLog("barge-in: the person talked over Jarvis")
        stopSpeaking(reason: "barge-in")
        onBargeIn?()
    }

    func speechSynthesizer(_ s: AVSpeechSynthesizer, didStart u: AVSpeechUtterance) { onSpeaking?(true) }
    func speechSynthesizer(_ s: AVSpeechSynthesizer, didFinish u: AVSpeechUtterance) {
        queued = max(0, queued - 1)
        guard queued == 0 else { return }
        ended(); appLog("spoken"); onSpeaking?(false)
    }
    func speechSynthesizer(_ s: AVSpeechSynthesizer, didCancel u: AVSpeechUtterance) { if queued == 0 { ended(); onSpeaking?(false) } }
    /// Its words may still come back for a moment after it stops.
    private func ended() {
        speakingText = ""
        speechEndedAt = Date()
        // The time to answer starts when the question has been said.
        if attention.asked { attention.ask(true, now: Date()) }
        if let r = recentSpoken { recentSpoken = (r.words, Date().addingTimeInterval(2.5)) }
        // A fresh transcript after the reply, so its words do not lead what the person says next.
        if running && micOn && lastPartial.isEmpty { if waking { rest() } else { listenAgain() } }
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
