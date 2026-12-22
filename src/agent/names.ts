/** Application names, compared the way people say them; and which windows are Jarvis's own. */

/** "Finder", "finder", "Finder.app" and "Microsoft Word" against "Word" all count as the same application. */
export function sameApp(asked: string, front: string | null | undefined): boolean {
  if (!front) return false;
  const n = (x: string) => x.toLowerCase().replace(/\.app$/, "").trim();
  const a = n(asked), f = n(front);
  return a === f || f.endsWith(` ${a}`) || a.endsWith(` ${f}`);
}

/** Jarvis never acts in its own windows: a press there could answer its own question. */
export const isOwn = (app: string | null | undefined) => !!app && /^jarvis(\.app|-cli|-helper)?$/i.test(app.trim());
