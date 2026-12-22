/**
 * What Jarvis can do through an application's own scripting, in the background. This list is the whole surface: the
 * model picks an action by name and gives it arguments, and never writes a script itself. So the gate knows what each
 * one does. An action that sends, deletes or pays says so in `kinds`, and the person is asked, with exactly what would
 * go out, however it is carried out.
 *
 * Each script is fixed text run by macOS (`osascript`, JavaScript). Its arguments arrive on standard input as JSON, so a
 * message's words are never in a process list and can never be read as code. macOS asks the person once per
 * application before Jarvis may talk to it (the Automation permission).
 */
import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, normalize, sep } from "node:path";
import type { WaitKind } from "../policy.ts";
import type { Background } from "../platform/types.ts";

type Param = { type: "text" | "number" | "when" | "address" | "path"; required?: boolean; max?: number; about?: string };
export type Args = Record<string, unknown>;
export type AppAction = {
  id: string;
  /** The application, as the policy names it. "" when the arguments name it. */
  app: string;
  kinds: WaitKind[];
  about: string;
  params: Record<string, Param>;
  /** What it would do, in one line for the person. */
  says(a: Args): string;
  /** Everything that would go out, in full. */
  details?(a: Args): string;
  /** The body of a JavaScript for Automation function of `i` (the arguments). */
  script?: string;
  run?(a: Args, bg: Background): Promise<string>;
};

const s = (v: unknown) => (v === undefined || v === null ? "" : String(v));
const q = (v: unknown) => `"${s(v).replace(/\s+/g, " ").slice(0, 80)}"`;

/** Paths Jarvis works with: inside the person's home, nothing hidden and nothing in Library. */
export function homePath(v: unknown): string {
  const raw = s(v).trim();
  const p = normalize(raw === "~" ? homedir() : raw.startsWith("~/") ? join(homedir(), raw.slice(2)) : raw.startsWith("/") || /^[A-Za-z]:\\/.test(raw) ? raw : join(homedir(), raw));
  const home = homedir();
  if (p !== home && !p.startsWith(home + sep)) throw new Error("Jarvis only works with files inside your home folder.");
  const parts = p.slice(home.length).split(/[/\\]/).filter(Boolean);
  if (parts.some((x) => x.startsWith(".")) || /^library$/i.test(parts[0] ?? "")) throw new Error("Jarvis does not work with hidden files or your Library folder.");
  return p;
}

/** A web address: http or https, no sign-in details. */
export function webAddress(v: unknown): string {
  let u: URL;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s(v).trim()) ? s(v).trim() : `https://${s(v).trim()}`); } catch { throw new Error("That is not a web address."); }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("Only http and https addresses are opened.");
  if (u.username || u.password) throw new Error("Addresses with sign-in details are not opened.");
  return u.toString();
}

const SEARCH_HOSTS = new Set(["www.google.com", "google.com", "www.bing.com", "duckduckgo.com"]);
/** Whether an address carries more than a page to look at: data in it could be the person's, going to whoever runs the site. */
export function addressCarriesData(url: string): boolean {
  const u = new URL(url);
  if (SEARCH_HOSTS.has(u.hostname) && /^\/(search)?$/.test(u.pathname)) return false;
  return !!u.search || !!u.hash || url.length > 200;
}

const LIMIT = 6000;
const cut = (t: string) => (t.length > LIMIT ? `${t.slice(0, LIMIT)}\n(cut at ${LIMIT} characters)` : t);

