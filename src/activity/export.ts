/** Export the record for a range of days, as CSV (spans) or JSON (spans, turns and the day reports). */
import { dayReport } from "./report.ts";
import { dayOf, type Store } from "./store.ts";

export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let t = new Date(`${from}T12:00:00`).getTime();
  const end = new Date(`${to}T12:00:00`).getTime();
  while (t <= end && out.length < 366) { out.push(dayOf(t)); t += 86_400_000; }
  return out;
}

const cell = (v: unknown) => {
  const s = v === null || v === undefined ? "" : String(v);
  // A cell that starts like a formula is kept as text when the file is opened in a spreadsheet.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function toCsv(store: Store, from: string, to: string): string {
  const rows = [["date", "start", "end", "seconds", "app", "site", "idle", "private_window"].join(",")];
  for (const day of daysBetween(from, to)) {
    for (const s of store.spans(day)) {
      const secs = Math.round((Date.parse(s.end) - Date.parse(s.start)) / 1000);
      rows.push([day, s.start, s.end, secs, s.app, s.domain ?? "", s.idle ? "yes" : "no", s.private ? "yes" : "no"].map(cell).join(","));
    }
  }
  return rows.join("\n") + "\n";
}

export function toJson(store: Store, from: string, to: string): string {
  const days = daysBetween(from, to).map((date) => {
    const spans = store.spans(date), turns = store.turns(date);
    return { date, report: dayReport(date, spans, turns), spans, turns };
  });
  return JSON.stringify({ exportedAt: new Date().toISOString(), from, to, note: "Exported from Jarvis on this computer. Nothing in it was sent anywhere.", days }, null, 2) + "\n";
}
