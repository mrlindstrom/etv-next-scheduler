// -----------------------------------------------------------------------------
// Overlay animations: how each layer looks at a moment of its in / out
// transition. Pure maths with no Node imports, shared by the build's frame
// renderer (overlays.ts) and the designer's live preview (web), so what you
// preview is what airs.
// -----------------------------------------------------------------------------
export type AnimType =
  | "none" | "fade"
  | "wipe_left" | "wipe_right" | "wipe_up" | "wipe_down" | "expand" | "expand_v"
  | "slide_left" | "slide_right" | "slide_up" | "slide_down"
  | "fly_left" | "fly_right" | "fly_up" | "fly_down"
  | "pop" | "zoom" | "typewriter";
export type Ease = "smooth" | "snappy" | "bounce" | "linear";
export interface AnimStep { type: AnimType; duration?: number; delay?: number; ease?: Ease } // seconds
export interface LayerAnim { in?: AnimStep; out?: AnimStep }

/** Labels for the designer (in: "from", out: "to" — the same motion, reversed). */
export const ANIM_TYPES: { id: AnimType; label: string; textOnly?: boolean }[] = [
  { id: "none", label: "None (just appear)" },
  { id: "fade", label: "Fade" },
  { id: "wipe_left", label: "Wipe — left edge" },
  { id: "wipe_right", label: "Wipe — right edge" },
  { id: "wipe_up", label: "Wipe — bottom edge" },
  { id: "wipe_down", label: "Wipe — top edge" },
  { id: "expand", label: "Expand — from the middle (sideways)" },
  { id: "expand_v", label: "Expand — from the middle (up/down)" },
  { id: "slide_left", label: "Slide — from the left" },
  { id: "slide_right", label: "Slide — from the right" },
  { id: "slide_up", label: "Slide — from below" },
  { id: "slide_down", label: "Slide — from above" },
  { id: "fly_left", label: "Fly — off the left of the screen" },
  { id: "fly_right", label: "Fly — off the right of the screen" },
  { id: "fly_up", label: "Fly — off the bottom of the screen" },
  { id: "fly_down", label: "Fly — off the top of the screen" },
  { id: "pop", label: "Pop (springy grow)" },
  { id: "zoom", label: "Zoom (settle in)" },
  { id: "typewriter", label: "Typewriter (text)", textOnly: true },
];
export const EASES: { id: Ease; label: string }[] = [
  { id: "smooth", label: "Smooth" }, { id: "snappy", label: "Snappy" }, { id: "bounce", label: "Bounce" }, { id: "linear", label: "Linear" },
];

const AW = 1920, AH = 1080;
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
function ease(e: Ease | undefined, p: number): number {
  switch (e) {
    case "linear": return p;
    case "snappy": return p === 1 ? 1 : 1 - Math.pow(2, -10 * p);
    case "bounce": { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2); }
    default: return p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
  }
}
const stepMs = (s?: AnimStep) => (s && s.type !== "none" ? Math.max(0, (s.delay ?? 0) + (s.duration ?? 0.5)) * 1000 : 0);

/** When a layer is on screen within each appearance of its overlay: `at` seconds
 *  after the overlay appears, for `for` seconds (none: until the overlay goes off). */
export interface LayerAppear { at?: number; for?: number }
interface Geo { x: number; y: number; w: number; h: number; type: string; anim?: LayerAnim; appear?: LayerAppear; hold?: boolean }
/** How long the whole overlay takes to come in / go out (the slowest layer). */
export function animLengths(layers: Geo[]): { inMs: number; outMs: number } {
  return { inMs: Math.max(0, ...layers.map((l) => stepMs(l.anim?.in))), outMs: Math.max(0, ...layers.map((l) => stepMs(l.anim?.out))) };
}
export const isAnimated = (layers: Geo[]) => layers.some((l) => (l.anim?.in && l.anim.in.type !== "none") || (l.anim?.out && l.anim.out.type !== "none"));

