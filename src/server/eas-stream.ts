// -----------------------------------------------------------------------------
// The alert stream: a small process of its own that every alert-enabled channel's
// playout points a graphics layer at. It sends an endless run of PNG frames
// (png_pipe), as fast as ffmpeg reads them: a transparent banner almost always, the
// alert card while an alert is active (several rotate).
//
// Why a process of its own: next's ffmpeg reads this layer for the whole item and
// stalls the channel while it can't, so it mustn't stop when the scheduler restarts
// or updates. The scheduler starts it detached and replaces it when its code changes
// (eas.ts). It only reads the state file the scheduler writes.
//
// next renders ahead of its viewers (about 30 s), so an alert reaches the screen
// about that much after it starts.
//
//   node dist/server/eas-stream.js --port 8735 --state runtime/eas/state.json
// -----------------------------------------------------------------------------
import http from "node:http";
import { readFileSync, watchFile } from "node:fs";
import { rasterize, loadRasterizer } from "../overlays.js";
import { alertCardSvg, bannerHeight, cardPages, slotAt, streamVersion, stretchAt, type EasState, type Stretch } from "./eas-alerts.js";

const arg = (name: string, d: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : d; };
const PORT = Number(arg("port", "8735"));
const STATE = arg("state", "runtime/eas/state.json");
const VERSION = streamVersion();
const started = Date.now();
const log = (m: string) => console.log(`${new Date().toISOString()} [eas-stream] ${m}`);

// ---- state: re-read when the file changes (polled; fs.watch misses renames on some systems)
let state: EasState = { alerts: [], position: "bottom", rotateSec: 12, updatedAt: 0 };
let stateKey = "";
const readState = () => {
  try {
    const s = JSON.parse(readFileSync(STATE, "utf8")) as EasState;
    const key = JSON.stringify(s.alerts);
    state = { ...state, ...s, alerts: Array.isArray(s.alerts) ? s.alerts : [] };
    if (key !== stateKey) { stateKey = key; frames.clear(); log(`${state.alerts.length} alert(s) active${state.alerts.length ? `: ${state.alerts.map((a) => a.event).join(", ")}` : ""}`); }
  } catch { /* not written yet, or mid-write: keep what we have */ }
};

// ---- frames per size: the transparent one, and the pages of each active alert, drawn when
// first needed (its "1 of 2" depends on which alerts it's showing with)
interface Frames { clear: Buffer; pageCounts: number[]; cards: Map<string, Promise<(Buffer | null)[]>>; stretch: Stretch | null; stretchFor: EasState | null; }
const frames = new Map<string, Promise<Frames>>();
const clearPng = (w: number, h: number) => rasterize(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"></svg>`);
function framesFor(w: number, h: number): Promise<Frames> {
  const key = `${w}x${h}`;
  let f = frames.get(key);
  if (!f) {
    const pageCounts = state.alerts.map((a) => cardPages(a, w, h).length);
    f = (async () => ({ clear: padded((await clearPng(w, bannerHeight(h)))!), pageCounts, cards: new Map(), stretch: null, stretchFor: null }))();
    frames.set(key, f);
  }
  return f;
}

// ---- padding: every frame at least FRAME_BYTES, so the socket buffers between here and
// ffmpeg hold only a moment of frames. A transparent frame is ~3 KB, so they held a whole
// chunk's worth, and ffmpeg read frames drawn half a minute before they aired.
const FRAME_BYTES = 64 * 1024;
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = CRC_TABLE[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
/** The PNG with a private ancillary chunk ("ppAd", zeros; decoders skip it) before IEND. */
function padded(png: Buffer): Buffer {
  const fill = FRAME_BYTES - png.length - 12;
  if (fill <= 0) return png;
  const chunk = Buffer.alloc(12 + fill);
  chunk.writeUInt32BE(fill, 0);
  chunk.write("ppAd", 4, "latin1");
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + fill)), 8 + fill);
  const iend = png.length - 12; // IEND is always the last 12 bytes
  return Buffer.concat([png.subarray(0, iend), chunk, png.subarray(iend)]);
}
/** The frame for time `at`: alerts in the "on" part of their cycle (like a weather
 *  crawl; the test alert too, so the cycle can be tried), rotating when there are several,
 *  a page at a time when an alert's text is longer than the banner. */
