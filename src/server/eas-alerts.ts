// -----------------------------------------------------------------------------
// Emergency alerts: what's shared between the scheduler (eas.ts: polls the
// National Weather Service, writes the state file) and the alert stream process
// (eas-stream.ts: turns the state file into the live overlay next composites).
// -----------------------------------------------------------------------------
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The alert stream's code, as a hash: the scheduler replaces a stream process
 *  started from older code (it outlives scheduler restarts and updates). */
export function streamVersion(): string {
  const h = createHash("sha1");
  for (const f of ["./eas-stream.js", "./eas-alerts.js"]) { try { h.update(readFileSync(fileURLToPath(new URL(f, import.meta.url)))); } catch { h.update(f); } }
  return h.digest("hex").slice(0, 12);
}

/** Alert settings (the "easConfig" setting). */
export interface EasConfig {
  enabled: boolean;
  /** where alerts are checked for (a point; NWS finds the zones and counties around it) */
  lat: number | null;
  lon: number | null;
  /** the place name NWS gave for the point, shown on the page */
  place: string;
  /** "point": alerts whose area covers the point (storm warnings are drawn around the
   *  storm's path, so one for the county can miss it); "county": everything for the
   *  point's county, plus its forecast and fire weather zones */
  area: "point" | "county";
  /** the county and zone codes for "county" (from NWS, looked up when the point changes) */
  zones: string[];
  /** the point `zones` were looked up for ("lat,lon") */
  zonesFor: string;
  /** the least severe alert that goes on screen */
  minSeverity: "Extreme" | "Severe" | "Moderate" | "Minor";
  /** how often NWS is asked (seconds) */
  pollSec: number;
  /** where the banner sits */
  position: "bottom" | "top";
  /** seconds each alert stays up when several are active */
  rotateSec: number;
  /** seconds each page of a long alert's text stays up (its text runs on in pages) */
  pageSec: number;
  /** like a weather crawl: on for showSec as soon as an alert starts, then off for hideSec,
   *  repeating until it ends (hideSec 0 = on the whole time) */
  showSec: number;
  hideSec: number;
  /** an alert active this long (seconds; 0: never) is old news: it's then off for
   *  agedHideSec at a time instead of hideSec */
  agedAfterSec: number;
  agedHideSec: number;
  /** optional contact (email or site) sent to NWS in the User-Agent, as they ask */
  contact: string;
  /** the alert stream port; 0 = the scheduler's port + 5 */
  streamPort: number;
  /** keep the alert stream running after alerts are turned off (built channels still use it until rebuilt) */
  keepStream: boolean;
}

export const EAS_DEFAULTS: EasConfig = {
  enabled: false, lat: null, lon: null, place: "", area: "point", zones: [], zonesFor: "", minSeverity: "Severe", pollSec: 60, position: "bottom", rotateSec: 12,
  pageSec: 8, showSec: 60, hideSec: 300, agedAfterSec: 3600, agedHideSec: 1800, contact: "", streamPort: 0, keepStream: false,
};

export const SEVERITIES = ["Extreme", "Severe", "Moderate", "Minor"] as const;
export const severityRank = (s: string): number => { const i = SEVERITIES.indexOf(s as any); return i < 0 ? SEVERITIES.length : i; };

/** Civil alerts officials send through NWS (AMBER, evacuations, shelter in place…). They
 *  often come with severity "Unknown", so they're shown whatever the severity setting. */
const CIVIL = /civil (emergency|danger)|shelter in place|evacuation|law enforcement|child abduction|blue alert|hazardous materials|radiological|nuclear power|911 telephone|local area emergency/i;
export const isCivil = (event: string): boolean => CIVIL.test(event);

/** Whether an alert passes the severity setting: civil alerts always do, and "Unknown"
 *  (or a missing severity) counts as the least severe, so "everything" includes it. */
export const passesSeverity = (event: string, severity: string, min: string): boolean =>
  isCivil(event) || (severityRank(severity) < SEVERITIES.length ? severityRank(severity) <= severityRank(min) : severityRank(min) === SEVERITIES.length - 1);

/** One alert as the card draws it (display-ready: times already in the scheduler's zone). */
export interface AlertCard {
  id: string;
  event: string;      // "Tornado Warning"
  severity: string;   // Extreme / Severe / Moderate / Minor / Unknown
  area: string;       // "Dallas, TX; Tarrant, TX"
  until: string;      // "until 9:45 PM" ("" when open-ended)
  headline: string;   // one or two sentences
  /** the whole text the banner pages through (headline, description, what to do) */
  text?: string;
  /** when the alert was first issued (kept when NWS updates it): old ones show less often */
  since?: number;
  test?: boolean;
}

