/**
 * Where a film is published decides its size, its length, and which part of the picture the
 * platform covers. `film.ts new --for` fixes it; `check` and `render` hold the film to it.
 */
import type { Problem } from "./texts.ts";

export interface Safe {
  /** Margins to keep free of text, in pixels of the film. */
  top: number;
  bottom: number;
  left: number;
  right: number;
  /** A column of buttons on the right: a wider margin from `y` down. */
  rail?: { y: number; right: number };
}

export interface Destination {
  use: string;
  width: number;
  height: number;
  safe: Safe;
  /** Text outside `safe` stops a render (`error`) or is only pointed out. */
  safeLevel: Problem["level"];
  seconds: { min: number; max: number; level: Problem["level"] };
}

export const DESTINATIONS = {
  "app-store": {
    use: "App preview on the App Store page. Only the recording itself, with text over it (App Review 2.3.4)",
    width: 886,
    height: 1920,
    safe: { top: 40, bottom: 40, left: 40, right: 40 },
    safeLevel: "warning",
    seconds: { min: 15, max: 30, level: "error" },
  },
  // What TikTok, Reels and Shorts cover of an ad, the largest of the three on each side (their ad
  // templates, December 2026). Long captions on TikTok cover more.
  ad: {
    use: "Paid ad on TikTok, Reels or Shorts",
    width: 1080,
    height: 1920,
    safe: { top: 288, bottom: 672, left: 120, right: 120, rail: { y: 840, right: 300 } },
    safeLevel: "error",
    seconds: { min: 6, max: 60, level: "warning" },
  },
  // No platform publishes margins for ordinary posts: these are estimates, so only a warning.
  social: {
    use: "Ordinary post on TikTok, Reels, Shorts or stories",
    width: 1080,
    height: 1920,
    safe: { top: 200, bottom: 420, left: 60, right: 60, rail: { y: 900, right: 190 } },
    safeLevel: "warning",
    seconds: { min: 6, max: 60, level: "warning" },
  },
  feed: {
    use: "4:5 post in the feed of Instagram, LinkedIn or X",
    width: 1080,
    height: 1350,
    safe: { top: 60, bottom: 60, left: 60, right: 60 },
    safeLevel: "warning",
    seconds: { min: 6, max: 60, level: "warning" },
  },
  web: {
    use: "Landscape: the app's web page, YouTube, Product Hunt, a talk",
    width: 1920,
    height: 1080,
    safe: { top: 54, bottom: 54, left: 96, right: 96 },
    safeLevel: "warning",
    seconds: { min: 6, max: 90, level: "warning" },
  },
} satisfies Record<string, Destination>;

export type DestinationName = keyof typeof DESTINATIONS;

export function isDestination(name: unknown): name is DestinationName {
  return typeof name === "string" && Object.hasOwn(DESTINATIONS, name);
}

/** The film's size. Apple takes one per kind of screen, so a preview follows its recording. */
export function filmSize(name: DestinationName, recording: { width: number; height: number }): { width: number; height: number } {
  const { width, height } = DESTINATIONS[name];
  if (name !== "app-store") return { width, height };
  const [short, long] = [Math.min(recording.width, recording.height), Math.max(recording.width, recording.height)];
  // iPhone with a notch or island; iPhone with a home button (16:9); iPad.
  const [w, h] = long / short > 1.9 ? [886, 1920] : long / short > 1.6 ? [1080, 1920] : [1200, 1600];
  return recording.width > recording.height ? { width: h, height: w } : { width: w, height: h };
}

/** What ffprobe says of a render, as far as a destination cares. */
export interface Delivered {
  seconds: number;
  fps: number;
  bytes: number;
  video: { codec: string; profile: string; level: number; pixels: string; matrix: string; primaries: string; transfer: string; bitrate: number };
  audio: { codec: string; channels: number; rate: number } | null;
}

