/** The result's wording when the model opened an app the person did not name exactly. */
/**
 * When Jarvis opened an app whose name is not what the person said (they said "activity", it opened "Activity
 * Monitor"), the result says what was chosen, and offers Jarvis's own activity when that is what they may have meant.
 */
export function looseOpen(task: string, opened: string): { note: string; offerActivity: boolean } | null {
  const t = task.toLowerCase(), o = opened.toLowerCase();
  if (t.includes(o)) return null;
  return { note: `Opened ${opened}.`, offerActivity: /\bactivity\b/.test(t) };
}
