# Security

Jarvis acts on people's computers, so we treat its safety gate and its privacy rules as security boundaries.

## Reporting a problem

Please report vulnerabilities privately by email to **hello@ferratalabs.ai** with "Security" in the subject, not in a public issue. Include what you found,
how to reproduce it, and what an attacker could do with it. We aim to acknowledge reports within three working days.

We especially want to hear about:

- any way for a model, a web page, a document on screen or an MCP client to get an action past the gate without the
  person's yes (send, delete, pay, submit, post, approve, typing into a password field);
- any way to run a program that is not on the allow list, or to pass it arguments its entry does not allow;
- a confirm window that can be answered by anything other than the person;
- anything captured, kept or sent that PRIVACY.md says is not;
- an API key appearing in a log, an error, a process list or a file of Jarvis's;
- the local dashboard answering a request from another site, or changing settings without its token;
- on Android: anything that gets a tap past the gate without the person's confirm, a way for a screen, a notification or
  a model to answer Jarvis's own confirm card, Jarvis reading or acting in a blocked app or a private screen, or a
  password field's text reaching a model.

## How the boundaries are built

- The gate (`src/agent/gate.ts`) is code that every action passes, from the agent loop, the MCP server and replays.
  The model's words never change a decision.
- Commands run only from the policy's allow list (`src/agent/run-command.ts`), by absolute path, without a shell.
- The person's own keyboard and mouse are watched during a live task; Jarvis's events carry a marker so they are told
  apart, and Jarvis's windows drop any event with that marker.
- A managed policy (pushed by IT, writable only by an administrator) can only tighten the person's.
- Keys live in the system keychain and reach it over standard input.
- On Android (`android/`), the same gate is Kotlin code (`core/Gate.kt`) that every command passes before the
  Accessibility service acts. Only an exact spoken phrase or the Allow button approves a gated action. Jarvis does not
  act in its own windows, so the model cannot answer its own confirm card. Blocked apps and `FLAG_SECURE` screens give
  the model nothing. API keys are encrypted with an Android Keystore key. The release APK is signed with a Ferrata Labs
  release key held outside the repository; its certificate is printed by the release workflow (`apksigner verify
  --print-certs`).

## Known limits

- The builds are unsigned until Ferrata Labs signs them with an Apple Developer ID and a Windows code-signing
  certificate. Verify the SHA-256 (`install.sh` does) and build from source if you prefer.
- Windows and Linux support is a preview and has not been run on real machines.
- Jarvis for Android is a preview, sideloaded, and tested on an emulator only. An Accessibility service can see and act
  across apps: install it only from the release, check its SHA-256, and turn it off under Settings, Accessibility when
  you are not using it. Some apps hide content from accessibility, and a screen picture shows whatever is on screen
  outside blocked apps and private screens.
- Safari does not report private windows; add Safari to `hiddenApps` if you browse privately in it.
- A screen picture shows whatever is on screen outside hidden apps and private windows. Hide what you do not want a
  model to see, or use a local model.