const list: AppAction[] = [
  {
    id: "mail.recent", app: "Mail", kinds: ["app"], about: "the newest messages in the inbox: id, from, subject, date, read or not",
    params: { count: { type: "number", max: 20 } },
    says: () => "Read the newest messages in Mail's inbox",
    script: `const Mail = Application("Mail"); const box = Mail.inbox.messages; const n = Math.min(i.count || 10, box.length); const out = [];
for (let k = 0; k < n; k++) { const m = box[k]; out.push({ id: m.id(), from: m.sender(), subject: m.subject(), date: String(m.dateReceived()), read: m.readStatus() }); }
return out;`,
  },
  {
    id: "mail.read", app: "Mail", kinds: ["app"], about: "one inbox message's text, by the id mail.recent gave",
    params: { id: { type: "number", required: true } },
    says: () => "Read a message in Mail",
    script: `const m = Application("Mail").inbox.messages.byId(i.id); return { from: m.sender(), subject: m.subject(), text: String(m.content()).slice(0, 5000) };`,
  },
  {
    id: "mail.draft", app: "Mail", kinds: ["app"], about: "save a draft in Mail. It is not sent",
    params: { to: { type: "text", max: 500, about: "addresses, separated by commas" }, cc: { type: "text", max: 500 }, subject: { type: "text", required: true, max: 300 }, body: { type: "text", required: true, max: 20000 } },
    says: (a) => `Save a draft in Mail${a.to ? ` to ${s(a.to)}` : ""}: ${q(a.subject)}`,
    details: (a) => `To: ${s(a.to) || "(nobody yet)"}${a.cc ? `\nCc: ${s(a.cc)}` : ""}\nSubject: ${s(a.subject)}\n\n${s(a.body)}`,
    script: `const Mail = Application("Mail"); const split = (v) => String(v || "").split(",").map((x) => x.trim()).filter(Boolean);
const m = Mail.OutgoingMessage({ subject: i.subject, content: i.body, visible: false }); Mail.outgoingMessages.push(m);
split(i.to).forEach((a) => m.toRecipients.push(Mail.ToRecipient({ address: a }))); split(i.cc).forEach((a) => m.ccRecipients.push(Mail.CcRecipient({ address: a })));
m.save(); return { saved: "in Drafts" };`,
  },
  {
    id: "mail.send", app: "Mail", kinds: ["app", "send"], about: "send an email. Always asks the person first",
    params: { to: { type: "text", required: true, max: 500, about: "addresses, separated by commas" }, cc: { type: "text", max: 500 }, subject: { type: "text", required: true, max: 300 }, body: { type: "text", required: true, max: 20000 } },
    says: (a) => `Send an email to ${s(a.to)}: ${q(a.subject)}`,
    details: (a) => `To: ${s(a.to)}${a.cc ? `\nCc: ${s(a.cc)}` : ""}\nSubject: ${s(a.subject)}\n\n${s(a.body)}`,
    script: `const Mail = Application("Mail"); const split = (v) => String(v || "").split(",").map((x) => x.trim()).filter(Boolean);
const m = Mail.OutgoingMessage({ subject: i.subject, content: i.body, visible: false }); Mail.outgoingMessages.push(m);
split(i.to).forEach((a) => m.toRecipients.push(Mail.ToRecipient({ address: a }))); split(i.cc).forEach((a) => m.ccRecipients.push(Mail.CcRecipient({ address: a })));
if (m.send() === false) throw new Error("Mail did not send it."); return { sent: true };`,
  },
  {
    id: "calendar.events", app: "Calendar", kinds: ["app"], about: "events between two times, in every calendar",
    params: { from: { type: "when", required: true }, to: { type: "when", required: true } },
    says: (a) => `Read your calendar from ${s(a.from)} to ${s(a.to)}`,
    script: `const Cal = Application("Calendar"); const from = new Date(i.from), to = new Date(i.to); const out = [];
Cal.calendars().forEach((c) => { c.events.whose({ _and: [{ startDate: { _greaterThanEquals: from } }, { startDate: { _lessThan: to } }] })().forEach((e) => { if (out.length < 60) out.push({ id: e.uid(), calendar: c.name(), title: e.summary(), start: String(e.startDate()), end: String(e.endDate()) }); }); });
return out;`,
  },
  {
    id: "calendar.add", app: "Calendar", kinds: ["app"], about: "add an event. No one is invited",
    params: { title: { type: "text", required: true, max: 300 }, start: { type: "when", required: true }, end: { type: "when", required: true }, calendar: { type: "text", max: 100 }, location: { type: "text", max: 300 }, notes: { type: "text", max: 5000 } },
    says: (a) => `Add ${q(a.title)} to your calendar, ${s(a.start).replace("T", " ")} to ${s(a.end).replace("T", " ")}`,
    details: (a) => [`Title: ${s(a.title)}`, `Start: ${s(a.start)}`, `End: ${s(a.end)}`, a.calendar ? `Calendar: ${s(a.calendar)}` : "", a.location ? `Where: ${s(a.location)}` : "", s(a.notes)].filter(Boolean).join("\n"),
    script: `const Cal = Application("Calendar"); const cals = Cal.calendars().filter((c) => c.writable()); const c = i.calendar ? cals.find((x) => x.name().toLowerCase() === i.calendar.toLowerCase()) : cals[0];
if (!c) throw new Error(i.calendar ? "There is no calendar called " + i.calendar + " that can be changed." : "There is no calendar that can be changed.");
const p = { summary: i.title, startDate: new Date(i.start), endDate: new Date(i.end) }; if (i.location) p.location = i.location; if (i.notes) p.description = i.notes;
const e = Cal.Event(p); c.events.push(e); return { added: true, calendar: c.name(), id: e.uid() };`,
  },
  {
    id: "calendar.delete", app: "Calendar", kinds: ["app", "delete"], about: "delete an event by the id calendar.events gave. Always asks",
    params: { id: { type: "text", required: true, max: 200 }, title: { type: "text", required: true, max: 300, about: "the event's title, which must match" } },
    says: (a) => `Delete the event ${q(a.title)} from your calendar`,
    script: `const Cal = Application("Calendar"); for (const c of Cal.calendars()) { const hit = c.events.whose({ uid: i.id })(); if (hit.length) { if (hit[0].summary() !== i.title) throw new Error("That event has a different title."); Cal.delete(hit[0]); return { deleted: true }; } } throw new Error("That event was not found.");`,
  },
  {
    id: "reminders.list", app: "Reminders", kinds: ["app"], about: "reminders that are not done, in one list or all",
    params: { list: { type: "text", max: 100 } },
    says: () => "Read your open reminders",
    script: `const R = Application("Reminders"); const out = []; R.lists().filter((l) => !i.list || l.name().toLowerCase() === i.list.toLowerCase()).forEach((l) => { l.reminders.whose({ completed: false })().forEach((r) => { if (out.length < 80) out.push({ id: r.id(), list: l.name(), title: r.name(), due: r.dueDate() ? String(r.dueDate()) : null }); }); }); return out;`,
  },
  {
    id: "reminders.add", app: "Reminders", kinds: ["app"], about: "add a reminder",
    params: { title: { type: "text", required: true, max: 300 }, due: { type: "when" }, list: { type: "text", max: 100 }, notes: { type: "text", max: 5000 } },
    says: (a) => `Add the reminder ${q(a.title)}${a.due ? `, due ${s(a.due).replace("T", " ")}` : ""}`,
    script: `const R = Application("Reminders"); const l = i.list ? R.lists().find((x) => x.name().toLowerCase() === i.list.toLowerCase()) : R.defaultList(); if (!l) throw new Error("There is no list called " + i.list + ".");
const p = { name: i.title }; if (i.due) { p.dueDate = new Date(i.due); p.remindMeDate = new Date(i.due); } if (i.notes) p.body = i.notes; l.reminders.push(R.Reminder(p)); return { added: true, list: l.name() };`,
  },
  {
    id: "reminders.complete", app: "Reminders", kinds: ["app"], about: "mark a reminder done, by the id reminders.list gave",
    params: { id: { type: "text", required: true, max: 200 } },
    says: () => "Mark a reminder as done",
    script: `const r = Application("Reminders").reminders.byId(i.id); r.completed = true; return { done: r.name() };`,
  },
  {
    id: "notes.list", app: "Notes", kinds: ["app"], about: "the newest notes: id and name. Locked notes are left out",
    params: { count: { type: "number", max: 50 } },
    says: () => "List your notes",
    script: `const N = Application("Notes"); return N.notes().slice(0, i.count || 20).filter((n) => !n.passwordProtected()).map((n) => ({ id: n.id(), name: n.name() }));`,
  },
  {
    id: "notes.read", app: "Notes", kinds: ["app"], about: "one note's text, by the id notes.list gave",
    params: { id: { type: "text", required: true, max: 300 } },
    says: () => "Read a note",
    script: `const n = Application("Notes").notes.byId(i.id); if (n.passwordProtected()) throw new Error("That note is locked."); return { name: n.name(), text: String(n.plaintext()).slice(0, 5000) };`,
  },
  {
    id: "notes.add", app: "Notes", kinds: ["app"], about: "make a new note",
    params: { title: { type: "text", required: true, max: 300 }, body: { type: "text", required: true, max: 20000 } },
    says: (a) => `Make the note ${q(a.title)}`,
    details: (a) => `${s(a.title)}\n\n${s(a.body)}`,
    script: `const N = Application("Notes"); const esc = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const html = "<h1>" + esc(i.title) + "</h1>" + String(i.body).split("\\n").map((l) => "<div>" + (esc(l) || "<br>") + "</div>").join(""); N.defaultAccount().defaultFolder().notes.push(N.Note({ body: html })); return { added: true };`,
  },
  {
    id: "messages.send", app: "Messages", kinds: ["app", "send"], about: "send a text message. Always asks the person first",
    params: { to: { type: "text", required: true, max: 100, about: "a phone number or email address" }, text: { type: "text", required: true, max: 5000 } },
    says: (a) => `Send a message to ${s(a.to)}`,
    details: (a) => `To: ${s(a.to)}\n\n${s(a.text)}`,
    script: `const M = Application("Messages"); const acc = M.accounts.whose({ serviceType: "iMessage" })(); if (!acc.length) throw new Error("Messages has no iMessage account."); const who = acc[0].participants.whose({ handle: i.to })(); if (!who.length) throw new Error("Messages has no conversation with " + i.to + "."); M.send(i.text, { to: who[0] }); return { sent: true };`,
  },
  {
    id: "safari.page", app: "Safari", kinds: ["app"], about: "the text of the page open in Safari, even behind other windows",
    params: {},
    says: () => "Read the page open in Safari",
    script: `const S = Application("Safari"); const d = S.documents(); if (!d.length) throw new Error("Safari has no page open."); return { address: d[0].url(), text: String(d[0].text()).slice(0, 5500) };`,
  },
  {
    id: "browser.open", app: "", kinds: ["app"], about: "open a web address in a browser, in the background",
    params: { url: { type: "address", required: true, max: 2000 }, browser: { type: "text", max: 60 } },
    says: (a) => `Open ${s(a.url).slice(0, 120)}${a.browser ? ` in ${s(a.browser)}` : ""}`,
    details: (a) => s(a.url),
    run: async (a, bg) => {
      if (!bg.openAddress) throw new Error("Opening an address in the background is not available here.");
      await bg.openAddress(webAddress(a.url), a.browser ? s(a.browser) : null);
      return "Opened in the background. Use look to see the page once it has loaded.";
    },
  },
  {
    id: "music.play", app: "Music", kinds: ["app"], about: "play; with a playlist, play that playlist",
    params: { playlist: { type: "text", max: 200 } },
    says: (a) => (a.playlist ? `Play ${q(a.playlist)} in Music` : "Play in Music"),
    script: `const M = Application("Music"); if (i.playlist) { const p = M.playlists().find((x) => x.name().toLowerCase() === i.playlist.toLowerCase()); if (!p) throw new Error("There is no playlist called " + i.playlist + "."); M.play(p); } else M.play(); return { playing: true };`,
  },
  { id: "music.pause", app: "Music", kinds: ["app"], about: "pause", params: {}, says: () => "Pause Music", script: `Application("Music").pause(); return { paused: true };` },
  { id: "music.next", app: "Music", kinds: ["app"], about: "next track", params: {}, says: () => "Skip to the next track", script: `Application("Music").nextTrack(); return { next: true };` },
  {
    id: "files.list", app: "Finder", kinds: ["app"], about: "the names in a folder inside the person's home, newest first",
    params: { folder: { type: "path", required: true } },
    says: (a) => `List ${s(a.folder)}`,
    run: async (a) => {
      const dir = homePath(a.folder);
      const names = readdirSync(dir).filter((n) => !n.startsWith(".")).map((n) => { try { const st = lstatSync(join(dir, n)); return { n, at: st.mtimeMs, d: st.isDirectory() }; } catch { return { n, at: 0, d: false }; } });
      return names.sort((x, y) => y.at - x.at).slice(0, 200).map((x) => (x.d ? `${x.n}/` : x.n)).join("\n") || "(empty)";
    },
  },
  {
    id: "files.new-folder", app: "Finder", kinds: ["app"], about: "make a folder inside the person's home",
    params: { folder: { type: "path", required: true } },
    says: (a) => `Make the folder ${s(a.folder)}`,
    run: async (a) => { mkdirSync(homePath(a.folder)); return "Made."; },
  },
  {
    id: "files.move", app: "Finder", kinds: ["app"], about: "move or rename a file or folder. Never replaces anything",
    params: { from: { type: "path", required: true }, to: { type: "path", required: true } },
    says: (a) => `Move ${s(a.from)} to ${s(a.to)}`,
    run: async (a) => {
      const from = homePath(a.from);
      let to = homePath(a.to);
      if (existsSync(to) && lstatSync(to).isDirectory()) to = join(to, basename(from));
      if (existsSync(to)) throw new Error(`${to} already exists. Nothing was moved.`);
      renameSync(from, to);
      return `Moved to ${to}.`;
    },
  },
  {
    id: "files.trash", app: "Finder", kinds: ["app", "delete"], about: "move a file or folder to the Trash. Always asks",
    params: { path: { type: "path", required: true } },
    says: (a) => `Move ${s(a.path)} to the Trash`,
    run: async (a, bg) => { if (!bg.script) throw new Error("Moving to the Trash is not available here."); return bg.script(wrap(`Application("Finder").delete(Path(i.path)); return { trashed: true };`), { path: homePath(a.path) }); },
  },
];