/** The state file the alert stream reads. */
export interface EasState {
  alerts: AlertCard[];
  position: "bottom" | "top";
  rotateSec: number;
  pageSec?: number;
  /** the on/off cycle (EasConfig), counted from cycleStart: when the newest alert came in */
  showSec?: number;
  hideSec?: number;
  cycleStart?: number;
  agedAfterSec?: number;
  agedHideSec?: number;
  updatedAt: number;
}

/** Banner height for an output size (the layer is the banner, not the whole frame). */
export const bannerHeight = (h: number) => Math.max(120, Math.round(h * 0.3) & ~1);

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Break text into lines that fit `maxChars` (an estimate from the font size), all of them. */
function wrapAll(text: string, maxChars: number): string[] {
  const lines: string[] = [];
  let cur = "";
  for (const w of text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean)) {
    if (!cur) cur = w;
    else if ((cur + " " + w).length <= maxChars) cur += " " + w;
    else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  return lines;
}

/** Break text into lines that fit `maxChars` (an estimate from the font size), at most `maxLines`. */
function wrap(text: string, maxChars: number, maxLines: number): string[] {
  const words = text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    if (!cur) cur = w;
    else if ((cur + " " + w).length <= maxChars) cur += " " + w;
    else { lines.push(cur); cur = w; if (lines.length === maxLines) break; }
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  if (lines.length === maxLines && words.join(" ").length > lines.join(" ").length) {
    const last = lines[maxLines - 1];
    lines[maxLines - 1] = (last.length > maxChars - 1 ? last.slice(0, maxChars - 1) : last).replace(/[\s,.;:]+$/, "") + "…";
  }
  return lines;
}

const FONT = `Arial, Helvetica, "Liberation Sans", "DejaVu Sans", sans-serif`;

/** Lines of body text on one page of the banner. */
const PAGE_LINES = 3;
const cardLayout = (w: number, h: number) => {
  const bh = bannerHeight(h);
  const u = bh / 324; // drawn for a 1080p banner, scaled
  const pad = Math.round(36 * u), bodySize = Math.round(34 * u);
  return { bh, u, pad, bodySize, charsPerLine: Math.max(20, Math.floor((w - pad * 2) / (bodySize * 0.5))) };
};

/** An alert's whole text (`text`, or the short headline from an older scheduler), as
 *  pages of up to PAGE_LINES lines for a `w`×`h` output. Always at least one page. */
export function cardPages(a: AlertCard, w: number, h: number): string[][] {
  const lines = wrapAll(a.text || a.headline, cardLayout(w, h).charsPerLine);
  const pages: string[][] = [];
  for (let i = 0; i < lines.length; i += PAGE_LINES) pages.push(lines.slice(i, i + PAGE_LINES));
  return pages.length ? pages : [[]];
}

/** One run through the alerts: each for `rotateSec`, or, when its text runs over a page,
 *  a page at a time for `pageSec` each. */
export interface ShowPlan { slots: { alert: number; page: number; ms: number }[]; totalMs: number; }
export function showPlan(pageCounts: number[], s: Pick<EasState, "rotateSec" | "pageSec">): ShowPlan {
  const rotateMs = Math.max(3, s.rotateSec || EAS_DEFAULTS.rotateSec) * 1000, pageMs = Math.max(3, s.pageSec || EAS_DEFAULTS.pageSec) * 1000;
  const slots: ShowPlan["slots"] = [];
  pageCounts.forEach((n, alert) => {
    if (n === 1) slots.push({ alert, page: 0, ms: rotateMs });
    else for (let page = 0; page < n; page++) slots.push({ alert, page, ms: pageMs });
  });
  return { slots, totalMs: slots.reduce((t, x) => t + x.ms, 0) };
}

/** The parts of the state (or settings) the on/off cycle runs on. Missing ones (a state
 *  file written by an older scheduler) mean the defaults. */
type CycleSettings = Pick<EasState, "rotateSec" | "pageSec" | "showSec" | "hideSec" | "agedAfterSec" | "agedHideSec" | "cycleStart">;

/** One time the banner comes on: which alerts it shows (indexes), from when to when, and
 *  when it comes on next. */
export interface Stretch { alerts: number[]; plan: ShowPlan; start: number; end: number; next: number; }

/** The latest stretch to have started by `at` (null: none has). Every alert shows at
 *  cycleStart, then each comes back after its own time off: hideSec, or agedHideSec once
 *  it's been active for agedAfterSec. So an old alert sits out most of the times a newer
 *  one comes on. Worked out from cycleStart each time, so every channel agrees. */
