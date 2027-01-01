import { useEffect, useRef, useState } from "react";
import { compareChannelNumbers } from "../channelNumbers.js";
import { FallbackPicker } from "../FallbackPicker.js";
import { navigate } from "../nav.js";
import { api, logoSrc, type NextConfig, type StreamProfile, type ChannelSummary, type ApplyResult, type NextDevices, type NextRunnerStatus, type UpdateStatus, type HdhrStatus, type HdhrTest } from "../api.js";

const PHASE_COLOR: Record<string, string> = { running: "#22c55e", waiting: "#f59e0b", starting: "#f59e0b", crashed: "#ef4444", stopped: "#64748b" };
const compareChannelNumbersOf = (a: ChannelSummary, b: ChannelSummary) => compareChannelNumbers(a.meta?.number ?? "", b.meta?.number ?? "");
const fmtUptime =(s: number) => { if (!s) return ""; const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return h ? `${h}h ${m}m` : m ? `${m}m ${s % 60}s` : `${s}s`; };

type LineupSort = "number" | "name" | "tvgId" | "group" | "enabled";

const mb = (n: number) => `${(n / 1048576).toFixed(n < 10 * 1048576 ? 1 : 0)} MB`;

/** ErsatzTV next and ErsatzTV's ffmpeg: what's installed in bin vs. the latest GitHub release, with one-click updates. */
function ProgramsCard({ onInstalled }: { onInstalled: () => void }) {
  const [st, setSt] = useState<UpdateStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [err, setErr] = useState("");
  const running = !!st?.job && ["downloading", "extracting", "installing"].includes(st.job.phase);

  const check = (refresh: boolean) => {
    setChecking(true); setErr("");
    api.updates(refresh ? "refresh" : undefined).then(setSt).catch((e) => setErr(String(e.message ?? e))).finally(() => setChecking(false));
  };
  useEffect(() => { check(false); }, []);
  // follow an install's progress
  useEffect(() => {
    if (!running) return;
    const t = window.setInterval(() => api.updates("cached").then((s) => {
      setSt(s);
      if (s.job && (s.job.phase === "done" || s.job.phase === "failed")) onInstalled();
    }).catch(() => {}), 1000);
    return () => clearInterval(t);
  }, [running]);

  const install = async (ids: ("next" | "ffmpeg")[]) => {
    setErr("");
    const r = await api.installUpdates(ids);
    if ("error" in r) setErr(r.error); else setSt(r);
  };

  const pending = st?.components.filter((c) => c.updateAvailable) ?? [];
  const job = st?.job;
  const ffmpeg = st?.components.find((c) => c.id === "ffmpeg");
  return (
    <div className="card" style={{ marginTop: 16 }}>
      <div className="job-head">
        Programs
        {st && !running && pending.length === 0 && !st.checkError && st.checkedAt && <span className="ok" style={{ fontWeight: 400 }}>all up to date ✓</span>}
      </div>
      <p className="muted" style={{ marginTop: 0 }}>
        ErsatzTV next and ErsatzTV's own ffmpeg, kept in <code>{st?.binDir ?? "bin"}</code>. <b>Update</b> downloads the latest
        release from GitHub and swaps it in. Channels keep playing while it downloads; if ErsatzTV next is running it restarts at the end,
        which briefly interrupts viewers.
      </p>
      {st && (
        <table className="history" style={{ marginTop: 4 }}>
          <thead><tr><th>Program</th><th>Installed</th><th>Latest release</th><th /></tr></thead>
          <tbody>
            {st.components.map((c) => (
              <tr key={c.id}>
                <td>{c.label}</td>
                <td>{c.installed ? <code>{c.installed}</code> : <span className={c.found ? "muted" : "err"}>{c.found ? "unknown version" : "not installed"}</span>}
                  {c.note && c.installed && <span className="muted"> · {c.note}</span>}</td>
                <td>{c.latest ? <><a href={c.latest.pageUrl} target="_blank" rel="noreferrer">{c.latest.tag}</a> <span className="muted">· {new Date(c.latest.publishedAt).toLocaleDateString()}{c.latest.size ? ` · ${mb(c.latest.size)}` : ""}</span></> : <span className="muted">—</span>}</td>
                <td style={{ textAlign: "right" }}>
                  {c.updateAvailable
                    ? <button onClick={() => install([c.id])} disabled={running}>{c.found ? "Update" : "Install"}</button>
                    : c.latest && <span className="ok">up to date</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {st?.ffmpegRequired && ffmpeg?.updateAvailable && (
        <p className="muted" style={{ fontSize: 12 }}>ErsatzTV next's latest release notes ask for ErsatzTV-ffmpeg <code>{st.ffmpegRequired}</code> or newer.</p>
      )}
      {job && (
        <div style={{ margin: "8px 0" }}>
          <div className={job.phase === "failed" ? "err" : job.phase === "done" ? "ok" : "muted"}>
            {job.phase === "failed" ? `Update failed: ${job.message}` : job.message}
            {job.phase === "downloading" && job.total > 0 && ` ${mb(job.received)} of ${mb(job.total)}`}
          </div>
          {running && <div className="progress"><div className="bar" style={{ width: `${job.phase === "downloading" && job.total ? Math.round((job.received / job.total) * 100) : 100}%` }} /></div>}
          {job.phase === "done" && <p className="muted" style={{ fontSize: 12, margin: "4px 0 0" }}>Next: turn on <b>Keep ErsatzTV next running</b> above if it's off, then play a channel. <b>Troubleshooting → Hardware encoders</b> re-checks your GPU encoder with the new ffmpeg.</p>}
        </div>
      )}
      {(err || st?.checkError) && <div className="err" style={{ margin: "6px 0" }}>{err || `Couldn't check for updates: ${st?.checkError}`}</div>}
      <div className="actions">
        {pending.length > 1 && <button className="primary" onClick={() => install(pending.map((c) => c.id))} disabled={running}>Update both</button>}
        <button onClick={() => check(true)} disabled={checking || running}>{checking ? "Checking…" : "Check for updates"}</button>
        {st?.checkedAt && <span className="muted">checked {new Date(st.checkedAt).toLocaleTimeString()}</span>}
      </div>
    </div>
  );
}

// Which GPU the chosen hardware acceleration uses, for the accels that can pick one (Vulkan,
// AMD, VAAPI). "Find GPUs" asks ErsatzTV next which ones it can open here.
function GpuPicker({ video, setV }: { video: NextConfig["video"]; setV: (p: Partial<NextConfig["video"]>) => void }) {
  const [found, setFound] = useState<NextDevices | "busy" | null>(null);
  const accel = video.accel;
  if (accel !== "vulkan" && accel !== "amf" && accel !== "vaapi") return null;
  const find = async () => { setFound("busy"); try { setFound(await api.nextDevices()); } catch (e) { setFound({ error: (e as Error).message }); } };
  const mine = found && found !== "busy" ? (found.accels ?? []).filter((a) => a.accel === accel) : [];
  // "<index>: <name>" (Vulkan, AMF) or a render node path (VAAPI)
  const pick = (dev: string, driver: string | null) => {
    const idx = dev.match(/^(\d+):/)?.[1];
    if (accel === "vulkan") setV({ vulkanDevice: idx ?? dev });
    else if (accel === "amf") setV({ amfDevice: idx ?? "" });
    else setV({ vaapiDevice: dev, ...(driver ? { vaapiDriver: driver } : {}) });
  };
  return (
    <div className="pod-field" style={{ marginTop: 4 }}>
      <div className="row">
        {accel === "vulkan" && <label title="An index (0, 1…) or part of the GPU's name, e.g. WX 3200 (capitals matter). Blank picks the separate graphics card with the most video support.">Vulkan GPU
          <input value={video.vulkanDevice ?? ""} placeholder="automatic" onChange={(e) => setV({ vulkanDevice: e.target.value })} /></label>}
        {accel === "amf" && <label title="The AMD adapter's number (Windows). Blank picks the separate AMD graphics card.">AMD adapter
          <input value={video.amfDevice ?? ""} placeholder="automatic" inputMode="numeric" onChange={(e) => setV({ amfDevice: e.target.value.replace(/[^0-9]/g, "") })} /></label>}
        {accel === "vaapi" && <>
          <label title="The GPU's render node. Blank uses /dev/dri/renderD128, the first GPU.">Render node
            <input value={video.vaapiDevice ?? ""} placeholder="/dev/dri/renderD128" onChange={(e) => setV({ vaapiDevice: e.target.value })} /></label>
          <label title="Blank lets the system choose. iHD: Intel Broadwell (2014) and newer; i965: older Intel; radeonsi: AMD.">Driver
            <select value={video.vaapiDriver ?? ""} onChange={(e) => setV({ vaapiDriver: e.target.value })}>
              <option value="">automatic</option><option value="ihd">Intel (iHD)</option><option value="i965">Intel, older (i965)</option><option value="radeonsi">AMD (radeonsi)</option>
            </select></label>
          <label title="Intel GPUs can encode HEVC with a faster low-power engine. Automatic uses it where it can keep the bitrate steady; Never always uses the regular one (slightly better on grainy film).">HEVC low-power encoding
            <select value={video.vaapiLowPower ?? ""} onChange={(e) => setV({ vaapiLowPower: e.target.value })}>
              <option value="">default (automatic)</option><option value="auto">automatic</option><option value="never">never</option>
            </select></label>
        </>}
        <button style={{ alignSelf: "end" }} onClick={find} disabled={found === "busy"}>{found === "busy" ? "Looking…" : "Find GPUs"}</button>
      </div>
      {found && found !== "busy" && (found.error
        ? <p className="err" style={{ fontSize: 12 }}>{found.error}</p>
        : mine.length === 0
          ? <p className="muted" style={{ fontSize: 12 }}>ErsatzTV next {found.version ?? ""} didn't report any {accel} GPU on this machine.</p>
          : <ul className="muted" style={{ fontSize: 12, margin: "4px 0 0 18px", padding: 0 }}>
              {mine.map((a, i) => (
                <li key={i}>
                  {a.device ? <b>{a.device}</b> : <b>default GPU</b>}{a.driver ? ` (${a.driver})` : ""}: {a.status === "available" ? "works" : a.status.replace(/_/g, " ")}
                  {a.error ? ` — ${a.error}` : ""}
                  {a.device && a.status === "available" && <> <button className="ghost" style={{ padding: "0 6px", fontSize: 12 }} onClick={() => pick(a.device!, a.driver)}>use this</button></>}
                </li>))}
              {accel === "vulkan" && mine.every((a) => !a.device) && <li>Listing each Vulkan GPU needs ErsatzTV next 0.2.10 or newer.</li>}
            </ul>)}
    </div>
  );
}

// what a new profile can start from (sizes and rates; the rest is copied from the default)
const STARTERS: { id: string; label: string; name: string; video: Partial<NextConfig["video"]> }[] = [
  { id: "copy", label: "Copy of the default", name: "New profile", video: {} },
  { id: "sd43", label: "Retro 4:3 (640 × 480)", name: "Retro 4:3", video: { width: 640, height: 480, bitrateKbps: 1500 } },
  { id: "720", label: "HD (1280 × 720)", name: "720p", video: { width: 1280, height: 720, bitrateKbps: 3000 } },
  { id: "1080", label: "Full HD (1920 × 1080)", name: "1080p", video: { width: 1920, height: 1080, bitrateKbps: 6000 } },
];

const optNum = (s: string): number | null => (s.trim() === "" || !Number.isFinite(Number(s)) ? null : Number(s));

const defined = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

export function Streaming() {
  const [prof, setProf] = useState(""); // the profile open on the Video & audio tab ("" = the default)
  const [lineupSort, setLineupSort] = useState<{ key: LineupSort; dir: "asc" | "desc" }>({ key: "number", dir: "asc" });
  const [tab, setTab] = useState<"server" | "av" | "upnext" | "guide" | "plex" | "lineup">("server");
  const [cfg, setCfg] = useState<NextConfig | null>(null);
  const [channels, setChannels] = useState<ChannelSummary[]>([]);
  const [result, setResult] = useState<ApplyResult | null>(null);
  const [runner, setRunner] = useState<NextRunnerStatus | null>(null);
  const [msg, setMsg] = useState("");
  const [guideThemes, setGuideThemes] = useState<{ id: string; label: string }[]>([]);
  const [logoAddr, setLogoAddr] = useState<{ auto: string } | null>(null);
  const [guideCheck, setGuideCheck] = useState<{ ffmpeg: string; found: boolean; drawtext: boolean } | null>(null);
  useEffect(() => { if (tab === "guide") api.guideCheck().then(setGuideCheck).catch(() => setGuideCheck(null)); }, [tab]);
  // the guide channel's logo saves on upload/remove (only that field is taken back, so unsaved edits stay)
  const [guideLogoBusy, setGuideLogoBusy] = useState(false);
  const guideLogoInput = useRef<HTMLInputElement>(null);
  const takeGuideLogo = (c: NextConfig) => setCfg((old) => old && { ...old, guide: { ...old.guide, logo: c.guide.logo } });
  const uploadGuideLogo = async (f: File) => {
    setGuideLogoBusy(true);
    try { takeGuideLogo(await api.uploadGuideLogo(f)); flash("Logo saved ✓ — Apply to publish it"); }
    catch (e) { setMsg(`Error: ${(e as Error).message}`); }
    finally { setGuideLogoBusy(false); }
  };
  const removeGuideLogo = async () => {
    setGuideLogoBusy(true);
    try { takeGuideLogo(await api.removeGuideLogo()); flash("Logo removed ✓"); } finally { setGuideLogoBusy(false); }
  };
  const [hdhr, setHdhr] = useState<HdhrStatus | null>(null);
  const [tuneCh, setTuneCh] = useState("");
  const [tuneTest, setTuneTest] = useState<HdhrTest | "running" | null>(null);
  useEffect(() => {
    if (tab !== "plex") return;
    const load = () => api.hdhr().then(setHdhr).catch(() => {});
    load(); const t = window.setInterval(load, 3000); return () => clearInterval(t);
  }, [tab]);

  useEffect(() => {
    api.getNextConfig().then(setCfg).catch(() => {});
    api.logoAddress().then(setLogoAddr).catch(() => {});
    api.channels().then(setChannels).catch(() => {});
    api.guideThemes().then(setGuideThemes).catch(() => {});
    const load = () => api.nextRunner().then(setRunner).catch(() => {});
    load(); const t = window.setInterval(load, 2500); return () => clearInterval(t);
  }, []);

  const toggleKeep = async (v: boolean) => { await api.setConfig({ keepNextRunning: v }); api.nextRunner().then(setRunner).catch(() => {}); };
  const runnerAct = async (fn: () => Promise<NextRunnerStatus>) => { const s = await fn(); setRunner(s); };

  if (!cfg) return <section className="screen"><h1>Streaming</h1><p className="muted">Loading…</p></section>;

  const set = (patch: Partial<NextConfig>) => setCfg({ ...cfg, ...patch });
  const setV = (patch: Partial<NextConfig["video"]>) => setCfg({ ...cfg, video: { ...cfg.video, ...patch } });
  const setA = (patch: Partial<NextConfig["audio"]>) => setCfg({ ...cfg, audio: { ...cfg.audio, ...patch } });
  // ---- profiles: `av` is what the Video & audio tab shows, the default's or a profile's
  const profile = cfg.profiles.find((p) => p.id === prof);
  const av = profile ? { video: { ...cfg.video, ...defined(profile.video) }, audio: { ...cfg.audio, ...defined(profile.audio) } } : cfg;
  const setProfile = (patch: Partial<StreamProfile>) => set({ profiles: cfg.profiles.map((p) => (p.id === prof ? { ...p, ...patch } : p)) });
  const pv = (patch: Partial<NextConfig["video"]>) => (profile ? setProfile({ video: { ...profile.video, ...patch } }) : setV(patch));
  const pa = (patch: Partial<NextConfig["audio"]>) => (profile ? setProfile({ audio: { ...profile.audio, ...patch } }) : setA(patch));
  const onProfile = channels.filter((c) => profile && c.meta?.profile === profile.id);
  const addProfile = (from: string) => {
    const st = STARTERS.find((x) => x.id === from)!, v = cfg.video, a = cfg.audio;
    let name = st.name; for (let n = 2; cfg.profiles.some((p) => p.name === name); n++) name = `${st.name} ${n}`;
    const id = `p-${Math.random().toString(36).slice(2, 10)}`;
    set({ profiles: [...cfg.profiles, { id, name,
      video: { width: v.width, height: v.height, codec: v.codec, bitrateKbps: v.bitrateKbps, tonemapAlgorithm: v.tonemapAlgorithm, scalingMode: v.scalingMode, deinterlace: v.deinterlace, frameRate: v.frameRate, scaleFlags: v.scaleFlags, ...st.video },
      audio: { codec: a.codec, bitrateKbps: a.bitrateKbps, channels: a.channels, normalizeLoudness: a.normalizeLoudness } }] });
    setProf(id);
  };
  const removeProfile = () => {
    if (!profile || !window.confirm(`Delete the profile "${profile.name}"?${onProfile.length ? ` ${onProfile.length === 1 ? "The channel" : `The ${onProfile.length} channels`} using it go back to the default settings.` : ""}`)) return;
    set({ profiles: cfg.profiles.filter((p) => p.id !== profile.id) }); setProf("");
  };
  const setU = (patch: Partial<NextConfig["upNext"]>) => setCfg({ ...cfg, upNext: { ...cfg.upNext, ...patch } });
  const setG = (patch: Partial<NextConfig["guide"]>) => setCfg({ ...cfg, guide: { ...cfg.guide, ...patch } });
  const setS = (patch: Partial<NextConfig["session"]>) => setCfg({ ...cfg, session: { ...cfg.session, ...patch } });
  const setC = (patch: Partial<NextConfig["cache"]>) => setCfg({ ...cfg, cache: { ...cfg.cache, ...patch } });
  const num = (e: React.ChangeEvent<HTMLInputElement>) => Number(e.target.value);

  const save = async () => { const c = await api.setNextConfig(cfg); setCfg(c); flash("Saved ✓"); api.hdhr().then(setHdhr).catch(() => {}); };
  const setH = (patch: Partial<NextConfig["hdhr"]>) => setCfg({ ...cfg, hdhr: { ...cfg.hdhr, ...patch } });
  const runTuneTest = async () => {
    setTuneTest("running");
    try { setTuneTest(await api.hdhrTest(tuneCh || enabled.slice().sort(compareChannelNumbersOf)[0]?.meta?.number || "1")); }
    catch (e) { setTuneTest({ ok: false, firstByteSec: null, seconds: 0, mb: 0, video: "", audio: "", problem: (e as Error).message, advice: "" }); }
  };
  const copy = (s: string) => { void navigator.clipboard?.writeText(s).then(() => flash("Copied ✓")).catch(() => {}); };
  const apply = async () => {
    await api.setNextConfig(cfg);
    const r = await api.applyNext(); setResult(r); flash(`Wrote lineup + ${r.channels.length} channel config(s) ✓`);
  };
  const flash = (t: string) => { setMsg(t); setTimeout(() => setMsg(""), 2500); };

  const enabled = channels.filter((c) => c.meta?.enabled);
  // lineup table sorting: click a header to sort, click again to reverse
  const text = (v?: string) => (v ?? "").toLowerCase();
  const LINEUP_COLS: { key: LineupSort; label: string; cmp: (a: ChannelSummary, b: ChannelSummary) => number }[] = [
    { key: "number", label: "#", cmp: (a, b) => compareChannelNumbers(a.meta?.number ?? "", b.meta?.number ?? "") },
    { key: "name", label: "Channel", cmp: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }) },
    { key: "tvgId", label: "tvg_id", cmp: (a, b) => text(a.meta?.tvgId).localeCompare(text(b.meta?.tvgId), undefined, { numeric: true }) },
    { key: "group", label: "Group", cmp: (a, b) => text(a.meta?.group).localeCompare(text(b.meta?.group), undefined, { numeric: true }) },
    { key: "enabled", label: "Enabled", cmp: (a, b) => Number(!!b.meta?.enabled) - Number(!!a.meta?.enabled) },
  ];
  const byNumber = LINEUP_COLS[0].cmp;
  const sortCol = LINEUP_COLS.find((c) => c.key === lineupSort.key) ?? LINEUP_COLS[0];
  const lineupRows = [...channels].sort((a, b) => (sortCol.cmp(a, b) || byNumber(a, b)) * (lineupSort.dir === "asc" ? 1 : -1));
  const sortBy = (key: LineupSort) => setLineupSort((s) => ({ key, dir: s.key === key && s.dir === "asc" ? "desc" : "asc" }));
  const TABS = [["server", "Server"], ["av", "Video & audio"], ["upnext", "Up-next cards"], ["guide", "Guide channel"], ["plex", "Plex (HDHomeRun)"], ["lineup", `Lineup (${enabled.length})`]] as const;

  return (
    <section className="screen">
      <h1>Streaming</h1>
      <p className="muted">The ErsatzTV next server that streams your channels. Settings here are written to <code>lineup.json</code> and each
        channel's <code>config.json</code> when you <b>Apply</b>; restart the server afterwards to load them.</p>

      {/* --- managed ErsatzTV next process --- */}
      {runner && (
        <div className="card">
          <div className="job-head">
            <label className="switch"><input type="checkbox" checked={runner.enabled} onChange={(e) => toggleKeep(e.target.checked)} /> Keep ErsatzTV next running</label>
            <span className="pill" style={{ background: PHASE_COLOR[runner.phase] ?? "#64748b", color: "#fff" }}>{runner.phase}</span>
            {runner.phase === "running" && <span className="muted">pid {runner.pid} · up {fmtUptime(runner.uptimeSec)} · port {runner.port}{runner.restarts ? ` · ${runner.restarts} restarts` : ""}</span>}
            {runner.phase !== "running" && runner.detail && !runner.problem && <span className="muted">{runner.detail}</span>}
            {runner.problem && <span className="err">Can't start: {runner.problem}</span>}
            {runner.version && <span className="muted">version {runner.version}</span>}
          </div>
          {runner.versionWarning && <div className="verify bad" style={{ margin: "6px 0" }}><div className="status">⚠ Update ErsatzTV next</div><div className="muted">{runner.versionWarning}</div></div>}
          <p className="muted">When on, the server keeps an ErsatzTV next instance alive as long as there's a built playout, restarting it automatically if it crashes. Playout top-ups are picked up from the folder; new channels or streaming-setting changes need a restart (below).</p>

          {runner.stale && (
            <div className="verify bad" style={{ margin: "6px 0" }}>
              <div className="status">⚠ The running instance is out of date</div>
              <div className="muted" style={{ margin: "4px 0 8px" }}>Channels or streaming settings changed since it started. Restart to load them (this briefly interrupts all channels).</div>
              <button className="primary" onClick={() => runnerAct(api.nextRestart)}>Restart to apply changes</button>
            </div>
          )}

          <div className="actions">
            <button onClick={() => runnerAct(api.nextStart)} disabled={runner.phase === "running" || runner.phase === "starting"}>Start</button>
            <button onClick={() => runnerAct(api.nextStop)} disabled={runner.phase === "stopped" || runner.phase === "waiting"}>Stop</button>
            <button onClick={() => runnerAct(api.nextRestart)}>Restart</button>
            {!runner.binaryFound && <span className="err">binary not found: <code>{runner.binaryPath}</code>. Install it under Programs below.</span>}
            {runner.binaryFound && !runner.hasPlayouts && <span className="muted">no built playout yet — build a channel first</span>}
          </div>
          {runner.log.length > 0 && <pre className="log" style={{ maxHeight: 160 }}>{runner.log.slice(-25).join("\n")}</pre>}
        </div>
      )}

      {/* an install can repoint the ffmpeg paths, so reload the settings too (Save would otherwise put the old ones back) */}
      <ProgramsCard onInstalled={() => { api.nextRunner().then(setRunner).catch(() => {}); api.getNextConfig().then((c) => setCfg((old) => old && { ...old, ffmpegPath: c.ffmpegPath, ffprobePath: c.ffprobePath, ...{ binaryPath: (c as { binaryPath?: string }).binaryPath } })).catch(() => {}); }} />

      <div className="subtabs" style={{ marginTop: 22 }}>
        {TABS.map(([id, label]) => <button key={id} className={tab === id ? "active" : ""} onClick={() => setTab(id)}>{label}</button>)}
      </div>

      {tab === "server" && <>
      <div className="form" style={{ marginTop: 0 }}>
        <div className="row">
          <label>Bind address<input value={cfg.bindAddress} onChange={(e) => set({ bindAddress: e.target.value })} /></label>
          <label>Port<input type="number" value={cfg.port} onChange={(e) => set({ port: num(e) })} /></label>
          <label>Runtime folder<input value={cfg.runtimeDir} onChange={(e) => set({ runtimeDir: e.target.value })} /></label>
        </div>
        <div className="row">
          <label style={{ flex: 1 }}>Segment output folder<input value={cfg.outputFolder} onChange={(e) => set({ outputFolder: e.target.value })} placeholder="./output or a ramdisk e.g. /dev/shm/etv" /></label>
        </div>
        <div className="row">
          <label style={{ flex: 1 }}>Address TV apps use to reach this scheduler (channel logos, guide posters)
            <input value={cfg.publicUrl ?? ""} onChange={(e) => set({ publicUrl: e.target.value })} placeholder={logoAddr ? `${logoAddr.auto} (automatic)` : "automatic"} />
          </label>
        </div>
        <p className="muted" style={{ fontSize: 12, marginTop: 2 }}>
          Channel logos and the guide's programme posters are served by this scheduler, and the M3U/guide tell TV apps where to fetch them.
          Leave blank to use this machine's network address{logoAddr ? <> (<code>{logoAddr.auto}</code>)</> : null}.
          Behind a reverse proxy, enter the public address (e.g. <code>https://tv.example.com</code>) and have the proxy forward
          only <code>/logos/</code> and <code>/art/</code> on it to this scheduler — not the whole app, which has no login. Apply after changing.
        </p>
        <p className="muted" style={{ fontSize: 12, marginTop: 2 }}><b>Segment output folder:</b> where ErsatzTV next writes the video it's streaming. Use an absolute path to a ramdisk (e.g. <code>/dev/shm/etv</code> on Linux, or a RAM-disk drive on Windows) to avoid churning your NVMe. Relative paths resolve under the runtime folder. Click Apply after changing.</p>
      </div>

      <h2>FFmpeg</h2>
      <div className="form" style={{ marginTop: 0 }}>
        <div className="row">
          <label>ffmpeg path<input value={cfg.ffmpegPath} onChange={(e) => set({ ffmpegPath: e.target.value })} placeholder="C:\\…\\ffmpeg.exe" /></label>
          <label>ffprobe path<input value={cfg.ffprobePath} onChange={(e) => set({ ffprobePath: e.target.value })} placeholder="C:\\…\\ffprobe.exe" /></label>
        </div>
      </div>

      <h2>Starting and stopping channels</h2>
      <div className="form" style={{ marginTop: 0 }}>
        <div className="row">
          <label>Stop a channel nobody's watching after (seconds)
            <input type="number" min={0} value={cfg.session.idleTimeoutSec ?? ""} placeholder="90 (default)" onChange={(e) => setS({ idleTimeoutSec: optNum(e.target.value) })} /></label>
          <label>Segments before a channel starts
            <input type="number" min={1} max={10} value={cfg.session.readySegments ?? ""} placeholder="3 (default)" onChange={(e) => setS({ readySegments: optNum(e.target.value) })} /></label>
        </div>
        <ul className="muted" style={{ fontSize: 12, margin: "0 0 0 18px", padding: 0, lineHeight: 1.6 }}>
          <li><b>Stop a channel nobody's watching:</b> a channel keeps converting video while someone is tuned in, and stops this long after the last viewer leaves. <b>0</b> keeps every channel running all the time (instant tune-ins, but each one keeps using the processor or GPU). Blank uses 90 seconds.</li>
          <li><b>Segments before a channel starts:</b> how many 4-second pieces a channel makes before TV apps are told it's ready. Fewer starts faster; more gives a slow network a bigger cushion. Each one above 4 adds about 4 seconds to tuning in. Blank uses 3.</li>
        </ul>
      </div>

      <h2>Cache</h2>
      <div className="form" style={{ marginTop: 0 }}>
        <div className="row">
          <label style={{ flex: 2 }}>Cache folder
            <input value={cfg.cache.folder ?? ""} placeholder="the system temp folder (default)" onChange={(e) => setC({ folder: e.target.value })} /></label>
          <label>Keep unused cached files (days)
            <input type="number" min={1} value={cfg.cache.maxUnusedDays ?? ""} placeholder="30 (default)" onChange={(e) => setC({ maxUnusedDays: optNum(e.target.value) })} /></label>
        </div>
        <p className="muted" style={{ fontSize: 12, marginTop: 2 }}>ErsatzTV next keeps logos and overlays it has already resized, and compiled GPU tone-mapping shaders, so channels start faster. A folder that survives restarts (e.g. <code>runtime/cache</code>, or one on a fast drive) keeps that work; relative paths start in the scheduler's folder.</p>
      </div>

      <h2>When something goes wrong</h2>
      <div className="form" style={{ marginTop: 0 }}>
        <label className="switch"><input type="checkbox" checked={!!cfg.showFallbackError} onChange={(e) => set({ showFallbackError: e.target.checked })} /> Print the reason on the fallback picture</label>
        <label className="switch"><input type="checkbox" checked={!!cfg.saveReports} onChange={(e) => set({ saveReports: e.target.checked })} /> Save a troubleshooting report for each video that fails to play</label>
        <p className="muted" style={{ fontSize: 12, marginTop: 2 }}>
          When a video can't play, the channel shows its fallback picture until the next one. <b>Print the reason</b> writes why on that picture (handy while setting up; viewers see it too).
          <b> Save a report</b> writes ffmpeg's output, the channel's settings and the video's details into a folder per failure under <code>{cfg.runtimeDir || "runtime"}/reports</code>, to look at or share when asking for help.
        </p>
      </div>

      </>}

      {tab === "av" && <>
      <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>
        Channels are converted to one format as they stream, so TV apps get a steady picture size and sound. Every channel uses the
        default settings unless you give it a profile, e.g. a 640 × 480 one for retro channels.
        Click <b>Apply</b> and restart ErsatzTV next for a change to take effect.
      </p>
      <div className="subtabs" style={{ marginTop: 0 }}>
        <button className={!profile ? "active" : ""} onClick={() => setProf("")}>Default</button>
        {cfg.profiles.map((p) => <button key={p.id} className={profile?.id === p.id ? "active" : ""} onClick={() => setProf(p.id)}>{p.name || "Unnamed profile"}</button>)}
        <select value="" onChange={(e) => { if (e.target.value) addProfile(e.target.value); }} style={{ width: "auto" }} title="A second set of settings that some channels use" aria-label="Add a profile">
          <option value="">+ Add profile…</option>
          {STARTERS.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
        </select>
      </div>
      {profile && (
        <div className="form" style={{ marginTop: 0 }}>
          <div className="row">
            <label>Profile name<input value={profile.name} onChange={(e) => setProfile({ name: e.target.value })} /></label>
            <button className="danger" style={{ alignSelf: "end" }} onClick={removeProfile}>Delete profile</button>
          </div>
          <p className="muted" style={{ fontSize: 12, margin: 0 }}>
            {onProfile.length ? <>Used by <b>{onProfile.map((c) => c.name).join(", ")}</b>. </> : <>No channel uses it yet. </>}
            Click <b>Apply</b>, then pick it for a channel under <b>Channels → Channel settings → Streaming profile</b>.
            {" "}<button className="ghost" onClick={() => navigate("channels")}>Go to Channels →</button>
          </p>
          <p className="muted" style={{ fontSize: 12, margin: 0 }}>
            After changing the width or height, rebuild the channels that use it: their overlays and up-next cards are drawn at the channel's size.
          </p>
        </div>
      )}
      <div className="form" style={{ marginTop: 0 }}>
        <div className="row">
          <label>Width<input type="number" value={av.video.width} onChange={(e) => pv({ width: num(e) })} /></label>
          <label>Height<input type="number" value={av.video.height} onChange={(e) => pv({ height: num(e) })} /></label>
          <label>Video codec
            <select value={av.video.codec} onChange={(e) => pv({ codec: e.target.value })}>
              <option value="h264">H.264</option>
              <option value="hevc">HEVC (H.265)</option>
              {!["h264", "hevc"].includes(av.video.codec) && <option value={av.video.codec}>{av.video.codec}</option>}
            </select>
          </label>
          <label>Video kbps<input type="number" value={av.video.bitrateKbps} onChange={(e) => pv({ bitrateKbps: num(e) })} /></label>
        </div>
        <div className="row">
          <label>Hardware acceleration
            <select value={profile && profile.video.accel === undefined ? "default" : av.video.accel} onChange={(e) => pv({ accel: e.target.value === "default" ? undefined : e.target.value })}>
              {profile && <option value="default">Same as the default</option>}
              <option value="">Software (none)</option>
              <option value="cuda">NVIDIA (CUDA/NVENC)</option>
              <option value="qsv">Intel Quick Sync (QSV)</option>
              <option value="vaapi">VAAPI (Linux)</option>
              <option value="amf">AMD (AMF)</option>
              <option value="videotoolbox">VideoToolbox (macOS)</option>
              <option value="vulkan">Vulkan</option>
              <option value="rkmpp">Rockchip (RKMPP)</option>
            </select>
          </label>
          <label title="Used by software, NVIDIA, Vulkan and VAAPI encoding. Quick Sync tone-maps on its own. Software has no bt2390 and uses ErsatzTV next's default instead.">HDR→SDR tonemap
            <select value={av.video.tonemapAlgorithm} onChange={(e) => pv({ tonemapAlgorithm: e.target.value })}>
              <option value="linear">linear</option><option value="mobius">mobius</option><option value="hable">hable</option><option value="reinhard">reinhard</option><option value="bt2390">bt2390</option>
            </select>
          </label>
          <label title="What happens when a video's shape doesn't match the width and height above, e.g. a widescreen show on a 4:3 channel. Each channel can pick its own on the Channels page.">Other shapes
            <select value={av.video.scalingMode || "scale_and_pad"} onChange={(e) => pv({ scalingMode: e.target.value })}>
              <option value="scale_and_pad">Fit, with black bars</option>
              <option value="crop">Fill, cutting off the edges</option>
              <option value="stretch">Stretch to fill</option>
            </select>
          </label>
        </div>
        {!profile && <GpuPicker video={av.video} setV={pv} />}
        <div className="row">
          <label title="Interlaced videos (DVDs, old TV recordings) show comb-like lines on movement until they're deinterlaced. Videos that aren't interlaced are left alone.">Interlaced videos
            <select value={av.video.deinterlace ? "on" : ""} onChange={(e) => pv({ deinterlace: e.target.value === "on" })}>
              <option value="">Leave as they are</option><option value="on">Deinterlace</option>
            </select>
          </label>
          <label title="Every channel sent at one frame rate, with frames dropped or repeated to match. Channels that pass videos through untouched keep each video's own rate.">Frame rate
            <select value={av.video.frameRate ?? ""} onChange={(e) => pv({ frameRate: e.target.value })}>
              <option value="">Each video's own</option>
              <option value="24000/1001">23.976 (film)</option><option value="25">25 (PAL)</option><option value="30000/1001">29.97 (NTSC)</option>
              <option value="30">30</option><option value="50">50</option><option value="60000/1001">59.94</option><option value="60">60</option>
              {av.video.frameRate && !["24000/1001", "25", "30000/1001", "30", "50", "60000/1001", "60"].includes(av.video.frameRate) && <option value={av.video.frameRate}>{av.video.frameRate}</option>}
            </select>
          </label>
          <label title="How pictures are resized when it's done on the processor (software encoding, logos and overlays, some GPUs). Lanczos is the sharpest, Bilinear the fastest.">Resize quality
            <select value={av.video.scaleFlags ?? ""} onChange={(e) => pv({ scaleFlags: e.target.value })}>
              <option value="">Bicubic (default)</option><option value="lanczos">Lanczos (sharpest)</option><option value="spline">Spline</option>
              <option value="bilinear">Bilinear (faster)</option><option value="fast_bilinear">Fast bilinear (fastest)</option>
            </select>
          </label>
        </div>
        <div className="row">
          <label>Audio codec
            <select value={av.audio.codec} onChange={(e) => pa({ codec: e.target.value })}>
              <option value="aac">AAC</option>
              <option value="ac3">AC-3</option>
              {!["aac", "ac3"].includes(av.audio.codec) && <option value={av.audio.codec}>{av.audio.codec}</option>}
            </select>
          </label>
          <label>Audio kbps<input type="number" value={av.audio.bitrateKbps} onChange={(e) => pa({ bitrateKbps: num(e) })} /></label>
          <label>Channels<input type="number" value={av.audio.channels} onChange={(e) => pa({ channels: num(e) })} /></label>
          <label className="switch" style={{ alignSelf: "end", paddingBottom: 8 }}>
            <input type="checkbox" checked={av.audio.normalizeLoudness} onChange={(e) => pa({ normalizeLoudness: e.target.checked })} /> Normalize loudness
          </label>
        </div>
        <ul className="muted" style={{ fontSize: 12, margin: "0 0 0 18px", padding: 0, lineHeight: 1.6 }}>
          <li><b>Width / height:</b> the picture size channels are sent at, e.g. 1920 × 1080 (1080p) or 1280 × 720 (720p).</li>
          <li><b>Video kbps:</b> how much data a second of picture uses. Higher looks better but needs more network; 2000–4000 suits 720p, 4000–8000 suits 1080p.</li>
          <li><b>Codecs:</b> H.264 video and AAC audio play on everything. HEVC needs about half the data for the same picture but only newer TVs and apps play it; AC-3 (Dolby Digital) suits surround sound.</li>
          <li><b>Hardware acceleration:</b> lets the graphics card do the converting, which saves a lot of processor time. Check what works on this machine under Troubleshooting → System.</li>
          <li><b>HDR→SDR tonemap:</b> how HDR (4K, Dolby Vision) videos are turned into normal colours for ordinary TVs. Linear is safe; Hable and Mobius keep more detail in bright areas.</li>
          <li><b>Other shapes:</b> what happens when a video isn't the shape set above, e.g. a 4:3 cartoon on a widescreen channel. Each channel can pick its own on the Channels page.</li>
          <li><b>GPU</b> (Vulkan, AMD and VAAPI): which graphics card does the work when there's more than one. <b>Find GPUs</b> lists the ones ErsatzTV next can use.</li>
          <li><b>Interlaced videos:</b> DVD rips and TV recordings are often interlaced and show comb-like lines when things move. <b>Deinterlace</b> smooths them; other videos aren't touched.</li>
          <li><b>Frame rate:</b> leave on “Each video's own” unless a TV or app struggles when the rate changes between shows.</li>
          <li><b>Resize quality:</b> only matters when the processor resizes the picture; Lanczos is sharper, Bilinear is lighter on a slow processor.</li>
          <li><b>Normalize loudness:</b> evens out the volume between shows and commercials.</li>
        </ul>
      </div>
      {!profile && <><h2>Fallback picture</h2>
      <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>The default for every channel; a channel can pick its own under Channels → Channel settings.</p>
      <div className="form" style={{ marginTop: 0 }}>
        <FallbackPicker value={cfg.fallbackImage ?? "black"} onChange={(v) => set({ fallbackImage: v })} channel="" />
      </div></>}
      </>}

      {tab === "upnext" && <>
      <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>
        Turns the animated “coming up next” card on or off for every channel. It plays at the start of the last break
        before a show and lists the next {cfg.upNext.count} programme{cfg.upNext.count === 1 ? "" : "s"} with their start times, from the
        channel's guide. Pick each channel's design (or turn the card off for one channel) under Channels → Channel settings.
        Rebuild the channels after turning this on.
      </p>
      <div className="form">
        <div className="row">
          <label className="switch" style={{ alignSelf: "end", paddingBottom: 8 }}>
            <input type="checkbox" checked={cfg.upNext.enabled} onChange={(e) => setU({ enabled: e.target.checked })} /> Show “coming up next” cards
          </label>
          <label>Shows to list<input type="number" min={1} max={6} value={cfg.upNext.count} onChange={(e) => setU({ count: Math.max(1, Math.min(6, num(e))) })} disabled={!cfg.upNext.enabled} /></label>
          <label>Card length (seconds)<input type="number" min={3} max={60} value={Math.round(cfg.upNext.durationMs / 1000)} onChange={(e) => setU({ durationMs: Math.max(3, Math.min(60, num(e))) * 1000 })} disabled={!cfg.upNext.enabled} /></label>
        </div>
        <div className="row">
          <label style={{ flex: 1 }}>Font file (TTF for the card text)<input value={cfg.upNext.fontFile} onChange={(e) => setU({ fontFile: e.target.value })} placeholder="C:/Windows/Fonts/arialbd.ttf" disabled={!cfg.upNext.enabled} /></label>
        </div>
      </div>
      </>}

      {tab === "guide" && <>
      <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>
        Adds a scrolling TV guide as its own channel, like the old cable preview channels: your channels down the side,
        half-hour columns across, a clock at the top and background music. It's drawn live from every channel's guide.
        To set it up, tick <b>Enable guide channel</b>, click <b>Apply</b> to add it to the lineup, then build playouts.
        {" "}<button className="ghost" onClick={() => navigate("troubleshoot", { tab: "play", guide: "1" })} title="Play the guide in a temporary ErsatzTV next, with these settings (save them first)">Test the guide →</button>
      </p>
      {guideCheck && (guideCheck.drawtext
        ? <p className="muted" style={{ fontSize: 12 }}>✓ Your ffmpeg can draw the guide.</p>
        : <p className="warn" style={{ fontSize: 12 }}>
            {guideCheck.found
              ? <>Your ffmpeg (<code>{guideCheck.ffmpeg}</code>) can't draw text, so the guide channel would stay blank. </>
              : <>The scheduler couldn't run ffmpeg (<code>{guideCheck.ffmpeg}</code>), so the guide channel can't play. </>}
            Install the ErsatzTV ffmpeg under <b>Programs</b> at the top of this page, or set <b>ffmpeg path</b> on the Server tab to a full ffmpeg build.
          </p>)}
      <div className="form">
        <div className="row">
          <label className="switch" style={{ alignSelf: "end", paddingBottom: 8 }}>
            <input type="checkbox" checked={cfg.guide.enabled} onChange={(e) => setG({ enabled: e.target.checked })} /> Enable guide channel
          </label>
          <label>Channel #<input value={cfg.guide.number} onChange={(e) => setG({ number: e.target.value })} disabled={!cfg.guide.enabled} /></label>
          <label>Name<input value={cfg.guide.name} onChange={(e) => setG({ name: e.target.value })} disabled={!cfg.guide.enabled} /></label>
          <label>Group<input value={cfg.guide.group} onChange={(e) => setG({ group: e.target.value })} disabled={!cfg.guide.enabled} /></label>
        </div>
        <div className="row">
          <label>Columns (half-hours)<input type="number" min={1} max={5} value={cfg.guide.columns} onChange={(e) => setG({ columns: Math.max(1, Math.min(5, num(e))) })} disabled={!cfg.guide.enabled} /></label>
          <label>Scroll speed (px/sec)<input type="number" min={10} max={300} value={cfg.guide.scrollSpeed} onChange={(e) => setG({ scrollSpeed: Math.max(10, Math.min(300, num(e))) })} disabled={!cfg.guide.enabled} /></label>
          <label>Refresh (minutes)<input type="number" min={5} max={120} value={cfg.guide.refreshMin} onChange={(e) => setG({ refreshMin: Math.max(5, Math.min(120, num(e))) })} disabled={!cfg.guide.enabled} /></label>
          <label>Featured rotate (sec)<input type="number" min={5} max={600} value={cfg.guide.promoRotateSec ?? 30} onChange={(e) => setG({ promoRotateSec: Math.max(5, Math.min(600, num(e))) })} disabled={!cfg.guide.enabled} /></label>
          <label>Theme
            <select value={cfg.guide.theme ?? "classic"} onChange={(e) => setG({ theme: e.target.value })} disabled={!cfg.guide.enabled}>
              {(guideThemes.length ? guideThemes : [{ id: "classic", label: "Classic" }]).map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
            </select>
          </label>
        </div>
        <div className="row">
          <label style={{ flex: 2 }}>Background music folder<input value={cfg.guide.musicFolder} onChange={(e) => setG({ musicFolder: e.target.value })} placeholder="C:\\Media\\guide-music (random track each refresh; blank = silent)" disabled={!cfg.guide.enabled} /></label>
        </div>
        <div className="row">
          <label style={{ flex: 2 }}>Promo/trailer clips folder<input value={cfg.guide.promoFolder} onChange={(e) => setG({ promoFolder: e.target.value })} placeholder="C:\\Media\\guide-promos (random clip in the corner window; blank = placeholder)" disabled={!cfg.guide.enabled} /></label>
        </div>
      </div>
      <h2>Logo</h2>
      <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>The guide channel's icon in TV apps' channel lists and guides, like any channel's logo. Uploads save right away; click <b>Apply</b> and restart next for TV apps to pick it up.</p>
      <div className="row" style={{ alignItems: "center", gap: 14 }}>
        <div onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files?.[0]; if (f) void uploadGuideLogo(f); }}
          title="Drop an image here to use it as the logo"
          style={{ width: 120, height: 80, border: "1px dashed var(--border, #475569)", borderRadius: 8, display: "flex", alignItems: "center", justifyContent: "center", overflow: "hidden" }}>
          {logoSrc(cfg.guide.logo)
            ? <img src={logoSrc(cfg.guide.logo)} alt="Guide channel logo" style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }} />
            : <span className="muted" style={{ fontSize: 11, textAlign: "center", padding: 6 }}>{guideLogoBusy ? "Uploading…" : "No logo — drop an image here"}</span>}
        </div>
        <div className="actions" style={{ margin: 0 }}>
          <button onClick={() => guideLogoInput.current?.click()} disabled={guideLogoBusy}>{cfg.guide.logo ? "Replace logo…" : "Upload logo…"}</button>
          {cfg.guide.logo && <button onClick={removeGuideLogo} disabled={guideLogoBusy}>Remove</button>}
          <input ref={guideLogoInput} type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml,image/bmp" style={{ display: "none" }}
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void uploadGuideLogo(f); }} />
        </div>
      </div>
      <div className="form">
        <div className="row">
          <label style={{ flex: 2 }}>Or a web address<input value={/^https?:\/\//i.test(cfg.guide.logo) ? cfg.guide.logo : ""} onChange={(e) => setG({ logo: e.target.value })} placeholder="https://…/logo.png — then Save settings" /></label>
        </div>
      </div>
      </>}

      {tab === "plex" && <>
      <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>
        Plex's Live TV &amp; DVR only works with HDHomeRun tuners, so the scheduler can pretend to be one. Plex tunes a channel,
        the scheduler asks ErsatzTV next for it and passes it on as the plain video stream a tuner sends (no re-encoding).
        It runs on its own port, so Plex never needs the dashboard. Jellyfin, Emby and Channels DVR can use it too, though they
        also take next's M3U directly.
      </p>
      <div className="form">
        <div className="row">
          <label className="switch" style={{ alignSelf: "end", paddingBottom: 8 }}>
            <input type="checkbox" checked={cfg.hdhr.enabled} onChange={(e) => setH({ enabled: e.target.checked })} /> Act as an HDHomeRun tuner
          </label>
          <label>Port<input type="number" min={1} max={65535} value={cfg.hdhr.port} onChange={(e) => setH({ port: num(e) })} /></label>
          <label title="How many channels can play or record at once. Each one is a channel next is streaming.">Tuners<input type="number" min={1} max={32} value={cfg.hdhr.tuners} onChange={(e) => setH({ tuners: Math.max(1, Math.min(32, num(e))) })} /></label>
          <label>Name in Plex<input value={cfg.hdhr.name} onChange={(e) => setH({ name: e.target.value })} /></label>
        </div>
      </div>
      <p className="muted" style={{ fontSize: 12 }}>Click <b>Save settings</b> below to turn it on or off; no restart needed.</p>

      {hdhr && (hdhr.error
        ? <p className="warn" style={{ fontSize: 12 }}>The tuner couldn't start: {hdhr.error}</p>
        : hdhr.listening
          ? <div className="card">
              <div className="ok" style={{ marginBottom: 6 }}>✓ Tuner running at <code>{hdhr.address}</code> · {hdhr.tuners} tuner{hdhr.tuners === 1 ? "" : "s"}</div>
              <h3 style={{ margin: "8px 0 4px" }}>Add it to Plex</h3>
              <ol style={{ margin: "0 0 0 18px", padding: 0, fontSize: 13, lineHeight: 1.7 }}>
                <li>In Plex, open <b>Settings → Live TV &amp; DVR → Set up Plex DVR</b>.</li>
                <li>If Plex doesn't find it on its own, choose <b>Don't see your HDHomeRun device? Enter its network address manually</b> and
                  type <code>{hdhr.address}</code> <button className="ghost" onClick={() => copy(hdhr.address)}>Copy</button></li>
                <li>Plex lists your channels. Keep them all, or untick the ones you don't want.</li>
                <li>For the guide, choose <b>Have an XMLTV guide on your server? Click here to use that instead</b> and enter
                  {" "}<code>{hdhr.guideUrl}</code> <button className="ghost" onClick={() => copy(hdhr.guideUrl)}>Copy</button></li>
                <li>Plex matches guide channels by number. Check the list and finish.</li>
              </ol>
              <p className="muted" style={{ fontSize: 12 }}>
                ErsatzTV next must be running (top of this page). After adding or renumbering channels, click <b>Apply</b>, restart next,
                then in Plex use <b>Scan channels</b> and refresh the guide.
              </p>
            </div>
          : cfg.hdhr.enabled ? <p className="muted" style={{ fontSize: 12 }}>Save settings to start the tuner.</p> : null)}

      {hdhr?.listening && <>
        <h2>Test a tune</h2>
        <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>Tunes a channel through the tuner just as Plex would, keeps about 12 seconds, and checks how long it took to start and what Plex receives.</p>
        <div className="actions">
          <select value={tuneCh} onChange={(e) => setTuneCh(e.target.value)} style={{ width: "auto" }}>
            {enabled.slice().sort(compareChannelNumbersOf).map((c) => <option key={c.name} value={c.meta?.number}>{c.meta?.number} · {c.name}</option>)}
          </select>
          <button className="primary" onClick={runTuneTest} disabled={tuneTest === "running"}>{tuneTest === "running" ? "Tuning… (up to a minute)" : "Test tune"}</button>
        </div>
        {tuneTest && tuneTest !== "running" && (
          <div className={`verify ${tuneTest.ok ? "" : "bad"}`} style={{ margin: "6px 0" }}>
            <div className="status">{tuneTest.ok ? "✓ Plex would get a picture" : "✗ The tune didn't work"}</div>
            {tuneTest.ok && <div className="muted">Started in {tuneTest.firstByteSec} s · {tuneTest.seconds} s captured ({tuneTest.mb} MB) · video {tuneTest.video} · audio {tuneTest.audio || "none"}</div>}
            {tuneTest.problem && <div className="muted">{tuneTest.problem}</div>}
            {tuneTest.advice && <div className="warn" style={{ marginTop: 4 }}>{tuneTest.advice}</div>}
          </div>
        )}
        {hdhr.inUse.length > 0 && <>
          <h2>In use</h2>
          <table className="history">
            <thead><tr><th>Channel</th><th>Watching</th><th>For</th><th>Sent</th></tr></thead>
            <tbody>{hdhr.inUse.map((t, i) => <tr key={i}><td>{t.channel} · {t.name}</td><td>{t.client}</td><td>{fmtUptime(t.sinceSec)}</td><td>{t.mb} MB</td></tr>)}</tbody>
          </table>
        </>}
      </>}
      </>}

      {tab === "lineup" && <>
      <p className="muted" style={{ marginTop: 0 }}>Enabled channels go into the lineup in number order. Change numbers, groups and ids on each channel's settings.</p>
      <table className="history">
        <thead><tr>{LINEUP_COLS.map((c) => (
          <th key={c.key} className="sortable" aria-sort={lineupSort.key === c.key ? (lineupSort.dir === "asc" ? "ascending" : "descending") : "none"} onClick={() => sortBy(c.key)}>
            {c.label}<span className="sort-mark">{lineupSort.key === c.key ? (lineupSort.dir === "asc" ? " ▲" : " ▼") : ""}</span>
          </th>
        ))}</tr></thead>
        <tbody>
          {lineupRows.map((c) => (
            <tr key={c.name}>
              <td>{c.meta?.number}</td><td>{c.name}</td><td>{c.meta?.tvgId}</td><td>{c.meta?.group}</td>
              <td className={c.meta?.enabled ? "ok" : "muted"}>{c.meta?.enabled ? "yes" : "no"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </>}

      <div className="actions sticky-actions">
        <button className="primary" onClick={apply} title="Save, then write lineup.json and every channel's config.json">Apply</button>
        <button onClick={save}>Save settings</button>
        <span className="muted" style={{ fontSize: 12 }}><b>Apply</b> saves and hands the settings to ErsatzTV next (restart it to load them); <b>Save settings</b> only stores them here.</span>
        {msg && <span className="ok">{msg}</span>}
      </div>
      {result?.unsupported?.length ? <div className="verify bad" style={{ margin: "6px 0" }}><div className="status">⚠ Some settings were left out</div><div className="muted">The installed ErsatzTV next can't read these yet, so the channels were written without them: {result.unsupported.join("; ")}. Use “Update” under Programs to install the latest release, then Apply again.</div></div> : null}
      {result && <p className="muted">Wrote <code>{result.lineup}</code>{result.skipped.length ? ` · removed ${result.skipped.length} stale config(s)` : ""}. If “Keep ErsatzTV next running” is on, use the <b>Restart</b> button above to load the new lineup.</p>}
    </section>
  );
}
