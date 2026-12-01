// Public API: build a channel's playout for a time window from its config file.
// The config file's extension selects the scheduling module, which compiles it
// into the engine's PlayoutDoc.
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SchedulingEngine, type BuildOptions } from "./engine.js";
import { buildUpNextAss, formatClock, DEFAULT_ASS_LAYOUT } from "./upnext-ass.js";
import type { ContentResolver } from "./resolver.js";
import { writePlayout } from "./emit.js";
import { applyLanguageTracks } from "./lang.js";
import { moduleForFile } from "./scheduling/registry.js";
import { buildTimeshift, parseTimeshift } from "./scheduling/timeshift-module.js";
import { buildRemote } from "./scheduling/remote-module.js";
import { applyOverlays } from "./overlays.js";
import { PLAYOUT_VERSION, PLAYOUT_VERSION_GRAPHICS, PLAYOUT_VERSION_LAYOUT } from "./model.js";
export * from "./overlays.js";

export * from "./model.js";
export * from "./yaml.js";
export * from "./resolver.js";
export * from "./engine.js";
export * from "./expr.js";
export * from "./emit.js";
export * from "./lang.js";
export * from "./xmltv.js";
export * from "./holidays.js";
export * from "./scheduling/module.js";
export * from "./scheduling/registry.js";

export interface ChannelBuildRequest {
  /** Path to the channel's config file (.yml, .schedule.json, …). */
  configPath: string;
  resolver: ContentResolver;
  outputDir: string;
  options: BuildOptions;
  /** Time-shift channels: the source channel's guide file, to shift into this one's. */
  sourceXmltv?: string;
}