// ---- canvas shapes -------------------------------------------------------------------
// The canvas is always 1920 wide; its shape sets the height. No shape = the original
// 16:9 canvas, whose placement on channels of other shapes stays as it always was
// (spread down the frame). An overlay with a shape is fitted whole, centred.
export const SHAPES: { id: string; label: string }[] = [
  { id: "16:9", label: "16:9 widescreen" }, { id: "4:3", label: "4:3 classic TV" }, { id: "3:2", label: "3:2 (720 × 480)" },
  { id: "5:4", label: "5:4 (720 × 576)" }, { id: "21:9", label: "21:9 cinema" }, { id: "1:1", label: "1:1 square" }, { id: "9:16", label: "9:16 tall" },
];
/** The canvas height of a "W:H" shape (none, or not a shape: 1080). */
export function shapeHeight(shape: string | undefined): number {
  const m = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(shape ?? "");
  const h = m && Number(m[1]) > 0 ? (AW * Number(m[2])) / Number(m[1]) : AH;
  return h >= 200 && h <= 8000 ? h : AH;
}
/** The shape of a picture size: a named one when it's within 1%, else its own "W:H". */
export function shapeOf(w: number, h: number): string {
  if (!(w > 0 && h > 0)) return "16:9";
  return SHAPES.find((s) => Math.abs((shapeHeight(s.id) * w) / (AW * h) - 1) < 0.01)?.id ?? `${w}:${h}`;
}
/** Layers scaled by `k`, then moved: boxes, text and line sizes together. */
export function scaleLayers<T extends { type: string; x: number; y: number; w: number; h: number }>(layers: T[], k: number, dx: number, dy: number): T[] {
  return layers.map((l) => {
    const o = { ...l, x: l.x * k + dx, y: l.y * k + dy, w: l.w * k, h: l.h * k } as Record<string, unknown>;
    if (k !== 1) {
      if (l.type === "text") o.size = (Number(o.size) || 48) * k;
      for (const f of ["radius", "borderWidth", "outlineWidth", "shadowDistance"]) if (o[f] != null && o[f] !== "") o[f] = Number(o[f]) * k;
    }
    return o as unknown as T;
  });
}
/** An overlay with a canvas shape, as it goes on a `w` x `h` output: whole, centred and
 *  undistorted. `canvasH` marks it as laid out on the output's own shape. */
export function fitToOutput<T extends { shape?: string; canvasH?: number; anchor?: unknown; layers: any[] }>(o: T, w: number, h: number): T {
  if (!o.shape || o.shape === "16:9" || o.anchor || o.canvasH) return o;
  const own = shapeHeight(o.shape);
  let to = (AW * h) / w;
  if (Math.abs(to / own - 1) < 0.01) to = own; // the same shape: exactly as designed
  const k = Math.min(1, to / own);
  return { ...o, canvasH: to, layers: k === 1 && to === own ? o.layers : scaleLayers(o.layers, k, (AW * (1 - k)) / 2, (to - own * k) / 2) };
}
/** Layers moved to a canvas of another shape in the designer. From 16:9 they land where
 *  the overlay already airs on a channel of the new shape. */
export function reshapeLayers<T extends { type: string; x: number; y: number; w: number; h: number }>(layers: T[], from: string | undefined, to: string | undefined): T[] {
  const a = shapeHeight(from), b = shapeHeight(to);
  if (!layers.length || Math.abs(a - b) < 1) return layers;
  const top = Math.min(...layers.map((l) => l.y)), bottom = Math.max(...layers.map((l) => l.y + l.h)), tall = bottom - top;
  if (tall > b) { const k = b / a; return scaleLayers(layers, k, (AW * (1 - k)) / 2, 0).map(rounded); }
  const y = Math.max(Math.min(0, top), Math.min((top * b) / a, b - tall));
  return scaleLayers(layers, 1, 0, y - top).map(rounded);
}
const rounded = <T extends { x: number; y: number; w: number; h: number }>(l: T): T => ({ ...l, x: Math.round(l.x), y: Math.round(l.y), w: Math.round(l.w), h: Math.round(l.h) });

