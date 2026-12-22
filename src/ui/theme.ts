/**
 * The look of every screen Jarvis draws (the dashboard, onboarding, confirm prompts): Ferrata Labs' warm monochrome.
 * Content is sharp; only small status chips and floating chrome are pill. No shadows, no gradients. Color appears
 * only where it carries meaning (pos, neg, warn).
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { resourcesDir } from "../paths.ts";

export const TOKENS = {
  ink: "#111111", slate: "#37352F", steel: "#6B6862", line: "#E8E6E1", line2: "#F1EFEB", surface: "#FFFFFF", canvas: "#F7F6F3",
  posBg: "#EDF3EC", posLine: "#CFE0CD", posInk: "#346538",
  negBg: "#FBECEC", negLine: "#E7CFCF", negInk: "#8F2F2D",
  warnBg: "#FBF6E9", warnLine: "#E6DCC0", warnInk: "#7A5C14",
} as const;

export const FONT_FILES = {
  archivo: "Archivo.woff2",
  plexSans: "IBM-Plex-Sans.woff2",
  plexMono400: "IBM-Plex-Mono-400.woff2",
  plexMono500: "IBM-Plex-Mono-500.woff2",
} as const;

/** @font-face rules. `inline` embeds the fonts (for a window with no server); otherwise they load from /fonts/. */
export function fontFaces(inline: boolean): string {
  const dir = resourcesDir();
  const src = (file: string) => {
    if (!inline) return `url(/fonts/${file}) format("woff2")`;
    const p = dir ? join(dir, "fonts", file) : null;
    return p && existsSync(p) ? `url(data:font/woff2;base64,${readFileSync(p).toString("base64")}) format("woff2")` : "local(none)";
  };
  return [
    `@font-face{font-family:"Archivo";font-weight:100 900;font-display:swap;src:${src(FONT_FILES.archivo)}}`,
    `@font-face{font-family:"IBM Plex Sans";font-weight:100 700;font-display:swap;src:${src(FONT_FILES.plexSans)}}`,
    `@font-face{font-family:"IBM Plex Mono";font-weight:400;font-display:swap;src:${src(FONT_FILES.plexMono400)}}`,
    `@font-face{font-family:"IBM Plex Mono";font-weight:500;font-display:swap;src:${src(FONT_FILES.plexMono500)}}`,
  ].join("\n");
}