async function frameAt(w: number, h: number, at: number): Promise<Buffer> {
  const f = await framesFor(w, h), s = state;
  if (f.pageCounts.length !== s.alerts.length) return f.clear; // the alerts changed just now: the next frame has them
  // worked out once per stretch, not for every frame
  if (f.stretchFor !== s || !f.stretch || at < f.stretch.start || at >= f.stretch.next) { f.stretch = stretchAt(s.alerts, f.pageCounts, s, at); f.stretchFor = s; }
  const st = f.stretch, slot = slotAt(st, at);
  if (!st || !slot) return f.clear;
  const i = st.alerts[slot.alert], key = `${i}/${slot.alert}/${st.alerts.length}`;
  let pages = f.cards.get(key);
  if (!pages) {
    pages = Promise.all(Array.from({ length: f.pageCounts[i] }, (_, p) =>
      rasterize(alertCardSvg(s.alerts[i], w, h, slot.alert, st.alerts.length, p)).then((b) => (b ? padded(b) : null), () => null)));
    f.cards.set(key, pages);
  }
  return (await pages)[slot.page] ?? f.clear;
}

let clients = 0;
const server = http.createServer((req, res) => {
  const u = new URL(req.url ?? "/", "http://x");
  if (u.pathname === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, version: VERSION, pid: process.pid, clients, alerts: state.alerts.length, startedAt: started }));
    return;
  }
  if (u.pathname === "/quit" && req.method === "POST") { res.end("bye"); log("asked to quit (replaced by a newer version)"); setTimeout(() => process.exit(0), 100); return; }
  if (u.pathname === "/frame.png") { // one frame, for checking by eye
    const w = Number(u.searchParams.get("w")) || 1920, h = Number(u.searchParams.get("h")) || 1080;
    void frameAt(w, h, Date.now()).then((b) => { res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store" }); res.end(b); });
    return;
  }
  if (u.pathname !== "/eas.stream") { res.writeHead(404); res.end(); return; }
  // only ffmpeg ("Lavf/…") reads the stream. next 0.2.6+ first downloads a PNG layer
  // to pre-scale it as a still; this stream never ends, so that waited out next's 30 s
  // timeout before every segment. Turned away, next plays the live stream straight off.
  if (!/^Lavf\//i.test(String(req.headers["user-agent"] ?? ""))) { res.writeHead(415, { "Content-Type": "text/plain" }); res.end("a live stream: read it with ffmpeg"); return; }

  const w = Math.min(7680, Number(u.searchParams.get("w")) || 1920), h = Math.min(4320, Number(u.searchParams.get("h")) || 1080);
  res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store" });
  clients++;
  let open = true;
  res.on("close", () => { open = false; clients--; });
  // Each frame shows the alert state at the moment ffmpeg reads it, written only as fast
  // as it reads (nothing queued ahead). next renders a channel in chunks of up to ~44 s,
  // each a new connection, and works ahead in bursts, so a timeline counted from the
  // connection jumped back at every chunk and the banner came and went. Read time only
  // moves forward, so the banner comes on once and goes off once, about next's buffer
  // (~30 s) after the clock.
  void (async () => {
    try {
      while (open) {
        if (!res.write(await frameAt(w, h, Date.now())) && open) {
          // whichever comes first; the other listener goes too, or one stays behind per wait
          await new Promise<void>((r) => { const done = () => { res.off("drain", done); res.off("close", done); r(); }; res.on("drain", done); res.on("close", done); });
        }
      }
    } catch (e) { log(`frame failed: ${(e as Error).message}`); res.destroy(); }
  })();
});

await loadRasterizer();
readState();
watchFile(STATE, { interval: 1000 }, readState);
server.on("error", (e) => { log(`can't listen on port ${PORT}: ${(e as Error).message}`); process.exit(1); });
server.listen(PORT, "127.0.0.1", () => log(`listening on 127.0.0.1:${PORT} (version ${VERSION})`));