export interface LayerState {
  opacity: number; dx: number; dy: number; scale: number;
  clip: { x: number; y: number; w: number; h: number } | null; // artboard coordinates
  chars: number;    // typewriter: the share of the text shown (0..1)
  frame?: number;   // a video that plays once: which of its frames shows
}
export const FULL: LayerState = { opacity: 1, dx: 0, dy: 0, scale: 1, clip: null, chars: 1 };

/** The top and bottom of the screen in artboard units (a 4:3 output reaches further). */
export interface ScreenEdges { top: number; bottom: number }
const SCREEN: ScreenEdges = { top: 0, bottom: AH };

/** A layer's look `tMs` into the overlay's "in" (or "out") transition. */
export function layerState(l: Geo, phase: "in" | "out", tMs: number, screen = SCREEN): LayerState {
  const s = phase === "in" ? l.anim?.in : l.anim?.out;
  if (!s || s.type === "none") return FULL;
  const dur = Math.max(1, (s.duration ?? 0.5) * 1000), q = clamp01((tMs - (s.delay ?? 0) * 1000) / dur);
  const e = s.type === "pop" && !s.ease ? ease("bounce", q) : ease(s.ease, q);
  const p = phase === "in" ? e : 1 - e;          // 1 = fully on screen
  const lin = phase === "in" ? q : 1 - q;          // un-eased, for fades
  const { x, y, w, h } = l;
  const st: LayerState = { opacity: 1, dx: 0, dy: 0, scale: 1, clip: null, chars: 1 };
  const D = Math.min(140, h * 0.6 + 24), DX = Math.min(220, w * 0.3 + 30);
  switch (s.type) {
    case "fade": st.opacity = lin; break;
    case "wipe_left": st.clip = { x, y, w: w * p, h }; break;
    case "wipe_right": st.clip = { x: x + w * (1 - p), y, w: w * p, h }; break;
    case "wipe_up": st.clip = { x, y: y + h * (1 - p), w, h: h * p }; break;
    case "wipe_down": st.clip = { x, y, w, h: h * p }; break;
    case "expand": st.clip = { x: x + (w * (1 - p)) / 2, y, w: w * p, h }; break;
    case "expand_v": st.clip = { x, y: y + (h * (1 - p)) / 2, w, h: h * p }; break;
    case "slide_left": st.dx = -(1 - p) * DX; st.opacity = clamp01(lin * 1.6); break;
    case "slide_right": st.dx = (1 - p) * DX; st.opacity = clamp01(lin * 1.6); break;
    case "slide_up": st.dy = (1 - p) * D; st.opacity = clamp01(lin * 1.6); break;
    case "slide_down": st.dy = -(1 - p) * D; st.opacity = clamp01(lin * 1.6); break;
    case "fly_left": st.dx = -(1 - p) * (x + w); break;
    case "fly_right": st.dx = (1 - p) * (AW - x); break;
    case "fly_up": st.dy = (1 - p) * (screen.bottom - y); break;
    case "fly_down": st.dy = -(1 - p) * (y + h - screen.top); break;
    case "pop": st.scale = Math.max(0.01, 0.35 + 0.65 * p); st.opacity = clamp01(lin * 2.5); break;
    case "zoom": st.scale = 1.25 - 0.25 * p; st.opacity = lin; break;
    case "typewriter": st.chars = l.type === "text" ? p : 1; if (l.type !== "text") st.opacity = lin; break;
  }
  return st;
}

// ---- layers with their own time on screen ------------------------------------------
export const HIDDEN_STATE: LayerState = { ...FULL, opacity: 0 };
/** Whether any layer has its own time on screen (starts late or leaves early). */
export const hasLayerTiming = (layers: Geo[]) => layers.some((l) => !!l.appear && ((l.appear.at ?? 0) > 0 || (l.appear.for ?? 0) > 0));

/** Where a layer is on screen within one appearance `showMs` long (ms from its start).
 *  `own`: it leaves at its own time, not with the rest of the overlay. */
