<p><img src="assets/icon/jarvis.svg" width="72" height="72" alt="Jarvis"></p>

# Jarvis by Ferrata Labs

**Say what you want to change. Teach Jarvis the work you repeat.**

Try a sample spreadsheet in Dry run first. Ask “Chart monthly revenue from the selected rows.”
Inspect the plan, then try Drive on a disposable copy. Follow up with “Use blue for revenue” and
“Keep the chart here and add a title.” Results depend on the model and the application's accessible controls.

| How you want to work | Connect |
|---|---|
| Use your ChatGPT account | Sign in through the Codex CLI |
| Work inside Claude Desktop or Claude Code | Connect Jarvis as an MCP server |
| Use Claude as the model in the Jarvis panel | Supply an Anthropic API key |
| Run locally | Connect a compatible local model server |
| Explore without credentials | Choose Demo for scripted examples |

Regular panel requests can reference up to 12 recent requests and results for the same provider, host and model.
Restart Jarvis to clear this context. In regular Drive tasks, connected models get a fresh observation on the next turn after an action, within the step budget. Check the result yourself. Each extra model turn can add latency and provider charges.
Realtime voice uses a separate tool session with accessibility feedback. See [privacy](PRIVACY.md).

A desktop agent that works with the model you choose. Jarvis sees your screen and acts on it when you ask, by voice or
by typing: it opens applications, clicks, types, presses keys and runs commands from an allow list. A safety gate in its
code, not in the model, asks you before anything that sends, deletes, pays, submits, posts or approves. It also keeps a
private record of your activity (active and idle time, time by app and site, focus sessions) that never leaves your
computer.