export function parseDelivered(json: string): Delivered {
  type Stream = Record<string, string | number | undefined>;
  const data = JSON.parse(json) as { streams?: Stream[]; format?: { duration?: string; size?: string } };
  const v = data.streams?.find((s) => s.codec_type === "video");
  const a = data.streams?.find((s) => s.codec_type === "audio");
  if (!v) throw new Error("no video stream");
  const [n, d] = String(v.r_frame_rate ?? "0/1").split("/").map(Number);
  return {
    seconds: Number(data.format?.duration ?? 0),
    fps: (n ?? 0) / (d || 1),
    bytes: Number(data.format?.size ?? 0),
    video: {
      codec: String(v.codec_name ?? ""),
      profile: String(v.profile ?? ""),
      level: Number(v.level ?? 0),
      pixels: String(v.pix_fmt ?? ""),
      matrix: String(v.color_space ?? "unknown"),
      primaries: String(v.color_primaries ?? "unknown"),
      transfer: String(v.color_transfer ?? "unknown"),
      bitrate: Number(v.bit_rate ?? 0),
    },
    audio: a ? { codec: String(a.codec_name ?? ""), channels: Number(a.channels ?? 0), rate: Number(a.sample_rate ?? 0) } : null,
  };
}

/** `check` and `render` both say it: it is known before rendering. */
export function lengthProblems(name: DestinationName, seconds: number): Problem[] {
  const { min, max, level } = DESTINATIONS[name].seconds;
  return seconds < min || seconds > max ? [{ level, what: `${round(seconds)} s long; ${name} takes ${min} to ${max} s` }] : [];
}

/** The picture may stand still this long between two changes, and at the end (lib/qa.ts allows 3 and 5). */
const HOLD = 2.9;
const LAST_HOLD = 4.5;

/**
 * A first pace for a store preview: each change of the recording, held where it can be read until the
 * whole lasts Apple's 15 s. `note` when the recording is too short for that, or too long.
 */
export function storeCues(take: { frames: number[]; marks: Record<string, number> }): { cues: [number, string][]; seconds: number; note?: string } {
  const { min, max } = DESTINATIONS["app-store"].seconds;
  const end = take.frames.at(-1) ?? 0;
  const moments = Object.entries(take.marks).filter(([, t]) => t > 0.3 && t < end).sort((a, b) => a[1] - b[1]);
  const starts = [0, ...moments.map(([, t]) => t)];
  const lengths = starts.map((t, i) => (starts[i + 1] ?? end) - t);
  // Only what is added is limited here: what the recording does by itself is its own.
  const room = lengths.map((l, i) => Math.max(0, (i === lengths.length - 1 ? LAST_HOLD : HOLD) - l));
  const missing = Math.max(0, min + 0.5 - end);
  const available = room.reduce((a, b) => a + b, 0);
  const share = available > 0 ? Math.min(1, missing / available) : 0;
  const cues: [number, string][] = [];
  let at = 0;
  starts.forEach((_, i) => {
    cues.push([Math.round(at * 10) / 10, i === 0 ? "0" : moments[i - 1]![0]]);
    at += lengths[i]! + room[i]! * share;
  });
  const seconds = Math.min(max, Math.max(min, Math.round(at * 10) / 10));
  if (missing > available + 0.5) return { cues, seconds, note: `the recording lasts ${round(end)} s and holds ${moments.length} changes: even waiting on each one it reaches ${round(end + available)} s, and Apple takes ${min} at least. Join another scenario, or ask for a longer recording before going on` };
  if (end > max) return { cues, seconds, note: `the recording lasts ${round(end)} s and Apple takes ${max} at most: choose the moments that tell the story and cue only those` };
  return missing > 0 ? { cues, seconds, note: `the recording lasts ${round(end)} s and Apple takes ${min} at least: the cues in main.rs wait on each picture until it lasts ${seconds} s. A longer recording would move more` } : { cues, seconds };
}

