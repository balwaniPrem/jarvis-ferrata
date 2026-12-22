/** Server-sent events, as the providers stream their answers: each `data:` line's JSON, in order. */
import type { FetchFn } from "./types.ts";

type Reply = Awaited<ReturnType<FetchFn>>;

/** Whether this reply really is a stream of events (a server may ignore the request to stream and answer whole). */
export const isStream = (r: Reply) => !!r.ok && !!r.body && /text\/event-stream/i.test(r.headers?.get("content-type") ?? "");

export async function* events(body: ReadableStream<Uint8Array>): AsyncGenerator<Record<string, unknown>> {
  const decoder = new TextDecoder();
  let buf = "";
  const take = function* (line: string) {
    const m = /^data:\s?(.*)$/.exec(line.replace(/\r$/, ""));
    if (!m || m[1] === "[DONE]" || !m[1]) return;
    try { yield JSON.parse(m[1]) as Record<string, unknown>; } catch { /* a keep-alive or a cut line: nothing to read */ }
  };
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buf += decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, nl); buf = buf.slice(nl + 1); yield* take(line); }
  }
  yield* take(buf + decoder.decode());
}

/** Read the whole answer, handing each piece on as it arrives. */
export async function collect(body: ReadableStream<Uint8Array>, piece: (e: Record<string, unknown>) => string, onText: (t: string) => void): Promise<string> {
  let all = "";
  for await (const e of events(body)) { const t = piece(e); if (t) { all += t; onText(t); } }
  return all;
}