export function baseCss(): string {
  const t = TOKENS;
  return `
:root{--ink:${t.ink};--slate:${t.slate};--steel:${t.steel};--line:${t.line};--line-2:${t.line2};--surface:${t.surface};--canvas:${t.canvas};
--pos-bg:${t.posBg};--pos-line:${t.posLine};--pos-ink:${t.posInk};--neg-bg:${t.negBg};--neg-line:${t.negLine};--neg-ink:${t.negInk};
--warn-bg:${t.warnBg};--warn-line:${t.warnLine};--warn-ink:${t.warnInk};
--display:"Archivo",system-ui,sans-serif;--body:"IBM Plex Sans",system-ui,sans-serif;--mono:"IBM Plex Mono",ui-monospace,monospace}
*{box-sizing:border-box;border-radius:0}
[hidden]{display:none !important}
html,body{margin:0;background:var(--canvas);color:var(--ink)}
body{font-family:var(--body);font-size:15px;line-height:1.6;-webkit-font-smoothing:antialiased}
h1,h2,h3{font-family:var(--display);color:var(--ink);text-wrap:balance;margin:0}
h1{font-weight:800;letter-spacing:-0.035em;line-height:1.08}
h2{font-weight:800;letter-spacing:-0.03em;line-height:1.15}
h3{font-weight:600;letter-spacing:-0.01em}
p{text-wrap:pretty;margin:0}
a{color:var(--ink)}
.label{font-family:var(--mono);font-size:11px;letter-spacing:0.14em;text-transform:uppercase;color:var(--steel)}
.num{font-family:var(--mono);font-variant-numeric:tabular-nums}
.muted{color:var(--steel)}
.chip{display:inline-flex;align-items:center;gap:6px;font-family:var(--mono);font-size:11px;letter-spacing:0.08em;text-transform:uppercase;
  padding:3px 10px;border:1px solid var(--line);background:var(--surface);color:var(--slate);border-radius:999px;white-space:nowrap;flex-shrink:0}
.chip.pos{background:var(--pos-bg);border-color:var(--pos-line);color:var(--pos-ink)}
.chip.neg{background:var(--neg-bg);border-color:var(--neg-line);color:var(--neg-ink)}
.chip.warn{background:var(--warn-bg);border-color:var(--warn-line);color:var(--warn-ink)}
.btn{display:inline-flex;align-items:center;justify-content:center;font-family:var(--body);font-weight:600;font-size:14px;
  padding:10px 18px;border:1px solid var(--ink);background:var(--ink);color:var(--surface);cursor:pointer;text-decoration:none}
.btn.secondary{background:var(--surface);color:var(--ink);border-color:var(--line)}
.btn:active{transform:translateY(1px)}
.grid{display:grid;gap:1px;background:var(--line);border:1px solid var(--line)}
.cell{background:var(--surface);padding:18px 20px}
input,select,textarea{font:inherit;border:1px solid var(--line);background:var(--surface);color:var(--ink);padding:9px 11px;width:100%}
select{-webkit-appearance:none;appearance:none;background:var(--surface) url("data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 width=%2710%27 height=%276%27%3E%3Cpath d=%27M0 0h10L5 6z%27 fill=%27%236B6862%27/%3E%3C/svg%3E") no-repeat right 12px center;padding-right:32px}
input:focus,select:focus,textarea:focus{outline:2px solid var(--ink);outline-offset:-1px}
`;
}

export function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** The Jarvis seal, the viewfinder: four corner brackets and a center square on a 14 grid, stroke 1.6, butt caps. */
export const SEAL_PATHS = '<path d="M2 5 V2 H5"/><path d="M9 2 H12 V5"/><path d="M12 9 V12 H9"/><path d="M5 12 H2 V9"/><rect x="5.6" y="5.6" width="2.8" height="2.8"/>';

export function seal(size = 16, color = "#111111"): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 14 14" aria-hidden="true"><g fill="none" stroke="${color}" stroke-width="1.6" stroke-linecap="butt" stroke-linejoin="miter">${SEAL_PATHS}</g></svg>`;
}

/**
 * The Jarvis app icon, by Ferrata's product rule: the Ferrata mark (cable and three unequal rungs, white on an ink
 * square) with the seal fused into its lower right corner on a white tile. Sharp corners.
 */
export function appIconSvg(size = 64): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64" role="img" aria-label="Jarvis"><rect width="64" height="64" fill="#111111"/><g transform="translate(9,9) scale(1.1)" stroke="#FFFFFF" stroke-width="2.6" stroke-linecap="square" fill="none"><path d="M4 27 V5"/><path d="M4 23 H20"/><path d="M4 16 H26"/><path d="M4 9 H16"/></g><rect x="38" y="38" width="22" height="22" fill="#FFFFFF" stroke="#111111" stroke-width="2"/><g transform="translate(41,41) scale(1.143)" fill="none" stroke="#111111" stroke-width="1.6" stroke-linecap="butt" stroke-linejoin="miter">${SEAL_PATHS}</g></svg>`;
}

/** The icon beside "Jarvis" in every header: the app icon. */
export function mark(size = 20): string {
  return appIconSvg(size);
}

export const BUSINESS_URL = "https://ferratalabs.ai/contact/?utm_source=jarvis&utm_medium=product&utm_campaign=parallax";
export const BUSINESS_LINE = "Does your team repeat this work? Ask Ferrata about mapping the steps, handoffs and approvals in Parallax. This link shares no activity or recordings.";
