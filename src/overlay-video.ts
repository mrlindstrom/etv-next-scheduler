// -----------------------------------------------------------------------------
// Overlay videos, made ready for ErsatzTV next.
//
//  - Transparency: a WebM (VP8 / VP9) keeps its transparency in a side stream that
//    only ffmpeg's libvpx decoders read. next opens overlay files with ffmpeg's
//    default decoder, which drops it: the video airs as a solid block, though a
//    browser shows it fine. So those files get a copy (FFV1 with alpha) for next.
//  - Hold: next loops every overlay video and can't freeze one. A video set to stay
//    on its last frame is turned into 30 fps frames (played once, in the overlay's
//    transition clip) and a picture of its last frame (the held still).
//
// Copies are cached by the file's path, size and date in the overlay cache.
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, statSync, utimesSync } from "node:fs";
import { rename } from "node:fs/promises";
import { join } from "node:path";

export const HOLD_FPS = 30;
/** The longest video that can be played once and held (it's drawn frame by frame). */
export const HOLD_MAX_SECONDS = 30;

export interface VideoTools { ffmpeg: string; ffprobe: string; cacheDir: string; problems: string[] }

function run(exe: string, args: string[]): Promise<{ err: string; out: string }> {
  return new Promise((res) => {
    let err = "", out = "";
    const p = spawn(exe, args, { windowsHide: true });
    p.stdout.on("data", (d) => { out += d; });
    p.stderr.on("data", (d) => { err += d; if (err.length > 4000) err = err.slice(-4000); });
    p.on("error", (e) => res({ err: String(e.message), out }));
    p.on("close", (code) => res({ err: code === 0 ? "" : err.trim().split(/\r?\n/).slice(-2).join(" ") || `exited ${code}`, out }));
  });
}
/** Run ffmpeg: "" when it worked, else its last words. */
export const runFfmpeg = async (ffmpeg: string, args: string[]): Promise<string> => (await run(ffmpeg, args)).err;

const touch = (f: string) => { try { const now = new Date(); utimesSync(f, now, now); } catch { /* ignore */ } };
const stamp = (f: string) => { const s = statSync(f); return `${f}|${s.size}|${Math.round(s.mtimeMs)}`; };
const jobs = new Map<string, Promise<unknown>>();
/** The same work asked for by several items at once is done once. */
function once<T>(key: string, fn: () => Promise<T>): Promise<T> {
  let j = jobs.get(key) as Promise<T> | undefined;
  if (!j) { j = fn().finally(() => jobs.delete(key)); jobs.set(key, j); }
  return j;
}

const decoders = new Map<string, Promise<string>>();
/** The decoder a file needs to keep its transparency ("" = the default is fine). */
function alphaDecoder(file: string, t: VideoTools): Promise<string> {
  const k = stamp(file);
  let d = decoders.get(k);
  if (!d) {
    d = (async () => {
      if (!/\.(webm|mkv)$/i.test(file)) return "";
      const { out } = await run(t.ffprobe, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name:stream_tags=alpha_mode", "-of", "default=nw=1", file]);
      if (!/alpha_mode=1/i.test(out)) return "";
      return /codec_name=vp9/.test(out) ? "libvpx-vp9" : /codec_name=vp8/.test(out) ? "libvpx" : "";
    })();
    decoders.set(k, d);
  }
  return d;
}

async function encode(file: string, input: string[], vf: string, key: string, t: VideoTools): Promise<string | null> {
  const out = join(t.cacheDir, `${key}.mkv`);
  if (existsSync(out)) { touch(out); return out; }
  const partial = join(t.cacheDir, `${key}.part.mkv`);
  const err = await runFfmpeg(t.ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", ...input, "-i", file, "-map", "0:v:0", "-vf", vf,
    "-c:v", "ffv1", "-pix_fmt", "bgra", "-an", "-f", "matroska", partial]);
  if (err || !existsSync(partial)) { t.problems.push(`couldn't prepare the video ${file} for the air: ${err || "no output"}`); return null; }
  await rename(partial, out);
  return out;
}

/** The file next should play for a video: itself, or a copy that keeps its
 *  transparency (`width`: how wide it shows, in output pixels; bigger files shrink). */
export async function airableVideo(file: string, width: number, t: VideoTools): Promise<string> {
  try {
    const dec = await alphaDecoder(file, t);
    if (!dec) return file;
    const w = Math.max(16, 2 * Math.ceil((width || 1920) / 2));
    const key = createHash("sha1").update(`alpha1|${stamp(file)}|${w}`).digest("hex");
    return await once(key, () => encode(file, ["-c:v", dec], `scale=w='min(iw,${w})':h=-2`, key, t)) ?? file;
  } catch { return file; }
}

/** A video to play once and hold: its frames (30 fps, fitted to `w` x `h`) as a video
 *  file, how many there are, and its last frame as a picture. Null if it can't be. */
export async function heldVideo(file: string, w: number, h: number, t: VideoTools): Promise<{ seq: string; frames: number; last: string } | null> {
  try {
    const dec = await alphaDecoder(file, t);
    const key = createHash("sha1").update(`hold1|${stamp(file)}|${w}x${h}`).digest("hex");
    return await once(key, async () => {
      const seq = await encode(file, [...(dec ? ["-c:v", dec] : []), "-t", String(HOLD_MAX_SECONDS + 1)],
        `format=rgba,fps=${HOLD_FPS},scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=black@0`, key, t);
      if (!seq) return null;
      const n = Number((await run(t.ffprobe, ["-v", "error", "-select_streams", "v:0", "-count_packets", "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", seq])).out.trim().replace(/,$/, ""));
      if (!(n > 0)) return null;
      if (n > HOLD_MAX_SECONDS * HOLD_FPS) { t.problems.push(`${file} is longer than ${HOLD_MAX_SECONDS} seconds, too long to stay on its last frame, so it loops`); return null; }
      const last = join(t.cacheDir, `${key}.png`);
      if (existsSync(last)) touch(last);
      else {
        const err = await runFfmpeg(t.ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", "-i", seq, "-vf", `select=eq(n\\,${n - 1})`, "-frames:v", "1", "-update", "1", last]);
        if (err || !existsSync(last)) { t.problems.push(`couldn't read the last frame of ${file}: ${err || "no output"}`); return null; }
      }
      return { seq, frames: n, last };
    });
  } catch { return null; }
}