export function layerWindow(l: Geo, showMs: number): { start: number; end: number; own: boolean } {
  const start = Math.min(Math.max(0, (l.appear?.at ?? 0) * 1000), showMs);
  const f = l.appear?.for ?? 0;
  const own = f > 0 && start + f * 1000 < showMs;
  return { start, end: own ? start + f * 1000 : showMs, own };
}

/** A layer's look `tMs` into one appearance `showMs` long: hidden before its start,
 *  its "in" animation from its start, its "out" animation so it's gone by its own
 *  end — or, for layers that stay to the end, with everything else as the overlay
 *  leaves (`groupOutMs` = the slowest layer's out animation). */
export function layerStateAt(l: Geo, tMs: number, showMs: number, groupOutMs: number, screen = SCREEN): LayerState {
  const w = layerWindow(l, showMs);
  if (tMs < w.start || tMs >= w.end) return HIDDEN_STATE;
  const outStart = Math.max(w.start, w.own ? w.end - stepMs(l.anim?.out) : showMs - groupOutMs);
  return tMs < outStart ? layerState(l, "in", tMs - w.start, screen) : layerState(l, "out", tMs - outStart, screen);
}

// ---- "Fades only — drawn live" -------------------------------------------------------
// next's graphics engine can fade a layer in and out by itself, so an overlay whose
// layers only fade can be drawn live (a PNG per layer, fetched as it airs) instead of
// pre-rendered as video. Other animations play as fades when it's set to live.
type MotionOverlay = { motion?: "live" | "rendered"; timing?: { mode?: string }; anchor?: unknown; layers: Geo[] };
/** Whether every layer only fades (or doesn't animate at all). */
export const onlyFades = (layers: Geo[]) => layers.every((l) => [l.anim?.in, l.anim?.out].every((s) => !s || s.type === "none" || s.type === "fade"));
/** Whether a video layer plays once and stays on its last frame. */
export const holdsVideo = (layers: Geo[]) => layers.some((l) => !!l.hold);
/** Whether builds draw this overlay live: set to, or (automatic) it only fades.
 *  Never for "always on" overlays or imported watermarks (those are stills), or a
 *  video that stays on its last frame (next can't freeze one, so it's pre-rendered). */
export function drawsLive(o: MotionOverlay): boolean {
  if ((o.timing?.mode ?? "always") === "always" || o.anchor) return false;
  if (o.motion === "rendered" || holdsVideo(o.layers)) return false;
  return o.motion === "live" || onlyFades(o.layers);
}
/** A layer's live fade (ms): its "comes on" length, else the overlay's fade setting. */
export function liveFadeMs(l: Geo, fadeSeconds: number | undefined): number {
  const s = l.anim?.in && l.anim.in.type !== "none" ? l.anim.in : null;
  return Math.max(20, (s ? s.duration ?? 0.5 : fadeSeconds ?? 1) * 1000);
}
/** The layers as they look drawn live: every animation a fade (for previews). */
export function asFades<T extends Geo>(layers: T[], fadeSeconds: number | undefined): T[] {
  return layers.map((l) => {
    const d = liveFadeMs(l, fadeSeconds) / 1000;
    return { ...l, anim: { in: { type: "fade" as const, duration: d, delay: l.anim?.in?.delay ?? 0 }, out: { type: "fade" as const, duration: d } } };
  });
}

/** How much of an un-animated overlay shows `tMs` into an appearance, with its
 *  fade setting (seconds) at each end — as next fades a plain still. */
export function fadeAt(tMs: number, showMs: number, fadeSeconds: number | undefined): number {
  const f = Math.min(Math.max(0, fadeSeconds ?? 1) * 1000, showMs / 3);
  return f > 0 ? Math.max(0, Math.min(1, tMs / f, (showMs - tMs) / f)) : 1;
}

