/**
 * 3D films: one small Rust crate per app and idea, rendered with FFrames. The crate holds
 * the direction (story, colours, type, light, camera, music); assets/stage holds what every
 * film shares. These helpers write the crate's skeleton and hand it the recordings.
 */
import { basename, relative } from "node:path";
import type { Mark, Tap } from "./marks.ts";
import { VERSIONS } from "./versions.ts";

export const FILM_NAME = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

/** What assets/stage reads as `takes/<id>.json`. */
export interface TakeFile {
  file: string;
  width: number;
  height: number;
  /** Time of every frame: the recorder writes one only when the picture changes. */
  frames: number[];
  marks: Record<string, number>;
  taps: Tap[];
  /** Where the elements the test named were, as fractions of the recording. */
  areas: Record<string, { x0: number; y0: number; x1: number; y1: number }>;
  /** The recording these times belong to. */
  source: SourceStamp;
}

export interface SourceStamp {
  size: number;
  mtimeMs: number;
}

/** Recording seconds of a moment, as assets/stage reads it: a mark or `tap2`, with an offset, or seconds. */
export function momentOf(take: Pick<TakeFile, "marks" | "taps">, moment: string): number | null {
  if (/^\d+(\.\d+)?$/.test(moment)) return Number(moment);
  const m = /^(.+?)([+-]\d+(?:\.\d+)?)?$/.exec(moment);
  const name = m?.[1] ?? "";
  const tap = /^tap(\d+)$/.exec(name)?.[1];
  const t = Object.hasOwn(take.marks, name) ? take.marks[name] : tap ? take.taps[Number(tap) - 1]?.t : undefined;
  return t === undefined ? null : Math.max(0, t + Number(m?.[2] ?? 0));
}

/** Frame times from `ffprobe -show_entries frame=pts_time -of csv=p=0`, increasing and unique. */
export function frameTimes(csv: string): number[] {
  const times = csv
    .split(/\r?\n/)
    .map((line) => line.replace(/,.*$/, "").trim())
    .filter((s) => s !== "")
    .map(Number)
    .filter((t) => Number.isFinite(t));
  return [...new Set(times)].sort((a, b) => a - b);
}

export function takeFile(id: string, capture: { width: number; height: number; marks: Record<string, Mark>; taps: Tap[]; areas?: TakeFile["areas"] }, frames: number[], source: SourceStamp): TakeFile {
  if (frames.length === 0) throw new Error(`no frame times in the capture "${id}"`);
  return {
    file: `${id}.mp4`,
    width: capture.width,
    height: capture.height,
    frames,
    marks: Object.fromEntries(Object.entries(capture.marks).map(([name, m]) => [name, m.t])),
    taps: capture.taps,
    areas: capture.areas ?? {},
    source,
  };
}

/**
 * The Cargo package of the film in `filmDir`. Films share one build folder, where two packages
 * of the same name would run each other's program, so the name carries the folder's hash.
 */
export function packageName(filmDir: string): string {
  return `${basename(filmDir)}-${new Bun.CryptoHasher("sha256").update(filmDir).digest("hex").slice(0, 8)}`;
}

/** The line of Cargo.toml that finds assets/stage from a film. */
export function stageDependency(filmDir: string, stageDir: string): string {
  return `stage = { path = ${JSON.stringify(relative(filmDir, stageDir))} }`;
}

/** Cargo.toml of a film. The engine version is pinned by assets/stage; Cargo makes them agree. */
export function filmCargo(filmDir: string, stageDir: string): string {
  return `[package]
name = "${packageName(filmDir)}"
version = "0.1.0"
edition = "2024"
publish = false

[dependencies]
${stageDependency(filmDir, stageDir)}
fframes = { version = "=${VERSIONS.fframes}", default-features = false, features = ["cpu_renderer", "compile-time-svgtree", "cli", "h264", "libav-agree-gpl", "3d", "wgpu"] }

[workspace]

[profile.release]
incremental = true
codegen-units = 16
`;
}

/** What was rendered, from the line FFrames ends a render with. */
export function parseRendered(output: string): { frames: number; seconds: number; width: number; height: number } | null {
  const m = [...output.matchAll(/frames (\d+)\.\.(\d+) \(([0-9.]+)s\.\.([0-9.]+)s\) (\d+)x(\d+)/g)].at(-1);
  if (!m) return null;
  return { frames: Number(m[2]) - Number(m[1]), seconds: Number(m[4]) - Number(m[3]), width: Number(m[5]), height: Number(m[6]) };
}
