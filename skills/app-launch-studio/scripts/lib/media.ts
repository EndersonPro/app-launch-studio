/**
 * Media helpers on top of ffprobe/ffmpeg. Videos are never loaded into memory: ffmpeg
 * streams them, and we only parse its text output.
 */
import { existsSync, rmSync } from "node:fs";
import { parseSsim } from "./repeat.ts";
import { run } from "./run.ts";

export interface VideoInfo {
  codec: string;
  width: number;
  height: number;
  /** Seconds, from the container. */
  duration: number;
  /** The stream's nominal rate (r_frame_rate), e.g. 60 for a simctl recording. */
  nominalFps: number;
  /** Encoded frames per second of footage: what the viewer actually gets. */
  effectiveFps: number;
  frames: number;
  /** Longest gap between two frames, in seconds (long gaps = a still screen in VFR footage). */
  maxFrameGap: number;
  /** Timestamp of the last frame; seeking past it yields no picture. */
  lastFrameTime: number;
  variableFrameRate: boolean;
  sizeBytes: number;
}

const FFPROBE_TIMEOUT_MS = 60_000;

function rate(text: string | undefined): number {
  const [n, d] = (text ?? "0/1").split("/").map(Number);
  return d ? (n ?? 0) / d : 0;
}

/** Parses the two ffprobe outputs probe() requests. Exposed for tests. */
export function parseProbe(streamJson: string, ptsCsv: string): VideoInfo {
  const data = JSON.parse(streamJson) as {
    streams?: { codec_name?: string; width?: number; height?: number; r_frame_rate?: string; avg_frame_rate?: string }[];
    format?: { duration?: string; size?: string };
  };
  const s = data.streams?.[0];
  if (!s) throw new Error("no video stream");
  const pts = ptsCsv
    .split("\n")
    .map((l) => Number.parseFloat(l))
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b);
  let maxGap = 0;
  for (let i = 1; i < pts.length; i++) maxGap = Math.max(maxGap, (pts[i] ?? 0) - (pts[i - 1] ?? 0));
  const duration = Number.parseFloat(data.format?.duration ?? "0") || 0;
  const nominal = rate(s.r_frame_rate);
  const frames = pts.length;
  const effective = duration > 0 ? frames / duration : 0;
  return {
    codec: s.codec_name ?? "unknown",
    width: s.width ?? 0,
    height: s.height ?? 0,
    duration,
    nominalFps: round(nominal),
    effectiveFps: round(effective),
    frames,
    maxFrameGap: round(maxGap, 3),
    lastFrameTime: round(pts.at(-1) ?? 0, 3),
    // CFR footage has every gap at 1/fps; allow 50% jitter before calling it variable.
    variableFrameRate: nominal > 0 && maxGap > 1.5 / nominal,
    sizeBytes: Number.parseInt(data.format?.size ?? "0", 10) || 0,
  };
}

/** A decoded frame differing from the previous one by more than this counts as a change. */
export const CHANGE_SCORE = 0.000003;
const CHANGE_FILTER = "scale=402:-2,select='gte(scene\\,0)',metadata=print:key=lavfi.scene_score:file=-";
/** Everything that decides which frames count as changes: part of the analysis cache key. */
export const CHANGE_DETECTION_ID = `${CHANGE_SCORE}|${CHANGE_FILTER}`;

/**
 * Moments where the picture changes, in decoded time (what a render plays): every decoded
 * frame, without frame-rate conversion, whose scene score against the previous frame is
 * above CHANGE_SCORE. Typing a letter scores ~1e-5; repeated frames (a constant-frame-rate
 * import) score 0. Packet timestamps are not used: in the simulator's HEVC files they do not
 * match decoded time.
 */
export async function changeTimes(path: string): Promise<number[]> {
  const r = await run(
    ["ffmpeg", "-hide_banner", "-nostats", "-i", path, "-an", "-fps_mode", "passthrough", "-vf", CHANGE_FILTER, "-f", "null", "-"],
    { timeoutMs: 300_000 },
  );
  if (r.code !== 0) throw new Error(`ffmpeg change detection failed: ${r.stderr.slice(-400)}`);
  return parseChangeScores(r.stdout).filter((f) => f.score > CHANGE_SCORE).map((f) => f.t);
}

export function parseChangeScores(text: string): { t: number; score: number }[] {
  const out: { t: number; score: number }[] = [];
  let t: number | undefined;
  for (const line of text.split("\n")) {
    const time = /pts_time:(-?[0-9.]+)/.exec(line);
    if (time) t = Number(time[1]);
    const score = /lavfi\.scene_score=([0-9.]+)/.exec(line);
    if (score && t !== undefined) {
      out.push({ t, score: Number(score[1]) });
      t = undefined;
    }
  }
  return out;
}