/** Where a render falls short of what its destination asks for. */
export function deliveryProblems(name: DestinationName, file: Delivered): Problem[] {
  const out: Problem[] = [];
  const add = (level: Problem["level"], what: string) => out.push({ level, what });
  const { matrix, primaries, transfer, pixels } = file.video;
  if ([matrix, primaries, transfer].some((c) => c !== "bt709")) add("error", `colour tagged ${matrix}/${primaries}/${transfer}, not bt709: players may shift the brand's colours. Render through stage::run`);
  if (pixels !== "yuv420p") add("error", `pixel format ${pixels}: many players only take yuv420p`);
  if (name !== "app-store") return out;
  if (file.video.codec !== "h264" || file.video.level > 40 || !/^(Constrained )?(Baseline|Main|High)$/.test(file.video.profile)) add("error", `${file.video.codec} ${file.video.profile} level ${file.video.level / 10}: Apple takes H.264 up to High 4.0`);
  if (file.fps > 30.01) add("error", `${round(file.fps)} fps: Apple takes up to 30`);
  if (file.bytes > 500e6) add("error", `${Math.round(file.bytes / 1e6)} MB: Apple takes up to 500`);
  if (file.video.bitrate > 0 && (file.video.bitrate < 9e6 || file.video.bitrate > 12.5e6)) add("warning", `${round(file.video.bitrate / 1e6)} Mbps: Apple asks for 10 to 12`);
  if (!file.audio || file.audio.codec !== "aac" || file.audio.channels !== 2 || ![44_100, 48_000].includes(file.audio.rate)) add("error", "the sound must be stereo AAC at 44.1 or 48 kHz, even when it is silent");
  return out;
}

/** Rust without its comments (`//` in the middle of an address is not one). */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"])\/\/.*$/gm, "$1");
}

/** Pictures the film names that are not in its media/: the engine draws nothing and says nothing. */
export function pictureProblems(sources: string[], media: string[]): Problem[] {
  const named = sources.flatMap((s) => [...code(s).matchAll(/(?:href=|get_image\()\s*"([^"{}:]+\.(?:png|jpe?g|webp|svg|gif))"/gi)].map((m) => m[1]!));
  return [...new Set(named)].filter((f) => !media.includes(f)).map((f) => ({ level: "error", what: `the picture "${f}" is not in media/, so it is missing from the film` }));
}

/**
 * A film that does not draw at the size of its destination: the picture comes out squashed or cut.
 * `canvas` is its SVG. Sizes of other destinations left in the source are what --from leaves behind.
 */
export function sizeProblems(size: { width: number; height: number }, film: { width: number; height: number; canvas: [number, number] }, sources: string[]): Problem[] {
  const out: Problem[] = [];
  if (film.width !== size.width || film.height !== size.height) out.push({ level: "error", what: `the film is ${film.width}x${film.height}; its destination is ${size.width}x${size.height}: set WIDTH and HEIGHT` });
  if (film.canvas[0] !== film.width || film.canvas[1] !== film.height) out.push({ level: "error", what: `the <svg> is ${film.canvas.join("x")} and the film ${film.width}x${film.height}: the picture is squashed. Use Self::WIDTH and Self::HEIGHT` });
  const sides = [...new Set(Object.values(DESTINATIONS).flatMap((d) => [d.width, d.height]))].filter((n) => n !== film.width && n !== film.height);
  // Width and height left as they were when the film was turned on its side.
  const swapped = film.width === film.height ? /$^/ : new RegExp(`\\bwidth=["{]${film.height}\\b|\\bheight=["{]${film.width}\\b|[^\\w.]${film.height}(\\.0*)?,\\s*${film.width}(\\.0*)?[^\\w.]`);
  const left = sources.flatMap((s) => code(s).split("\n").flatMap((l, i) => (sides.some((n) => new RegExp(`(^|[^\\w.#])${n}(\\.0*)?([^\\w.]|$)`).test(l)) || swapped.test(l) ? [i + 1] : [])));
  if (left.length > 0) out.push({ level: "warning", what: `the source still has the size of another destination (line ${left.slice(0, 8).join(", ")}): in camera.project, a rect or an <image> it leaves the picture cut or out of place. Use Self::WIDTH and Self::HEIGHT` });
  return out;
}

/** An App Store preview may only show captures of the app: no device, no 3D. */
export function storeSourceProblems(sources: string[]): Problem[] {
  return /\b(three_d|Phone::new|Renderer::new)\b/.test(sources.map(code).join("\n"))
    ? [{ level: "error", what: "a preview for the App Store may only show the recording itself (App Review 2.3.4): take the 3D scene and the phone out, and keep them for the other destinations" }]
    : [];
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}