- **Bring your own model, or your own plan.** Sign in with ChatGPT (through OpenAI's Codex CLI, no API key), use Jarvis
  from Claude, ChatGPT or Codex over MCP, run a local model (Ollama, LM Studio, vLLM), or use an API key (OpenAI,
  Anthropic, Gemini, OpenRouter). A Demo model works with no key and no network. Ferrata Labs provides no model. See [Choose your model](#choose-your-model). Opening the business link visits Ferrata with static campaign labels.
- **Use it over MCP.** Jarvis is also an MCP server, so another agent can see and act on your screen through the same
  gate.
- **Zero runtime dependencies.** Node, plus a small native helper per operating system.
- **On Android too (preview).** Jarvis for Android opens apps and does the steps on your phone, hands free: you talk,
  it acts through Android's Accessibility service, says what it is doing and asks aloud, behind the same gate. See
  [Android (preview)](#android-preview).

macOS is built and tested. Windows and Linux are written against the same interface and are a **preview**: their
installers pass install and start-up checks on clean Windows and Ubuntu machines, but Jarvis has not yet been tested
driving a real Windows or Linux desktop. Android is a separate **preview** app, tested on an emulator in CI and not yet
on a physical phone.

## Choose your model

Jarvis has no model of its own and Ferrata Labs provides none. You pick the model, and you can change it at any time
(Settings in the menu, or `jarvis model use`). Every option goes through the same safety gate, and before the first task
with a provider Jarvis shows you exactly what is sent there (`jarvis disclose <provider>`).

| Option | Provider id | What you need | Where your screen goes |
|---|---|---|---|
| **ChatGPT account** | `codex` | A ChatGPT plan and OpenAI's [Codex CLI](https://github.com/openai/codex), signed in | OpenAI, under your ChatGPT plan |
| **Claude, from Claude Desktop or Claude Code** | (MCP) | A Claude plan; run `jarvis connect` | Anthropic, under your Claude plan; Claude drives Jarvis |
| **Anthropic API** | `anthropic` | An Anthropic API key | Anthropic |
| **OpenAI API** | `openai` | An OpenAI API key | OpenAI |
| **Google Gemini API** | `gemini` | A Gemini API key | Google |
| **OpenRouter** | `openrouter` | An OpenRouter key; reaches many hosted open and closed models | OpenRouter and the model's host |
| **A local or self-hosted model** | `compatible` | Any OpenAI-compatible server: Ollama, LM Studio, vLLM, llama.cpp and others | Nowhere: it stays on your computer or your own server |
| **Demo** | `demo` | Nothing | Nowhere: scripted examples, no network |

On Android, the same providers work, with an API key or the address of an OpenAI-compatible server (for example
Ollama or LM Studio on your computer, reached over your Wi-Fi), plus the Demo. There is no ChatGPT sign-in and no MCP
on Android: the Codex CLI and the MCP server run only on a computer. See [Android (preview)](#android-preview).

Model ids are free text: use any model your provider offers, for example
`jarvis model use anthropic:claude-opus-5-5`, `jarvis model use openai:<model>` or `jarvis model use gemini:<model>`.
Keys are saved in the system keychain (`jarvis model key <provider>`), never shown and never logged.

### Open-source and local models

Jarvis works with open-weight models running on your own computer, so your screen never leaves the machine. Any server
that speaks the OpenAI chat completions API works. The model must accept images, because Jarvis sends a picture of the
screen with each step. Vision models such as Llama 3.2 Vision, Qwen2.5-VL, Gemma 3 or LLaVA are a good place to start.

**Ollama** (the default address, so no URL is needed):

```
ollama pull llama3.2-vision
jarvis model use compatible:llama3.2-vision
```

**LM Studio:** load a vision model, start its local server, then:

```
jarvis model url compatible http://127.0.0.1:1234/v1
jarvis model use compatible:<the model id LM Studio shows>
```

**vLLM** or **llama.cpp's server** (`llama-server`):

```
jarvis model url compatible http://127.0.0.1:8000/v1     # vLLM's default
jarvis model url compatible http://127.0.0.1:8080/v1     # llama-server's default
jarvis model use compatible:<model id>
```

**A server on another machine or a hosted open-model endpoint:** point the same setting at its address, and save a key
if it needs one:

```
jarvis model url compatible https://your-server.example.com/v1
jarvis model key compatible
```

What to expect from local models:

- Small models plan less reliably than large ones. Start in **Dry run**, which shows the plan without acting, and move to
  **Drive** once the plan looks right.
- Speed depends on your hardware; a capable GPU or Apple silicon with enough memory helps.
- Voice works with any model: with Mac speech selected, speech is turned into text on your Mac and only the text goes to
  the model you chose.
- Activity tracking never uses a model and never leaves your computer, whatever you choose.

## Install

### macOS (14 or later): one-click download

1. Download **`Jarvis-0.3.0.pkg`** from the [latest release](https://github.com/balwaniPrem/jarvis-ferrata/releases/latest).
2. Double-click it and follow the installer. It puts `Jarvis.app` in Applications and the `jarvis` command in
   `/usr/local/bin`.
3. Open Jarvis from Applications. Setup asks which model to use (see [Choose your model](#choose-your-model)), then for
   Screen Recording and Accessibility. After that it lives in the menu bar as a small viewfinder.

The package is **not signed or notarized** yet (that needs an Apple Developer ID), so macOS stops it the first time.
Open System Settings, Privacy & Security, and choose **Open Anyway** for `Jarvis-0.3.0.pkg`, or Control-click the
package and choose Open.

To check the download before installing, put `Jarvis-0.3.0.pkg`, `SHA256SUMS.txt` and `install.sh` from the release
in one folder and run `sh install.sh`: it checks the package against its SHA-256, stops if they differ, and then
installs.

To remove it: `sh uninstall.sh` (your activity record stays until you delete its folder).

Built on this Mac with `npm run build`, Jarvis is signed with a local identity created once in
`~/.jarvis-signing` (its own keychain, not the login keychain), so macOS keeps Jarvis's permissions across builds. A
public release needs Ferrata Labs' Developer ID instead.

### From source

Node 24 or later; on macOS, the Command Line Tools (`xcode-select --install`).

```
git clone https://github.com/balwaniPrem/jarvis-ferrata.git
cd jarvis-ferrata
npm install
npm run build:helper     # macOS: the native helper and the menu bar app
./bin/jarvis doctor
npm run build            # macOS: dist/Jarvis.app, the .pkg and SHA256SUMS.txt
```

### Windows (10 or 11, x64): preview

1. Download **`Jarvis-0.3.0-x64.msi`** from the [latest release](https://github.com/balwaniPrem/jarvis-ferrata/releases/latest).
2. Double-click it. It installs for your user only, in `%LOCALAPPDATA%\Programs\Jarvis`, with no administrator
   needed, and adds the `jarvis` command to your PATH (open a new terminal to use it).
3. The installer is **not signed** yet (that needs a Windows code-signing certificate), so SmartScreen warns. Choose
   **More info**, then **Run anyway**.
4. Open Jarvis from the Start menu. It lives in the notification area. Choose your model (see
   [Choose your model](#choose-your-model)), then run `jarvis doctor` to see what works.

To remove it: Settings, Apps, Installed apps, Jarvis, Uninstall. Your activity record in `%APPDATA%\Jarvis` stays until
you delete it.

This is a **preview**. Every release build installs it, starts it (`jarvis version`, `jarvis doctor`) and uninstalls
it on a clean Windows machine, but it has not yet been tested driving a real Windows desktop. Known limitations:

- Ctrl-C in the terminal goes through the same release path as on macOS, which lets go of every key and mouse button
  (Node delivers Ctrl-C on Windows; this is not yet tested there). Ending Jarvis from Task Manager or with `taskkill /F` stops it at once, with no chance to release anything: Windows
  does not deliver that kind of stop to a program.
- The Windows helper has no watchdog. Each press and its release go in the same helper call, with the modifier keys let
  go even if the key fails, so a key can stay held only if the helper itself is killed mid-call. If that ever happens,
  press and release Shift, Ctrl, Alt and the Windows key.
- Private browser windows are not detected yet: add your browser to the hidden apps if you browse privately.

### Linux (x86_64, X11): preview

1. Download **`Jarvis-0.3.0-x86_64.AppImage`** from the [latest release](https://github.com/balwaniPrem/jarvis-ferrata/releases/latest).
2. Install what it uses (Ubuntu and Debian):

   ```
   sudo apt install xdotool xprintidle imagemagick xinput zenity at-spi2-core python3 python3-gi gir1.2-gtk-3.0 gir1.2-atspi-2.0 gir1.2-ayatanaappindicator3-0.1 libfuse2
   ```

   On Ubuntu 24.04, use `libfuse2t64` in place of `libfuse2`.

3. Make it runnable and start it:

   ```
   chmod +x Jarvis-0.3.0-x86_64.AppImage
   ./Jarvis-0.3.0-x86_64.AppImage            # the tray app
   ./Jarvis-0.3.0-x86_64.AppImage doctor     # any argument runs the jarvis command instead
   ```

   If it says FUSE is missing, add `--appimage-extract-and-run` before the other arguments.

It needs an **X11** session. On Wayland the compositor refuses most input and screen capture, so Jarvis is limited
there; `jarvis doctor` says so. Ubuntu starts on Wayland: on the login screen, choose your name, click the gear at the
bottom right and choose **Ubuntu on Xorg**, then sign in. The AppImage is not signed.

This is a **preview**. Every release build starts it (`jarvis version`, `jarvis doctor`) on a clean Ubuntu machine, but
it has not yet been tested driving a real Linux desktop.

Each download is listed with its SHA-256 in `SHA256SUMS.txt` on the release. To check one: `sha256sum -c
SHA256SUMS.txt --ignore-missing` on Linux, or `Get-FileHash Jarvis-0.3.0-x64.msi` in PowerShell.

### Building Windows and Linux yourself

- `packaging/windows/build-msi.ps1` builds the MSI on Windows with the WiX Toolset. The helper uses PowerShell
  (SendInput, UI Automation); the tray is `tray/windows/tray.ps1`.
- `packaging/linux/build-appimage.sh` builds the AppImage with `appimagetool`; the tray is `tray/linux/jarvis-tray.py`
  (GTK, AppIndicator).
- `.github/workflows/release.yml` builds both, checks each installs and starts, and attaches them to a release.

`jarvis doctor` says what works on your computer and what does not, in plain words.

## Android (preview)

Jarvis for Android is the phone version of Jarvis: the same command language, the same gate rules, the same providers
and the same voice rules. You say what you need (or type it); Jarvis opens the app, finds the right place on the screen
and does the steps, saying what it is doing as it goes. The model is in the loop at every step: each time, Jarvis sends
it your request, a picture of the screen, the list of buttons, fields and text on it (from accessibility, with where each
one is and whether it can be tapped, typed into or scrolled), the app in front and what happened so far. The model
answers with the next step; Jarvis does it, looks again and asks the model again, until the model says it is done, asks
you something, you stop it, or the step budget runs out. Nothing about what to do is decided on the phone: only stop,
pause and the safety gate are.

It needs Android 10 or later. The code is in [`android/`](android/) (Kotlin, no dependencies beyond the Kotlin standard
library).

### Install

1. Download **`Jarvis-android-0.3.0.apk`** from the
   [latest release](https://github.com/balwaniPrem/jarvis-ferrata/releases/latest).
   Check it against its SHA-256 (its line in `SHA256SUMS.txt` on the release) if you like:
   `sha256sum Jarvis-android-0.3.0.apk` or `shasum -a 256 Jarvis-android-0.3.0.apk`. It installs as an update over
   Jarvis for Android 0.1.0.
2. Open the APK on your phone. Android asks you to allow installing apps from that source (your browser or files app);
   allow it for this install.
3. Open Jarvis and follow setup:
   - **Choose a model.** An API key (OpenAI, Anthropic, Gemini, OpenRouter), or the URL of an OpenAI-compatible server,
     or the Demo. Keys are encrypted with a key held in the Android Keystore, never shown again and never logged.
   - **What is sent.** Jarvis shows plainly what goes to the provider you chose, before the first request.
   - **Accessibility.** Turn Jarvis on under Settings, Accessibility (it may be listed under Installed or Downloaded
     apps). If Android says the setting is restricted, open Jarvis's App info, choose the menu, then Allow restricted
     settings, and try again.
   - **Microphone** (and notifications), for hands-free use. On Android 10, also allow screen capture.
4. Tap **Talk**, or **Talk** in Jarvis's notification, and say what you need: "Open Settings and turn on dark theme",
   "Find the 7am alarm and turn it off", "Open Maps and search for coffee near me". Jarvis answers by voice and keeps
   listening for the next request until you say "stop" or go quiet.

**A local model on your computer:** start Ollama so it listens on your network (`OLLAMA_HOST=0.0.0.0 ollama serve`) and
pull a vision model (`ollama pull llama3.2-vision`), then in Jarvis choose the local option and enter
`http://<your computer's address>:11434/v1`. For LM Studio, start its server with "Serve on local network" and use port
1234. A server on the phone itself is `http://127.0.0.1:<port>/v1`.

### What it can do

Open apps by name; tap, long-press, type into fields, press the keyboard's action key, scroll and swipe; go back, home,
to recent apps and to the notification shade; wait; tell you things and ask you questions aloud. The model reads the
screen at every step, so it can find a setting, a contact or a button, scroll to what is not yet visible, and move
between apps to finish a task.

### The safety gate

The gate is code in the app (`android/app/src/main/java/com/ferratalabs/jarvis/core/Gate.kt`), not the model:

- Before anything that **sends, deletes, pays, submits, posts, approves or calls**, Jarvis stops, shows what it is about
  to do and why it asks, says it aloud, and waits. Only the exact word "confirm" (or "continue", "go ahead", "resume") or
  the **Allow** button approves it. A plain "yes" does not. "No" or **Don't allow** stops the task.
- Typing into a **password field** asks too, and the model is told never to type a password, a code or a card number.
- **Password fields** are never read: their text is left out of what is sent and they are blacked out in the picture.
  While a password field has the keyboard, no picture is taken. **Screens an app marks private** (`FLAG_SECURE`) are
  never captured or sent; the model is told the screen is private.
- **Blocked apps** are never read and never acted in: banking, payment, wallet, authenticator and password-manager apps
  by category, plus any you add by package name in Jarvis's settings. Jarvis also never acts in its own windows, so only
  you answer its questions.
- While Jarvis acts, a pill at the top of the screen says what it is doing, with **Stop**, and so does the notification.
  **Touching the screen pauses it.** Say "stop" or "cancel", tap Stop, or **press volume-down twice** to stop at once.
- Each task has a **step budget** (20 by default, set in settings).

### What is sent

To the provider you chose, at every step of a task: your request as text (your phone's speech service turns your voice
into text first), a picture of the screen with password fields blacked out, the element list, the app in front, and what
Jarvis did so far and what you answered. Never: anything from a blocked app or a private screen, a password field's
text, audio, or your key to anyone but that provider. With a server on your own network or on the phone, nothing goes
to a cloud provider unless that server sends it on. Jarvis for Android has **no activity tracking**: it is the agent
only, keeps no record of what you do, and makes no network call to Ferrata Labs. See [PRIVACY.md](PRIVACY.md).

### Known limitations

- **Sideloaded only.** It is not on Google Play, which restricts apps that use the Accessibility service this way.
- **Some apps block it.** Apps can hide their content from accessibility or block screenshots; Jarvis cannot see or act
  in those, and says so.
- **Tested on an emulator, not yet on a physical phone.** CI runs it on an Android 13 emulator: from the home screen it
  opens Settings and navigates to the screen a scripted model chose from the real screen, and a gated Send stops and
  waits for confirmation.
- **The model must accept images.** Text-only models cannot see the screen.
- **Voice quality depends on your phone's speech service** (and on-device recognition, where the phone offers it).
  Listening for "stop" while Jarvis works uses the same service, which may play its listening tone.
- No ChatGPT sign-in, no MCP, no "Show it once" recordings and no activity dashboard on Android.

## Permissions (macOS)

Each is your choice, in System Settings, Privacy & Security. Jarvis does what it can with what you allow and says what
it cannot.

| Permission | Why |
|---|---|
| Accessibility | To read buttons and fields, to click, type, press keys and scroll, and to notice Esc twice. Without it, Jarvis plans but cannot act. |
| Screen Recording | To send a picture of the screen to your model. Hidden apps and private windows are left out. |
| Automation | To read which site is open in your browser (the domain only), for your activity record. |
| Microphone | For push to talk and active voice sessions. Typing always works. |

## Set up

Open Jarvis from Applications. Until setup is finished it shows a window and a Dock icon; then it lives in the menu
bar as a small viewfinder. Opening it again from Applications, Spotlight or the Dock always brings its window back.
Setup is four short steps:

1. **Which AI should Jarvis use?**
   - **ChatGPT:** sign in with your ChatGPT account, no key. Jarvis runs OpenAI's
     [Codex CLI](https://github.com/openai/codex), which keeps your sign-in itself; Jarvis never reads it.
   - **Claude:** use Jarvis from Claude Code or Claude Desktop. One Connect adds Jarvis's MCP server there, showing the
     command first, and Claude Desktop's settings are merged after a backup. **Anthropic does not offer Claude sign-in
     to other apps**, so a Claude plan uses Jarvis this way: Claude drives Jarvis.
   - **Something else:** an AI on this Mac (Ollama, LM Studio, or any OpenAI-compatible server), your own key
     (OpenAI, Anthropic, Gemini, OpenRouter), or the demo.
2. **What Jarvis sends:** three or four plain lines for what you chose, and "I understand".
3. **Let Jarvis see and use your screen:** Screen Recording and Accessibility for Jarvis, with live status and a button
   to each System Settings pane. "Skip for now" leaves Jarvis recording activity only.
4. **You're set:** where the icon is (and a note if a full menu bar hides it behind the camera notch), the
   Control-Option-Space shortcut, Dry run or Drive, and a box for your first request.

Settings in the menu reopens the same steps. In a terminal:

```
jarvis setup                                  # opens the running app's setup window (or opens the app)
jarvis login chatgpt                          # sign in with ChatGPT, through Codex
jarvis connect                                # add Jarvis to Claude Code, Codex and Claude Desktop (asks for each)
jarvis model use anthropic:claude-opus-5-5    # or codex, compatible, openai, gemini, openrouter, demo
jarvis model key anthropic                    # saved in the macOS keychain; never shown, never logged
jarvis model url compatible http://127.0.0.1:11434/v1
jarvis disclose anthropic                     # exactly what is sent there
```

Model ids are configuration: use any model your provider offers (for Codex, empty means Codex's own default). Before the first task with a provider, Jarvis tells
you plainly what it sends there, and you say yes.

## Modes

| Mode | What it does |
|---|---|
| **Dry run** | Looks at the screen, asks the model for a plan, checks every step against the gate, and acts on nothing. The default in the terminal. |
| **Drive** | Acts, one step at a time, with a fresh look at the screen after each. `--live` in the terminal. |
| **Guide** | Points at things on screen and explains. Never acts. `--guide` in the terminal. |

```
jarvis run "open TextEdit, then type hello"           # dry run
jarvis run "open TextEdit, then type hello" --live    # acts
jarvis run "where is the export button?" --guide
jarvis talk --live                                    # speak the task
```

Press **Control-Option-Space** anywhere and the **Jarvis panel** opens near the top of the screen. Hold the keys and
talk: with Mac speech selected, transcription happens locally and the resulting request goes to your chosen model, and you
see the words as you speak. Or type in the panel. The shortcut needs no permission, so it works even when a full menu
bar hides the icon.

Step 4 opens the floating panel with Go, even with an empty request. Start Talk is selected by default.
Uncheck it for a typing-only start. Talk stays on through quiet periods until you switch it off or close the panel.
With Mac speech, say “stop listening” to switch Talk off. Tap the shortcut to start a voice session. With Mac speech, answer questions aloud, say “say that again”
to hear a question or result, or correct the task while the model is planning. Say “stop” to cancel pending work.
A correction cannot undo an action already performed. After Jarvis finishes speaking, say “confirm” or “resume”
when the panel offers voice confirmation for a pause or simple browser hostname. Use the menu bar’s Mac voice
submenu to choose an installed voice. Choose model in the panel opens setup. Grok needs an OpenRouter key and
a supported model ID. Claude Desktop controls Jarvis through MCP, while Claude API powers the Jarvis panel. For sensitive actions, approve in the panel or say “not now”.
OpenAI and Gemini realtime voice use their own voice tools and turn handling.

The panel shows what Jarvis heard, its plan step by step, any question (answer it there and the same task goes on),
anything waiting for your yes, and the result. The mode is the large chip at the top with a one-click switch; a task
done in Dry run ends with "Planned only. Switch to Drive to do it." A request like "let's go" gets "What should I do?
For example: open Finder". The icon
shows what Jarvis is doing: idle, watching, listening, working, or waiting for you.

The model answers in a small command language, one command per line: `click`, `type`, `press`, `scroll`, `open`, `run`,
`wait`, `point`, `say`, `ask`, `done`. Anything else is ignored.

## The safety gate

The gate is code. Every command passes it, from the agent loop, the MCP server and replayed recordings alike.

- **It asks you** before send, delete, pay, submit, post or approve, and before any typing into a password field. It
  also asks when it cannot read what a click is on. The question appears in a window of Jarvis's own, which ignores
  any click Jarvis itself made; "Not now" is the default.
- **Commands come only from an allow list,** by name, run directly with checked arguments. Never a shell.
- **Stop at once:** press Esc twice. **Take over:** touch the mouse or keyboard and Jarvis pauses until you say go on.
  If Jarvis cannot watch for these, it does not act.
- **Every action is logged** as decided, executed and settled, under an idempotency key, so a retry never acts twice.

### The policy file

A JSON file sets allowed apps, allowed commands, what always waits, and apps hidden from capture. Yours is
`~/Library/Application Support/Jarvis/policy.json`. An IT team can push one to
`/Library/Application Support/Jarvis/policy.json` (Windows `%ProgramData%\Jarvis\policy.json`, Linux
`/etc/jarvis/policy.json`). The managed file can only tighten, and `"locked": true` ignores the person's file.

```json
{
  "version": 1,
  "allowedApps": ["TextEdit", "Safari", "Mail"],
  "hiddenApps": ["Messages", "1Password"],
  "alwaysWait": ["open_app", "run"],
  "waitWords": ["book flight"],
  "allowedProviders": ["anthropic", "compatible"],
  "allowedCommands": [
    { "name": "open-url", "program": "/usr/bin/open", "args": [], "extraArgs": { "allowed": true, "pattern": "https://[^\\s]+", "max": 1 }, "description": "Open a web address." }
  ],
  "activity": { "enabled": true, "sites": true, "idleAfterSeconds": 120, "excludeApps": ["Messages"] }
}
```

`alwaysWait` takes `send`, `delete`, `pay`, `submit`, `post`, `approve`, `password` (these seven always wait, whatever
the file says), and `run`, `open_app`, `type`, `key`, `click`, `scroll`, or `any`. `jarvis policy` shows the policy in
force and where each part came from.

## MCP

```
jarvis mcp            # dry run: tools that act say what they would do
jarvis mcp --live     # tools act, through the gate
```

`jarvis connect` (or Connect in setup) adds it to Claude Code, Codex and Claude Desktop for you. By hand, in an MCP
client's configuration:

```json
{ "mcpServers": { "jarvis": { "command": "jarvis", "args": ["mcp", "--live"] } } }
```

Tools: `screenshot`, `screen_elements`, `click`, `type`, `key`, `scroll`, `open_app`, `activity_summary`, `run_task`.
Confirmations go to you, in Jarvis's window, never to the model that called the tool.

## Activity

Jarvis records, on your computer only: the app in front, the site's domain in a supported browser, and active and idle
time. From that: time by app and by site, focus sessions (ten minutes or more in one app), app switches per hour, a
timeline of the day, and the time Jarvis worked for you, with your turns and its turns for each task.

```
jarvis watch                                   # record while this runs (the menu bar app records when "Watch my activity" is on)
jarvis today                                   # the day in plain words
jarvis dashboard                               # the dashboard, on 127.0.0.1
jarvis export --format csv --from 2026-12-01 --to 2026-12-19 --out activity.csv
```

It never records what you type, window titles or your clipboard. See [PRIVACY.md](PRIVACY.md) for exactly what is
captured and what is sent.

## Show it once, it repeats it (preview)

```
jarvis teach record invoice              # do the task; Esc twice ends the recording
jarvis teach replay invoice --input "Acme" --input "1,200" --live
```

A recording keeps the app, the element and the action, from accessibility, and how many characters you typed, not what.
Add `--capture-text` to keep typed text for that one recording (never from a password field); Jarvis says so when the
recording starts. A replay goes through your model and the gate like any other task, with the new inputs given to the
typed steps in order.

## Bring Jarvis to your business

[Bring Jarvis to your business](https://ferratalabs.ai/contact/?utm_source=jarvis&utm_medium=product&utm_campaign=parallax). If several people repeat a task, ask about a Parallax pilot.
Start with one workflow, identify who checks exceptions and measure how long review takes.
Opening the link sends no activity history, screenshots or recordings. You choose what to describe.

## Contributing, security, license

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md). Licensed under the Apache License 2.0; see
[LICENSE](LICENSE) and [NOTICE](NOTICE).
