/**
 * Technical QA of a rendered video: format, duration and frame rate from ffprobe, black
 * stretches (blackdetect) and frozen stretches (freezedetect). Creative quality is not
 * measured here: a person reviews the contact sheet.
 */
import { probe, type VideoInfo } from "./media.ts";
import { run } from "./run.ts";

export interface QaExpect {
  width: number;
  height: number;
  duration: number;
  fps: number;
  /**
   * A soundtrack was requested: the file must carry audible audio. Music must not be
   * near-silent overall (mean); sparse sound effects only need to be heard (peak).
   */
  audio?: "music" | "effects";
  /** Seconds of the closing card, which may hold still until the end. */
  closingHold?: number;
  /** The concept's ground colour: a near-black brand ground is not a black screen. */
  ground?: string;
}

export interface Interval {
  start: number;
  end: number;
  duration: number;
}

export interface QaReport {
  passed: boolean;
  video: VideoInfo;
  checks: { name: string; passed: boolean; detail: string }[];
  black: Interval[];
  frozen: Interval[];
}

/** Black longer than this fails. Short black at cuts is reported only. */
export const MAX_BLACK_SECONDS = 0.5;
/** A still picture longer than this fails: a launch film should not stall. */
export const MAX_FREEZE_SECONDS = 3;

/**
 * blackdetect's pixel threshold (fraction of the luma range). 0.10 by default; under a dark
 * brand ground it drops below the ground's own luma, so only true black (a missing frame,
 * an unloaded video) still counts.
 */
export function blackThreshold(ground?: string): number {
  if (!ground || !/^#[0-9a-f]{6}$/i.test(ground)) return DEFAULT_BLACK_TH;
  const n = Number.parseInt(ground.slice(1), 16);
  const luma = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return Math.round(Math.min(DEFAULT_BLACK_TH, Math.max(0.02, luma - 0.03)) * 1000) / 1000;
}

const DEFAULT_BLACK_TH = 0.1;

export function parseIntervals(stderr: string, prefix: "black" | "freeze"): Interval[] {
  const out: Interval[] = [];
  if (prefix === "black") {
    for (const m of stderr.matchAll(/black_start:([0-9.]+)\s+black_end:([0-9.]+)\s+black_duration:([0-9.]+)/g)) {
      out.push({ start: Number(m[1]), end: Number(m[2]), duration: Number(m[3]) });
    }
    return out;
  }
  const starts = [...stderr.matchAll(/freeze_start:\s*([0-9.]+)/g)].map((m) => Number(m[1]));
  const durations = [...stderr.matchAll(/freeze_duration:\s*([0-9.]+)/g)].map((m) => Number(m[1]));
  const ends = [...stderr.matchAll(/freeze_end:\s*([0-9.]+)/g)].map((m) => Number(m[1]));
  starts.forEach((start, i) => {
    const end = ends[i];
    const duration = durations[i] ?? (end !== undefined ? end - start : Number.NaN);
    out.push({ start, end: end ?? start + duration, duration });
  });
  return out;
}

export async function qa(file: string, expect: QaExpect): Promise<QaReport> {
  const video = await probe(file);
  const det = await run(
    ["ffmpeg", "-hide_banner", "-nostats", "-i", file, "-an", "-vf", `blackdetect=d=0.1:pix_th=${blackThreshold(expect.ground)},freezedetect=n=0.003:d=1`, "-f", "null", "-"],
    { timeoutMs: 600_000 },
  );
  if (det.code !== 0) throw new Error(`ffmpeg detection failed: ${det.stderr.slice(-400)}`);
  const black = parseIntervals(det.stderr, "black");
  const frozen = parseIntervals(det.stderr, "freeze");
  // A freeze that runs to the end has no freeze_end: close it at the video end.
  for (const f of frozen) {
    if (!Number.isFinite(f.duration)) {
      f.end = video.duration;
      f.duration = video.duration - f.start;
    }
  }
  const longBlack = black.filter((b) => b.duration > MAX_BLACK_SECONDS);
  // A still closing card is intended: a freeze that runs to the end may last as long as it.
  const allowedAtEnd = Math.max(MAX_FREEZE_SECONDS, (expect.closingHold ?? 0) + 0.5);
  const longFreeze = frozen.filter((f) => f.duration > (Math.abs(f.end - video.duration) < 0.1 ? allowedAtEnd : MAX_FREEZE_SECONDS));
  const audio = expect.audio ? await audioLevel(file) : undefined;
  const checks = [
    { name: "resolution", passed: video.width === expect.width && video.height === expect.height, detail: `${video.width}x${video.height} (expected ${expect.width}x${expect.height})` },
    { name: "duration", passed: Math.abs(video.duration - expect.duration) <= 0.1, detail: `${video.duration}s (expected ${expect.duration}s)` },
    { name: "frame rate", passed: Math.abs(video.nominalFps - expect.fps) < 0.01 && !video.variableFrameRate, detail: `${video.nominalFps} fps, ${video.variableFrameRate ? "variable" : "constant"}` },
    { name: "codec", passed: video.codec === "h264", detail: video.codec },
    { name: "black", passed: longBlack.length === 0, detail: longBlack.length ? longBlack.map((b) => `${b.start}-${b.end}s`).join(", ") : `none over ${MAX_BLACK_SECONDS}s (${black.length} short)` },
    ...(audio !== undefined
      ? [
          {
            name: "audio",
            passed: audio !== null && audio.max > MIN_PEAK_DB && (expect.audio !== "music" || audio.mean > MIN_MUSIC_MEAN_DB),
            detail: audio === null ? `no audio stream, but ${expect.audio === "music" ? "music" : "sound effects"} were requested` : `peak ${audio.max} dB, mean ${audio.mean} dB${expect.audio === "music" ? ` (music: mean must be over ${MIN_MUSIC_MEAN_DB} dB)` : ""}`,
          },
        ]
      : []),
    { name: "frozen", passed: longFreeze.length === 0, detail: longFreeze.length ? longFreeze.map((f) => `${f.start}-${round(f.end)}s`).join(", ") : `none over ${MAX_FREEZE_SECONDS}s (${frozen.length} shorter)` },
  ];
  return { passed: checks.every((c) => c.passed), video, checks, black, frozen };
}

/** A soundtrack whose loudest moment is below this is effectively silent. Sparse clicks have a low mean, so the peak is what counts. */
export const MIN_PEAK_DB = -30;
/** With music, the track as a whole must be audible too. */
export const MIN_MUSIC_MEAN_DB = -50;

/** Mean and peak volume in dB of the audio, or null when there is no audio stream. */
export async function audioLevel(file: string): Promise<{ mean: number; max: number } | null> {
  const streams = await run(["ffprobe", "-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0", file], { timeoutMs: 60_000 });
  if (streams.code !== 0 || streams.stdout.trim() === "") return null;
  const r = await run(["ffmpeg", "-hide_banner", "-nostats", "-i", file, "-vn", "-af", "volumedetect", "-f", "null", "-"], { timeoutMs: 300_000 });
  const db = (name: string) => {
    const m = new RegExp(`${name}:\\s*(-?[0-9.]+|-inf) dB`).exec(r.stderr);
    return !m ? null : m[1] === "-inf" ? -120 : Number(m[1]);
  };
  const mean = db("mean_volume");
  const max = db("max_volume");
  return mean === null || max === null ? null : { mean, max };
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}