export async function buildChannel(req: ChannelBuildRequest): Promise<{ file: string; itemCount: number; guide: import("./engine.js").GuideEntry[]; progress: Record<string, number>; xmltv?: string; overlayProblems?: string[] }> {
  const src = await readFile(req.configPath, "utf8");
  const mod = moduleForFile(req.configPath);
  // a time-shift channel copies its source's playout instead of scheduling
  if (mod.id === "timeshift") {
    const r = await buildTimeshift(src, req.outputDir, req.options.startMs, req.options.finishMs, req.options.tz, req.sourceXmltv,
      { name: req.options.upNext?.channelName, number: req.options.upNext?.channelNumber });
    return { file: r.file, itemCount: r.itemCount, guide: [], progress: {}, xmltv: r.xmltv };
  }
  // a remote stream channel relays a live stream (guide passed through or repeated)
  if (mod.id === "remote") {
    const r = await buildRemote(src, req.outputDir, req.options.startMs, req.options.finishMs, req.options.tz);
    return { file: r.file, itemCount: r.itemCount, guide: r.guide, progress: {}, xmltv: r.xmltv };
  }
  const doc = mod.compile(src);
  const engine = new SchedulingEngine(doc, req.resolver, req.options);
  const items = await engine.build();
  // Nothing to air: stop before writing, so the windows already built stay and the
  // build shows as failed. (A schedule with nothing in this stretch, e.g. a gap
  // between dayparts, asks for no content and is written as it is.)
  if (!items.length) {
    const empty = engine.emptyContent();
    if (empty.length) throw new Error(`Nothing was scheduled: no media matched ${empty.slice(0, 5).map((k) => `"${k}"`).join(", ")}${empty.length > 5 ? "…" : ""}. Check the channel's searches and collections, and that the library has been scanned.`);
    if (!engine.usedContent() && !doc.dayparts.length) throw new Error("Nothing was scheduled: the channel has no programmes to play.");
    if (engine.usedContent()) throw new Error("Nothing was scheduled: none of the channel's programmes fit the time to fill.");
  }
  const playout = engine.toPlayout();
  // Stamp preferred audio/subtitle stream indices onto items whose file has a
  // matching-language track (channel default language, e.g. English).
  applyLanguageTracks(playout, req.resolver, {
    audio: req.options.preferredAudioLang, subtitles: req.options.subtitles,
  });
  // Subtitles-mode up-next cards: now that the whole guide is known, write each
  // card's .ass (next few programmes after the card, time-only) and attach it as
  // the item's burned subtitle track.
  const cards = engine.getUpNextCards();
  const u = req.options.upNext;
  if (cards.length && u) {
    const layout = { ...DEFAULT_ASS_LAYOUT, ...(u.assLayout ?? {}) };
    const guide = engine.getGuide().slice().sort((a, b) => a.startMs - b.startMs);
    const assDir = join(req.outputDir, "ass");
    await mkdir(assDir, { recursive: true });
    for (const card of cards) {
      const rows = guide.filter((g) => g.startMs >= card.anchorMs - 1000).slice(0, card.count)
        .map((g) => ({ label: formatClock(g.startMs, req.options.tz), title: g.item.showTitle || g.item.title || "" }));
      const ass = buildUpNextAss(rows, u.width, u.height, card.durationMs, layout);
      const assFile = join(assDir, `${card.id}.ass`);
      await writeFile(assFile, ass, "utf8");
      const item = (playout.items as any[]).find((it) => it.id === card.id);
      if (item) item.tracks = { ...(item.tracks ?? {}), subtitle: { source: { source_type: "local", path: assFile } } };
    }
  }
  // Overlays (watermarks, lower thirds…): resolve each item's templates against
  // the guide and attach the rendered graphics layers.
  let overlayProblems: string[] | undefined;
  if (req.options.overlays) {
    const r = await applyOverlays(playout.items, engine.getOverlayRefs(), engine.getLabels(), engine.getGuide(), req.options.tz, req.options.overlays, req.options.log,
      (p: string) => (req.resolver as { templateData?: (p: string) => import("./legacy-graphics.js").LegacyItemData | null }).templateData?.(p) ?? null);
    if (r.items) playout.version = r.canvas ? PLAYOUT_VERSION_LAYOUT : PLAYOUT_VERSION_GRAPHICS;
    if (r.problems.length) overlayProblems = r.problems;
  }
  // Emergency alerts: a layer reading the alert stream on every item, on top of the
  // rest (transparent until an alert is active). The stream must send frames at the
  // rate next reads them, which (with no fixed channel rate) is each item's own: at
  // any other rate the banner drifts further behind the clock as the item plays.
  const alertLayer = req.options.overlays?.alertLayer;
  if (alertLayer) {
    const fpsOf = (it: (typeof playout.items)[number]): string | undefined => {
      const src = it.source as { source_type?: string; path?: string; params?: string } | undefined;
      if (src?.source_type === "local" && src.path) return req.resolver.frameRateForPath?.(src.path);
      if (src?.source_type === "lavfi") return /(?:^|:)r=([\d./]+)/.exec(src.params ?? "")?.[1];
      return undefined;
    };
    for (const it of playout.items) {
      const layer = structuredClone(alertLayer);
      const fps = fpsOf(it);
      const s = layer.source as { uri?: string };
      if (fps && s.uri) s.uri += `&fps=${encodeURIComponent(fps)}`;
      it.graphics = [...(it.graphics ?? []), layer];
    }
    if (playout.version === PLAYOUT_VERSION) playout.version = PLAYOUT_VERSION_GRAPHICS;
  }
  const file = await writePlayout(
    req.outputDir, playout, req.options.startMs, req.options.finishMs, req.options.tz, engine.getLabels(),
  );
  return { file, itemCount: items.length, guide: engine.getGuide(), progress: engine.getProgress(), overlayProblems };
}

/** Write a time-shift channel's shifted guide as its own XMLTV file. */
export async function writeShiftedXmltv(xmltvDir: string, tvgId: string, xmltv: string): Promise<void> {
  await mkdir(xmltvDir, { recursive: true });
  const id = tvgId.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  await writeFile(join(xmltvDir, `${tvgId}.xml`), xmltv.replaceAll("__TVG_ID__", id), "utf8");
}

/** The channel a time-shift config copies ("" for any other mode). */
export async function timeshiftSource(configPath: string): Promise<string> {
  if (moduleForFile(configPath).id !== "timeshift") return "";
  try { return parseTimeshift(await readFile(configPath, "utf8")).source; } catch { return ""; }
}
