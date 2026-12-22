# Privacy

What Jarvis captures, where it keeps it, and what it sends to whom. This describes the code in this repository; if
the two ever differ, the code is wrong and we want to know (see SECURITY.md).

Jarvis does not upload activity to Ferrata. Opening the business link visits Ferrata’s contact page in your browser.
The address contains static campaign labels identifying Jarvis and Parallax, with no user or device ID.
A realtime voice session streams audio to the selected realtime provider while active. Its tools can receive
filtered accessibility context when looking at the screen and after actions. End the session to stop streaming.

## What is kept on your computer

In `~/Library/Application Support/Jarvis` (Windows `%APPDATA%\Jarvis`, Linux `~/.local/share/jarvis`), in a folder only
your user can open, one JSON line per entry, one file per day:

| File | What is in it |
|---|---|
| `activity/<day>.jsonl` | Spans of time: start, end, the application in front, the site's domain (in Safari, Google Chrome, Microsoft Edge, Brave Browser or Arc), whether you were idle, and whether a private window was in front. Nothing else. |
| `turns/<day>.jsonl` | Turns: `seq`, `at`, `kind`, `summary`, `detail`, `actor` (person or agent). The tasks you gave Jarvis in your words, its plans described as commands, its actions and outcomes, what you allowed or declined. Text Jarvis typed appears only as its length. |
| `actions/<day>.jsonl` | The action log: each action decided, executed and settled, with the gate's decision and reason. Typed text appears only as its length. |
| `recordings/<name>.jsonl` | "Show it once" recordings: the app, the element (role and label) and the action. Typed text only if you turned on capture for that recording, and never from a password field. |
| `config.json` | Your settings: provider, model ids, server addresses, which disclosures you read and when. Never a key. |
| `policy.json` | Your policy, if you wrote one. |

**Never kept:** what you type (outside a recording you turned capture on for), window titles, clipboard content,
pictures of the screen, audio, what was sent to a model, API keys.

Pictures of the screen are held in memory for one request and never written to disk past the moment the helper hands
them over. A push-to-talk recording is written to a private temporary folder, read once, and deleted.

**API keys** are kept in the macOS keychain (Windows: a file encrypted for your account with DPAPI; Linux: the Secret
Service). They are passed to the keychain over standard input, never on a command line, and never logged or printed.

Delete anything at any time by deleting its file. Export with `jarvis export` or from the dashboard.

## What is sent to your model provider, and when

Only when you give Jarvis a task, and only to the provider you chose (`jarvis disclose <provider>` prints this for
that provider):

- your task, in your words;
- for regular menu-bar tasks, up to 12 recent requests and results including the last three clarifications or corrections per task (12,000 characters total). This in-memory
  context expires on the next request after 15 minutes of inactivity, a provider, host or model change, or restart.
  This is separate from the local turn log. Realtime sessions have their own provider context;
- a picture of your main screen, with every window of a hidden application and every application showing a private or
  incognito window left out;
- the name of the application in front, and the buttons, fields and labels in its window, from accessibility;
- what Jarvis did so far in the task, and your answers to its questions.

**Never sent to a model:**

- a picture while a password field has the keyboard;
- anything from a private or incognito window in front, or from a hidden application in front (no picture and no
  elements);
- a password field's contents (never read at all);
- your clipboard, your activity record, your recordings (a replay sends the steps, as above), window titles.

Private windows are detected in Google Chrome, Microsoft Edge, Brave Browser and Arc. **Safari does not say whether a
window is private**: if you browse privately in Safari, add Safari to `hiddenApps` in your policy. On Windows and
Linux (preview), private windows are not detected yet.

**Signed in with ChatGPT:** the same is sent to OpenAI, through the Codex CLI, under your ChatGPT plan. Codex keeps its
own sign-in; Jarvis never reads, copies or stores it. Each request runs with no saved Codex session, in an empty
temporary folder (the picture is written there, then the folder is deleted), in Codex's read-only sandbox.

**Over MCP (Claude, ChatGPT or Codex):** your assistant decides what to ask Jarvis for; a screenshot or the screen's
elements go to that assistant when it calls those tools, under the same rules (hidden apps and private windows left out,
no picture while a password field has the keyboard). Connecting changes only that assistant's MCP settings, after a
backup for Claude Desktop.

With a local server (Ollama, LM Studio, vLLM on 127.0.0.1), nothing leaves your computer, unless that server sends it
on. With the Demo model, nothing is sent anywhere.

What a provider does with what it receives is set by your account's terms with that provider.

## Speech

Only while you hold the push-to-talk key (or run `jarvis talk`), and only if you turned voice on: the recording is sent
to the speech provider you chose (OpenAI, Gemini, or a Whisper-compatible server on your computer), then deleted.

## The dashboard

Served on 127.0.0.1 only, answering only requests addressed to 127.0.0.1 or localhost on its port. Changing settings
from the setup page needs a token that only Jarvis's own windows have. It loads no outside font, script or image.

## Jarvis for Android (preview)

Jarvis for Android is a separate app, the agent only. It has **no activity tracking**: it keeps no record of the apps
you use or of what you do, and it makes no network call to Ferrata Labs.

**What is kept on the phone,** in the app's private storage: your settings (provider, model ids, server address,
blocklist additions, step budget, whether Jarvis speaks) and which disclosures you read and when. API keys are stored
only as ciphertext, encrypted with an AES key that is created in the Android Keystore and never leaves it; they are
never shown again and never logged. The app opts out of Android backup. The last few lines of what Jarvis did in the
current session are held in memory only, for the app's own screen. Pictures of the screen are held in memory for one
request. Audio is never recorded by Jarvis: your phone's speech service listens and hands Jarvis text.

**What is sent, and when.** Only while a task runs, and only to the provider you chose, at every step: your request as
text, a picture of the screen (password fields blacked out), the buttons, fields and text on it from accessibility (a
password field's text is never read), the app in front, and what Jarvis did so far in this task and what you answered.
Up to six earlier requests and their results from the same session go along as text, so a follow-up makes sense.

**Never sent:** anything from an app on the blocklist (banking, payment, wallet, authenticator and password-manager apps
by category, plus any you add); anything from a screen an app marks private (`FLAG_SECURE`); a picture while a password
field has the keyboard; audio; your key to anyone but that provider.

**Speech.** Speech recognition and text to speech are your phone's own services (on the device where it offers that).
What happens to audio inside them is set by the phone's speech service and its terms. Only the recognized text reaches
your model.

With a server on your own network (Ollama or LM Studio on your computer) or on the phone, nothing goes to a cloud
provider, unless that server sends it on; over your Wi-Fi it is unencrypted unless the address starts with https. With
the Demo, nothing is sent anywhere.

## The business link

"Bring Jarvis to your business" opens https://ferratalabs.ai/contact/ in your browser. Jarvis adds nothing to the
address and records nothing about the click.
