// Checks for tray/macos/Listening.swift: `npm run test:native`. No microphone, no recognizer, no window, no permission.
import Foundation

var failed = 0, count = 0
func check(_ ok: Bool, _ what: String) { count += 1; if !ok { failed += 1; print("FAILED: \(what)") } }

// The name, said to Jarvis.
check(Wake.request("Jarvis open Mail") == "open Mail", "a request after the name")
check(Wake.request("Jarvis, stop.") == "stop", "stop")
check(Wake.request("hey Jarvis what's on my calendar") == "what's on my calendar", "hey")
check(Wake.request("OK, Jarvis") == "", "only the name")
check(Wake.request("Jervis draft an email") == "draft an email", "a bent spelling")
// The name, said about Jarvis, or not at all.
for t in ["I told Jarvis about it", "we shipped Jarvis yesterday", "Jarvis's plan is good", "that's pretty cool", "open Mail", "", "the service is down", "Travis open the door"] { check(Wake.request(t) == nil, "not for Jarvis: \(t)") }

check(Wake.request("we should go. Jarvis, open Mail") == "open Mail", "turning to Jarvis in the middle of talking")
check(Wake.request("Jarvis is great") == nil, "about Jarvis")
check(Wake.request("Jarvis, is it raining?") == "is it raining?", "to Jarvis")
check(Wake.request("it works. Jarvis was right") == nil, "about Jarvis, later on")

// The end of a sentence.
check(Pause.quiet(after: "open Mail") < Pause.quiet(after: "send this to"), "a hanging word waits longer")
check(Pause.ended(text: "open Mail", sinceWords: 0.6, sinceSound: 0.65), "a complete sentence ends quickly")
check(!Pause.ended(text: "open Mail and", sinceWords: 0.9, sinceSound: 0.9), "a hanging one does not")
check(!Pause.ended(text: "open Mail", sinceWords: 0.1, sinceSound: 2), "not while words are still arriving")
check(Pause.ended(text: "open Mail", sinceWords: 1.7, sinceSound: 0), "a noisy room still ends")
check(!Pause.ended(text: "", sinceWords: 9, sinceSound: 9), "nothing said is not a sentence")

// Whose turn it is.
let t0 = Date(timeIntervalSince1970: 1_000_000)
var a = Attention()
check(a.hear("oh that's pretty cool", overReply: false, now: t0) == .nothing, "chatter is dropped")
check(a.partial("let's get lunch", now: t0) == nil, "and never shown")
check(a.partial("Jarvis open", now: t0) == "open", "a request is shown as it is said")
check(a.hear("Jarvis", overReply: false, now: t0) == .called, "called by name")
check(a.hear("open my notes", overReply: false, now: t0.addingTimeInterval(4)) == .request("open my notes"), "then the request")
check(a.hear("and then we left", overReply: false, now: t0.addingTimeInterval(5)) == .nothing, "one request, then the name again")
_ = a.hear("Jarvis", overReply: false, now: t0)
check(a.hear("hello there", overReply: false, now: t0.addingTimeInterval(9)) == .nothing, "the turn runs out")
a.ask(true, now: t0)
check(a.hear("we could get pizza", overReply: false, now: t0.addingTimeInterval(60)) == .nothing, "a minute later, talk nearby does not answer for the person")
check(a.hear("Jarvis, the blue one", overReply: false, now: t0.addingTimeInterval(60)) == .request("the blue one"), "but the name still does")
check(a.hear("the blue one", overReply: false, now: t0.addingTimeInterval(5)) == .request("the blue one"), "an answer needs no name")
a.ask(false, now: t0)
check(a.hear("stop", overReply: true, now: t0) == .request("stop"), "stop over the reply")
check(a.hear("stop", overReply: false, now: t0) == .nothing, "stop to someone else")
check(a.hear("I think so too", overReply: true, now: t0) == .nothing, "talk over the reply is not a request")

// The voice.
let daniel = VoiceInfo(id: "com.apple.voice.compact.en-GB.Daniel", name: "Daniel", language: "en-GB", quality: 1)
let kate = VoiceInfo(id: "com.apple.voice.enhanced.en-GB.Kate", name: "Kate (Enhanced)", language: "en-GB", quality: 2)
let premium = VoiceInfo(id: "com.apple.voice.premium.en-GB.Serena", name: "Serena (Premium)", language: "en-GB", quality: 3)
let us = VoiceInfo(id: "com.apple.voice.premium.en-US.Ava", name: "Ava (Premium)", language: "en-US", quality: 3)
let rocko = VoiceInfo(id: "com.apple.eloquence.en-GB.Rocko", name: "Rocko", language: "en-GB", quality: 1)
check(VoicePick.best([us, daniel, kate, premium]) == premium, "British Premium first")
check(VoicePick.best([us, daniel, kate]) == kate, "then British Enhanced, before an American Premium")
check(VoicePick.best([rocko, us, daniel]) == daniel, "then Daniel")
check(VoicePick.best([rocko, us]) == us, "then any English voice, never a novelty one")
check(VoicePick.best([]) == nil, "none installed")

print("\(count - failed) of \(count) native checks passed")
exit(failed == 0 ? 0 : 1)