export function stretchAt(alerts: Pick<AlertCard, "since">[], pageCounts: number[], s: CycleSettings, at: number): Stretch | null {
  if (!alerts.length) return null;
  const show = (s.showSec ?? EAS_DEFAULTS.showSec) * 1000, hide = (s.hideSec ?? EAS_DEFAULTS.hideSec) * 1000;
  const agedAfter = (s.agedAfterSec ?? EAS_DEFAULTS.agedAfterSec) * 1000, agedHide = Math.max(hide, (s.agedHideSec ?? EAS_DEFAULTS.agedHideSec) * 1000);
  // (no cycleStart: count from midnight, not through every cycle since 1970)
  let start = s.cycleStart || Math.floor(at / 86_400_000) * 86_400_000;
  if (at < start) return null;
  const all = alerts.map((_, i) => i);
  if (hide <= 0) return { alerts: all, plan: showPlan(pageCounts, s), start, end: Infinity, next: Infinity };
  const due = alerts.map(() => start);
  for (;;) {
    // one due before the next regular showing joins this one, rather than coming on alone
    const on = all.filter((i) => due[i] <= start + hide);
    const plan = showPlan(on.map((i) => pageCounts[i]), s);
    // long enough to page through every alert, so long text is shown to the end
    const end = start + Math.max(show, plan.totalMs);
    for (const i of on) due[i] = end + (agedAfter > 0 && end - (alerts[i].since ?? end) >= agedAfter ? agedHide : hide);
    const next = Math.min(...due);
    if (at < next) return { alerts: on, plan, start, end, next };
    start = next;
  }
}

/** What's on screen at `at` during a stretch (null: none; it's in its time off). `alert`
 *  counts within the stretch's own alerts. Starts at the first alert's first page. */
export function slotAt(st: Stretch | null, at: number): ShowPlan["slots"][number] | null {
  if (!st || at < st.start || at >= st.end || !st.plan.slots.length) return null;
  let t = (at - st.start) % st.plan.totalMs;
  for (const x of st.plan.slots) { if (t < x.ms) return x; t -= x.ms; }
  return st.plan.slots[0];
}

/** The alert banner as SVG, `w` × `bannerHeight(h)`. `index`/`count` number the alerts when
 *  several rotate; `page` is which page of a long alert's text (see cardPages). */
export function alertCardSvg(a: AlertCard, w: number, h: number, index = 0, count = 1, page = 0): string {
  const { bh, u, pad, bodySize } = cardLayout(w, h);
  const headH = Math.round(84 * u);
  const titleSize = Math.round(46 * u), metaSize = Math.round(30 * u);
  const red = a.severity === "Extreme" || a.severity === "Severe" || a.test || isCivil(a.event) ? "#c1121f" : "#d97706";
  const label = a.test ? "TEST · EMERGENCY ALERT SYSTEM" : "EMERGENCY ALERT";
  const pages = cardPages(a, w, h);
  const p = Math.min(Math.max(0, page), pages.length - 1);
  const counter = [count > 1 ? `${index + 1} of ${count}` : "", pages.length > 1 ? `page ${p + 1} of ${pages.length}` : ""].filter(Boolean).join(" · ");
  const body = pages[p];
  const meta = [a.area, a.until].filter(Boolean).join(" · ");
  const metaLine = wrap(meta, Math.floor((w - pad * 2) / (metaSize * 0.5)), 1)[0] ?? "";
  const y0 = headH + Math.round(52 * u);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${bh}" viewBox="0 0 ${w} ${bh}">
<rect x="0" y="0" width="${w}" height="${bh}" fill="#0b0f19" fill-opacity="0.92"/>
<rect x="0" y="0" width="${w}" height="${headH}" fill="${red}"/>
<text x="${pad}" y="${Math.round(headH * 0.68)}" font-family='${FONT}' font-size="${titleSize}" font-weight="bold" fill="#ffffff">${esc(`${label}: ${a.event.toUpperCase()}`)}</text>
${counter ? `<text x="${w - pad}" y="${Math.round(headH * 0.66)}" font-family='${FONT}' font-size="${metaSize}" fill="#ffffff" text-anchor="end">${esc(counter)}</text>` : ""}
<text x="${pad}" y="${y0}" font-family='${FONT}' font-size="${metaSize}" font-weight="bold" fill="#fbbf24">${esc(metaLine)}</text>
${body.map((l, i) => `<text x="${pad}" y="${y0 + Math.round((48 + i * 44) * u)}" font-family='${FONT}' font-size="${bodySize}" fill="#f1f5f9">${esc(l)}</text>`).join("\n")}
</svg>`;
}

/** The test alert (Emergency alerts → Show a test alert). */
export function testCard(untilText: string): AlertCard {
  return {
    id: "test", test: true, event: "Test", severity: "Severe", area: "This is only a test", until: untilText,
    headline: "This is a test of the emergency alert overlay. If this had been an actual emergency, the alert for your area would be shown here.",
  };
}