/** The artboard box a layer covers in a given state (null = nothing visible). */
export function stateBox(l: Geo, st: LayerState): { x: number; y: number; w: number; h: number } | null {
  if (st.opacity <= 0.001 || st.chars <= 0) return null;
  const w = l.w * st.scale, h = l.h * st.scale;
  let b = { x: l.x + (l.w - w) / 2 + st.dx, y: l.y + (l.h - h) / 2 + st.dy, w, h };
  if (st.clip) {
    const x0 = Math.max(b.x, st.clip.x), y0 = Math.max(b.y, st.clip.y);
    const x1 = Math.min(b.x + b.w, st.clip.x + st.clip.w), y1 = Math.min(b.y + b.h, st.clip.y + st.clip.h);
    if (x1 <= x0 || y1 <= y0) return null;
    b = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
  return b;
}

// ---- ready-made styles (applied to every layer, staggered) ----------------------
export type AnimStyle = "none" | "broadcast" | "fade" | "slide" | "fly" | "pop" | "expand";
export const ANIM_STYLES: { id: AnimStyle; label: string; desc: string }[] = [
  { id: "broadcast", label: "Broadcast", desc: "Boxes wipe open, then text slides up; reverses on the way out" },
  { id: "expand", label: "Expand", desc: "Boxes grow from the middle, text fades in" },
  { id: "slide", label: "Slide", desc: "Everything slides in from the left, one after another" },
  { id: "fly", label: "Fly in", desc: "Flies in from the side of the screen and back out" },
  { id: "pop", label: "Pop", desc: "Springy pop-in, quick fade out" },
  { id: "fade", label: "Fade", desc: "A soft fade in and out" },
  { id: "none", label: "No animation", desc: "Appears and disappears (with the fade setting)" },
];
export function applyAnimStyle<T extends Geo>(layers: T[], style: AnimStyle): T[] {
  let box = 0, txt = 0, img = 0;
  const boxes = layers.filter((l) => l.type === "box").length;
  return layers.map((l) => {
    const k = l.type === "box" ? box++ : l.type === "text" ? txt++ : img++;
    // boxes go out in reverse: accents on top first, the background box last, so an
    // accent bar never sticks out past the box it sits on
    const outK = boxes - 1 - k;
    let anim: LayerAnim | undefined;
    switch (style) {
      case "broadcast":
        anim = l.type === "box"
          ? { in: { type: "wipe_left", duration: 0.5, delay: k * 0.08 }, out: { type: "wipe_left", duration: 0.4, delay: 0.2 + outK * 0.06 } }
          : l.type === "text"
            ? { in: { type: "slide_up", duration: 0.45, delay: 0.3 + k * 0.1, ease: "snappy" }, out: { type: "fade", duration: 0.25, delay: k * 0.04 } }
            : { in: { type: "pop", duration: 0.5, delay: 0.25 + k * 0.08 }, out: { type: "fade", duration: 0.25 } };
        break;
      case "expand":
        anim = l.type === "box"
          ? { in: { type: "expand", duration: 0.5, delay: k * 0.06 }, out: { type: "expand", duration: 0.4, delay: 0.15 + outK * 0.06 } }
          : { in: { type: "fade", duration: 0.4, delay: 0.35 + k * 0.08 }, out: { type: "fade", duration: 0.2 } };
        break;
      case "slide": { const i = box + txt + img - 1; anim = { in: { type: "slide_left", duration: 0.45, delay: i * 0.07, ease: "snappy" }, out: { type: "slide_left", duration: 0.35, delay: 0 } }; break; }
      case "fly": anim = { in: { type: "fly_left", duration: 0.6, delay: k * 0.05, ease: "snappy" }, out: { type: "fly_left", duration: 0.5 } }; break;
      case "pop": anim = { in: { type: "pop", duration: 0.5, delay: (box + txt + img - 1) * 0.06 }, out: { type: "fade", duration: 0.25 } }; break;
      case "fade": anim = { in: { type: "fade", duration: 0.4 }, out: { type: "fade", duration: 0.4 } }; break;
      default: anim = undefined;
    }
    const next = { ...l };
    if (anim) next.anim = anim; else delete next.anim;
    return next;
  });
}
