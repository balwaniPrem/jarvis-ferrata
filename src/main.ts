#!/usr/bin/env node
/** Jarvis by Ferrata Labs. */
import { main } from "./cli.ts";

// Output piped into something that stopped reading (`jarvis doctor | head`) is not an error.
process.stdout.on("error", (e: NodeJS.ErrnoException) => { if (e.code === "EPIPE") process.exit(0); throw e; });

main(process.argv.slice(2)).then(
  (code) => { process.exitCode = code; },
  (e) => { process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`); process.exitCode = 1; },
);