export async function probe(path: string): Promise<VideoInfo> {
  const [streams, pts] = await Promise.all([
    run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name,width,height,r_frame_rate,avg_frame_rate:format=duration,size", "-of", "json", path], { timeoutMs: FFPROBE_TIMEOUT_MS }),
    run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time", "-of", "csv=p=0", path], { timeoutMs: FFPROBE_TIMEOUT_MS }),
  ]);
  if (streams.code !== 0) throw new Error(`ffprobe failed on ${path}: ${streams.stderr.trim() || "no output"}`);
  if (pts.code !== 0) throw new Error(`ffprobe could not read frame times of ${path}: ${pts.stderr.trim() || "no output"}`);
  const info = parseProbe(streams.stdout, pts.stdout);
  if (info.frames === 0) throw new Error(`${path} has no video frames`);
  return info;
}

/** Times (seconds) where the picture changes, from ffmpeg scene detection on a small proxy. */
export async function sceneChanges(path: string, threshold = 0.004): Promise<number[]> {
  const r = await run(
    ["ffmpeg", "-hide_banner", "-nostats", "-i", path, "-an", "-vf", `scale=240:-2,select='gt(scene\\,${threshold})',showinfo`, "-f", "null", "-"],
    { timeoutMs: 300_000 },
  );
  if (r.code !== 0) throw new Error(`ffmpeg scene detection failed: ${r.stderr.slice(-400)}`);
  return parseShowinfoTimes(r.stderr);
}

export function parseShowinfoTimes(stderr: string): number[] {
  return [...stderr.matchAll(/pts_time:\s*([0-9.]+)/g)].map((m) => Number.parseFloat(m[1] ?? "")).filter(Number.isFinite);
}

export interface ActiveWindow {
  /** First and last visual change, or null when the picture never changes. */
  firstChange: number | null;
  lastChange: number | null;
  /** Suggested trim: lead-in before the first change, hold after the last, within [0, duration]. */
  trimIn: number;
  trimOut: number;
}

/**
 * Where the action is. Automation tools often idle before acting (Maestro takes seconds
 * to start), so the recording's first and last visual changes, padded by the scenario's
 * lead-in and hold, are a better cut than wall-clock timestamps.
 */
export function activeWindow(changes: number[], duration: number, leadIn: number, hold: number): ActiveWindow {
  if (changes.length === 0) return { firstChange: null, lastChange: null, trimIn: 0, trimOut: round(duration, 3) };
  const first = Math.min(...changes);
  const last = Math.max(...changes);
  return {
    firstChange: round(first, 3),
    lastChange: round(last, 3),
    trimIn: round(Math.max(0, first - leadIn), 3),
    trimOut: round(Math.min(duration, last + hold), 3),
  };
}

/**
 * The time to seek to for the frame on screen at `seconds`. The simulator records a frame only
 * when the picture changes, and a seek lands on the first frame at or after a time: on a still
 * screen, that is the next screen.
 */
export async function shownAt(path: string, seconds: number): Promise<number> {
  const r = await run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time", "-of", "csv=p=0", path], { timeoutMs: FFPROBE_TIMEOUT_MS });
  const times = r.stdout.split("\n").map((l) => Number.parseFloat(l)).filter((t) => Number.isFinite(t));
  const before = times.filter((t) => t <= seconds + 0.002);
  return before.length > 0 ? Math.max(0, Math.max(...before) - 0.001) : seconds;
}

/** Writes one PNG: the frame on screen at `seconds`. */
export async function extractFrame(path: string, seconds: number, out: string): Promise<void> {
  rmSync(out, { force: true });
  const seek = await shownAt(path, seconds);
  const r = await run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-ss", String(Math.max(0, seek)), "-i", path, "-frames:v", "1", out], { timeoutMs: 60_000 });
  // ffmpeg can exit 0 and write nothing when the seek lands past the last frame.
  if (r.code !== 0 || !existsSync(out)) throw new Error(`could not extract a frame at ${seconds}s: ${r.stderr.trim() || "no frame there"}`);
}

/**
 * How alike two frames are (SSIM, 0..1), the status bar left out: its clock and battery
 * change between takes. Both are scaled to the first one's size. Null when ffmpeg cannot say.
 */
export async function frameSimilarity(a: string, b: string): Promise<number | null> {
  const crop = "crop=iw:ih*0.93:0:ih*0.07";
  const r = await run(
    ["ffmpeg", "-hide_banner", "-nostats", "-i", a, "-i", b, "-lavfi", `[0]${crop},format=yuv420p[x];[1]${crop},format=yuv420p[y0];[y0][x]scale2ref[y][x2];[x2][y]ssim`, "-f", "null", "-"],
    { timeoutMs: 60_000 },
  );
  return r.code === 0 ? parseSsim(r.stderr) : null;
}

function round(n: number, digits = 2): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}