export const APP_ACTIONS: ReadonlyMap<string, AppAction> = new Map(list.map((a) => [a.id, a]));

/** The script macOS runs: the arguments are read from standard input, and what it returns is printed as JSON. */
export function wrap(body: string): string {
  return `ObjC.import("Foundation");
function run() {
  const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  const i = JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding)));
  const out = (function (i) { ${body} })(i);
  return JSON.stringify(out === undefined ? { ok: true } : out);
}`;
}

const WHEN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;

/** Check an action's arguments against its shape. Returns the reason in plain words when they do not fit. */
export function checkAction(action: string, args: Args): { action: AppAction; app: string | null } | { error: string } {
  const a = APP_ACTIONS.get(action);
  if (!a) return { error: `"${action}" is not one of Jarvis's app actions.` };
  const unknown = Object.keys(args).filter((k) => !(k in a.params));
  if (unknown.length) return { error: `${action} does not take ${unknown.join(", ")}.` };
  for (const [k, p] of Object.entries(a.params)) {
    const v = args[k];
    if (v === undefined || v === null || v === "") { if (p.required) return { error: `${action} needs ${k}.` }; continue; }
    if (p.type === "number") { if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || (p.max && v > p.max)) return { error: `${action}: ${k} must be a number${p.max ? ` up to ${p.max}` : ""}.` }; continue; }
    if (typeof v !== "string") return { error: `${action}: ${k} must be text.` };
    if (v.length > (p.max ?? 1000)) return { error: `${action}: ${k} is too long.` };
    if (p.type === "when" && (!WHEN.test(v) || Number.isNaN(Date.parse(v)))) return { error: `${action}: ${k} must look like 2026-12-22T15:00 (this computer's time).` };
    try { if (p.type === "address") webAddress(v); if (p.type === "path") homePath(v); } catch (e) { return { error: (e as Error).message }; }
  }
  return { action: a, app: a.app || (args.browser ? s(args.browser) : null) };
}

/** The kinds of consequence this action has with these arguments. */
export function actionKinds(a: AppAction, args: Args): WaitKind[] {
  if (a.id === "browser.open" && addressCarriesData(webAddress(args.url))) return [...a.kinds, "submit"];
  return a.kinds;
}

export async function runAction(a: AppAction, args: Args, bg: Background): Promise<string> {
  if (a.run) return cut(await a.run(args, bg));
  if (!bg.script) throw new Error("App actions are not available on this computer.");
  return cut(await bg.script(wrap(a.script!), args));
}

/** The list the model reads. */
export function actionsText(bg: Background): string {
  return list.filter((a) => (a.run ? a.id !== "files.trash" || !!bg.script : !!bg.script) && (a.id !== "browser.open" || !!bg.openAddress)).map((a) => {
    const ps = Object.entries(a.params).map(([k, p]) => `${k}${p.required ? "" : "?"}${p.type === "when" ? " (2026-12-22T15:00)" : p.type === "number" ? " (number)" : p.about ? ` (${p.about})` : ""}`).join(", ");
    return `  ${a.id} {${ps}}: ${a.about}`;
  }).join("\n");
}
