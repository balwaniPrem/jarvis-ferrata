# Contributing

Thank you for helping. A few rules keep Jarvis safe and small.

## The ground rules

- **No runtime dependencies.** Node's standard library, `fetch`, and the small native helper per operating system.
  Development tools (TypeScript, esbuild, postject) are fine.
- **The gate is code.** Anything that acts goes through `act()` in `src/agent/act.ts`. Never add a path around it.
- **No shell.** Programs are run directly with argument lists (`src/platform/run.ts`).
- **The Platform interface is the whole surface** (`src/platform/types.ts`). Nothing may be added that returns what
  the person types, window titles or clipboard content.
- **Tests never touch the real screen and never call a paid API.** They use the fake platform
  (`src/platform/fake.ts`) and the demo model or a fake `fetch`.
- **Plain words.** Messages say what happened and what the person can do, in plain US English, with no em dashes.
- **The look.** Every screen Jarvis draws uses the tokens in `src/ui/theme.ts`: warm monochrome, sharp content, pill
  only for small status chips and floating chrome, no shadows, no gradients.

## Working on it

```
npm install
npm run typecheck
npm test
npm run build:helper   # macOS
./bin/jarvis doctor
```

Windows and Linux adapters are a preview. If you can run them on a real machine, reports are very welcome: say which
version of the system, which desktop, and what `jarvis doctor` printed.

## Pull requests

Keep them focused, with tests for what changed. By contributing you agree that your contribution is licensed under the
Apache License 2.0.
