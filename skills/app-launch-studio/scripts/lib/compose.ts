/**
 * Builds a HyperFrames project (one per format) from a concept and real captures.
 *
 * Rules learned in the first render spike and kept here:
 * - one root composition per project, assets inside the project (no ../ paths);
 * - only <video> and <img> with data-start are timed; wrappers and text are untimed, hidden
 *   in CSS, and shown or hidden by the paused GSAP timeline (seek-safe; no set at position 0,
 *   which does not render while the playhead sits at 0);
 * - no randomness, no clocks, no network: fonts and GSAP are local files.
 *
 * Captures are hard-linked into the project (they are large, and the project only reads
 * them); fonts, images and GSAP are copied, so editing the project never touches a source.
 */
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import type { Beat, Concept, FontRef, Zoom } from "./concept.ts";
import { seconds, type Tap } from "./marks.ts";
import { run } from "./run.ts";
import { mixWav, type SfxEvent } from "./sfx.ts";
import { type Cut, rawPieces, toRaw, toTight } from "./timemap.ts";

export const GSAP_VERSION = "3.15.0";
/** sha256 of gsap@3.15.0 dist/gsap.min.js from the npm registry (checked on every use). */
export const GSAP_SHA256 = "92bb9a96476f983d212a2bc4f54c889039c1696dd4461d40a736860938570fbb";

export interface Format {
  name: "landscape" | "portrait" | "social";
  width: number;
  height: number;
}

export const FORMATS = {
  landscape: { name: "landscape", width: 1920, height: 1080 },
  portrait: { name: "portrait", width: 1080, height: 1920 },
  /** The short cut for Reels, TikTok and Shorts: 9:16, socialTimeline, dead time cut harder. */
  social: { name: "social", width: 1080, height: 1920 },
  sample: { name: "landscape", width: 1280, height: 720 },
} as const satisfies Record<string, Format>;

/** What compose needs from a capture manifest. */
export interface CaptureInput {
  file: string;
  width: number;
  height: number;
  trimIn: number;
  trimOut: number;
  /** A still of the end state, used to hold when a beat outlasts the action. Must exist when set. */
  endFrame?: string;
  /** Dead time cut from the recording (raw seconds), see lib/timemap.ts. */
  cuts?: Cut[];
  /** Taps in capture seconds, with the point touched (fractions of the recording) when known. */
  taps?: Tap[];
}

/** The capture in tight time: its action window with the cuts taken out. */
export function tightView(capture: CaptureInput): CaptureInput {
  if (!capture.cuts?.length) return capture;
  return { ...capture, trimIn: toTight(capture.cuts, capture.trimIn), trimOut: toTight(capture.cuts, capture.trimOut) };
}

export interface TimedBeat {
  beat: Beat;
  start: number;
  duration: number;
}

const RHYTHM = { calm: 1.25, measured: 1, brisk: 0.8 } as const;
/**
 * Cross-fade at cuts, before the rhythm factor: the next beat fades in over the one leaving,
 * which fades out a little behind it, so no cut pops and none dips to the ground.
 */
export const XFADE = 0.5;
/** With holdEnd, the recording still plays at least this long. */
const MIN_PLAY_SECONDS = 0.5;
/** Length of a zoom move, before the rhythm factor: slow enough to read as a camera, not a cut. */
export const ZOOM_MOVE = 0.9;
/** Between two zooms closer than this (plus both moves), the camera goes straight across. */
export const ZOOM_REST = 0.8;
/**
 * Top camera speed, on average over a move: frame short sides per second (panning) or e-folds
 * of scale per second (zooming). A move that travels further takes longer, so a long pan
 * glides instead of whipping across the screen (sine.inOut peaks at about 1.6× this).
 */
export const CAMERA_SPEED = 0.4;
/** motion.cameraSpeed: the top speed and the shortest move, against normal. */
export const CAMERA_SPEEDS = { slow: { speed: 0.7, move: 1.3 }, normal: { speed: 1, move: 1 }, fast: { speed: 1.4, move: 0.8 } } as const;
/** A move starts up to this share of its length before its moment (it anticipates). */
const LEAD = 0.4;
/** A zoom holds at least this long before an optional return to rest. */
const HOLD = 0.4;
/** No move is squeezed under this share of its length by the next one. */
const SQUEEZE = 0.75;
/** The camera's curve: gentle at both ends and in the middle (sine peaks at 1.6× its mean). */
export const CAMERA_EASE = "sine.inOut";
/** How much a held zoom keeps growing until it moves on (a slow drift). */
export const ZOOM_DRIFT = 1.04;
/** A zoom capped below this scale is dropped: it would hide the copy for no visible gain. */
export const MIN_EFFECTIVE_ZOOM = 1.08;
/** A detail shot's move takes this much longer than a zoom's. */
export const TIGHT_MOVE = 1.6;
/** Longest a detail shot (tight zoom) should hold, in capture seconds. */
export const TIGHT_MAX = 3;
/** Shortest zoom worth showing, in seconds on screen. */
export const MIN_ZOOM_SECONDS = 1;

// ---------------------------------------------------------------- timing

/** The full film: every beat at its own length. */
export function fullTimeline(beats: Beat[]): TimedBeat[] {
  let t = 0;
  return beats.map((beat) => {
    const tb = { beat, start: round(t), duration: beat.seconds };
    t += beat.seconds;
    return tb;
  });
}

/**
 * A sample: the hook (at most 2 s), the first demo beat, and the CTA (at most 2 s), fitted
 * to `total` seconds. The demo gets whatever is left.
 */
export function sampleTimeline(beats: Beat[], total: number): TimedBeat[] {
  const hook = beats[0]?.kind === "hook" ? beats[0] : undefined;
  const demo = beats.find((b) => b.kind === "demo");
  const cta = beats.at(-1)?.kind === "cta" ? beats.at(-1) : undefined;
  if (!demo) throw new Error("a sample needs a demo beat");
  const hookS = hook ? Math.min(hook.seconds, 2) : 0;
  const ctaS = cta ? Math.min(cta.seconds, 2) : 0;
  const demoS = Math.max(1, total - hookS - ctaS);
  const picked: [Beat, number][] = [];
  if (hook) picked.push([hook, hookS]);
  picked.push([demo, demoS]);
  if (cta) picked.push([cta, ctaS]);
  let t = 0;
  return picked.map(([beat, duration]) => {
    const tb = { beat, start: round(t), duration: round(duration) };
    t += duration;
    return tb;
  });
}

/**
 * The social cut: hook (at most 2 s), every demo and proof beat shortened in proportion to
 * fit, and the CTA (at most 2.5 s), in `total` seconds. A shortened beat anchors at the end
 * of its action (the result), its holdEnd scales with it, and with dead time cut harder
 * (maxStillFor social) it still shows the interaction that leads there.
 */
export function socialTimeline(beats: Beat[], total: number): TimedBeat[] {
  const hook = beats[0]?.kind === "hook" ? beats[0] : undefined;
  const cta = beats.at(-1)?.kind === "cta" ? beats.at(-1) : undefined;
  const middle = beats.filter((b) => b !== hook && b !== cta);
  if (middle.length === 0) throw new Error("a social cut needs a demo beat");
  const hookS = hook ? Math.min(hook.seconds, 2) : 0;
  const ctaS = cta ? Math.min(cta.seconds, 2.5) : 0;
  const room = Math.max(middle.length * SOCIAL_MIN_BEAT, total - hookS - ctaS);
  const sum = middle.reduce((s, b) => s + b.seconds, 0);
  const k = Math.min(1, room / sum);
  const lengths = middle.map((b) => Math.max(Math.min(b.seconds, SOCIAL_MIN_BEAT), Math.round(b.seconds * k * 10) / 10));
  // Rounding leftovers go to the longest beat, so the cut lands on `total` when it can.
  const spare = Math.round((Math.min(room, sum) - lengths.reduce((s, x) => s + x, 0)) * 10) / 10;
  const longest = lengths.indexOf(Math.max(...lengths));
  lengths[longest] = Math.round(((lengths[longest] as number) + spare) * 10) / 10;
  const picked: [Beat, number][] = [];
  if (hook) picked.push([hook, hookS]);
  // A shortened beat keeps its end: the result is the payoff a feed must not miss, and the
  // slow opening is what goes (dead time is already cut harder here).
  middle.forEach((b, i) => {
    const seconds = lengths[i] as number;
    picked.push([seconds < b.seconds ? { ...b, anchor: "end", offset: 0 } : b, seconds]);
  });
  if (cta) picked.push([cta, ctaS]);
  let t = 0;
  return picked.map(([beat, duration]) => {
    const tb = { beat, start: round(t), duration: round(duration) };
    t += duration;
    return tb;
  });
}

/** A beat in the social cut is never shorter than this. */
const SOCIAL_MIN_BEAT = 2.5;

/**
 * Longest still kept from a capture's dead time, by rhythm. The social cut keeps less:
 * feeds are scrolled, not watched.
 */
export function maxStillFor(rhythm: keyof typeof RHYTHM, social = false): number {
  const base = { calm: 1.25, measured: 1, brisk: 0.8 }[rhythm];
  return Math.round(base * (social ? 0.6 : 1) * 100) / 100;
}

/**
 * Which part of a capture a beat shows. A shorter beat keeps the end of the action (the
 * result; anchor "end", the default) or its start (anchor "start"). A longer beat plays the
 * whole action and then holds on the end frame; without an end frame it starts earlier in
 * the recording instead (the lead-in is a still screen), as far as the file allows.
 */
export function mediaSegment(capture: CaptureInput, seconds: number, anchor: "end" | "start" = "end", offset = 0): { mediaStart: number; playFor: number; holdFor: number } {
  const window = capture.trimOut - capture.trimIn;
  if (seconds <= window) {
    // With anchor start, `offset` skips into the action, as far as the beat still fits.
    const from = Math.min(capture.trimIn + offset, capture.trimOut - seconds);
    return anchor === "start"
      ? { mediaStart: round(from), playFor: round(seconds), holdFor: 0 }
      : { mediaStart: round(capture.trimOut - seconds), playFor: round(seconds), holdFor: 0 };
  }
  if (capture.endFrame) return { mediaStart: round(capture.trimIn), playFor: round(window), holdFor: round(seconds - window) };
  const mediaStart = Math.max(0, capture.trimOut - seconds);
  const playFor = capture.trimOut - mediaStart;
  if (playFor + 0.001 < seconds) throw new Error(`the capture has ${round(capture.trimOut)}s of footage and no end frame to hold; the beat needs ${seconds}s`);
  return { mediaStart: round(mediaStart), playFor: round(playFor), holdFor: 0 };
}

/**
 * The segment a beat shows. `holdEnd` reserves the last seconds of the beat for the end
 * frame (the result, held long enough to read), when the capture has one and the shot
 * reaches the end of the action. In a cut shorter than the beat (a sample) the hold
 * scales down in proportion.
 */
export function beatSegment(raw: CaptureInput, beat: Pick<Beat, "anchor" | "offset" | "holdEnd" | "seconds">, seconds: number): { mediaStart: number; playFor: number; holdFor: number } {
  // Segments are in tight time (dead time cut); offsets read as seconds of action shown.
  const capture = tightView(raw);
  // A sample cuts the beat short: the hold shrinks with it, so the action still leads.
  const scaled = (beat.holdEnd ?? 0) * Math.min(1, seconds / beat.seconds);
  const holdEnd = capture.endFrame ? round(Math.min(scaled, seconds - MIN_PLAY_SECONDS)) : 0;
  if (holdEnd <= 0) return mediaSegment(capture, seconds, beat.anchor ?? "end", beat.offset ?? 0);
  const seg = mediaSegment(capture, round(seconds - holdEnd), beat.anchor ?? "end", beat.offset ?? 0);
  // Holding the end frame only follows on when the shot reaches the end of the action. With
  // anchor start, a shot that stops earlier would jump from mid-action to the result, so it
  // plays the whole beat instead (concept check warns about it).
  if (seg.mediaStart + seg.playFor < capture.trimOut - 0.05) return mediaSegment(capture, seconds, beat.anchor ?? "end", beat.offset ?? 0);
  return { ...seg, holdFor: round(seg.holdFor + holdEnd) };
}

// ---------------------------------------------------------------- assets

async function sha256File(path: string): Promise<string> {
  const h = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(path).stream()) h.update(chunk);
  return h.digest("hex");
}

/**
 * GSAP from the local cache, verified by sha256 on every use. Fetched once with
 * `npm pack` (no runtime dependency) and written atomically.
 */
export async function ensureGsap(cacheRoot = join(homedir(), ".cache", "app-launch-studio")): Promise<string> {
  const dir = join(cacheRoot, "gsap", GSAP_VERSION);
  const target = join(dir, "gsap.min.js");
  if (existsSync(target)) {
    if ((await sha256File(target)) === GSAP_SHA256) return target;
    rmSync(target, { force: true }); // truncated or altered: fetch again
  }
  const work = mkdtempSync(join(tmpdir(), "als-gsap-"));
  try {
    const pack = await run(["npm", "pack", `gsap@${GSAP_VERSION}`, "--silent"], { cwd: work, timeoutMs: 120_000 });
    if (pack.code !== 0) throw new Error(`npm pack gsap@${GSAP_VERSION} failed: ${pack.stderr.trim()}`);
    const tgz = pack.stdout.trim().split("\n").at(-1) ?? "";
    const untar = await run(["tar", "xzf", tgz, "package/dist/gsap.min.js"], { cwd: work, timeoutMs: 60_000 });
    if (untar.code !== 0) throw new Error(`could not unpack ${tgz}: ${untar.stderr.trim()}`);
    const fetched = join(work, "package", "dist", "gsap.min.js");
    const sum = await sha256File(fetched);
    if (sum !== GSAP_SHA256) throw new Error(`gsap@${GSAP_VERSION} from npm has sha256 ${sum}, expected ${GSAP_SHA256}; refusing to use it`);
    mkdirSync(dir, { recursive: true });
    const tmp = `${target}.tmp-${process.pid}`;
    copyFileSync(fetched, tmp);
    renameSync(tmp, target);
    return target;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Large, read-only media: hard link when possible (no extra disk), else copy. */
function linkOrCopy(source: string, target: string): void {
  rmSync(target, { force: true });
  try {
    linkSync(source, target);
  } catch {
    copyFileSync(source, target);
  }
}

function copy(source: string, target: string): void {
  rmSync(target, { force: true });
  copyFileSync(source, target);
}

// ---------------------------------------------------------------- html

export function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

/**
 * Words as spans for kinetic text. `*…*` marks emphasis, which may cover several words and
 * may touch punctuation: "*claras*," stays one word.
 */
export function wordSpans(text: string): string {
  let inEm = false;
  const words: string[] = [];
  for (const token of text.split(/\s+/).filter(Boolean)) {
    let html = inEm ? '<span class="em">' : "";
    for (const part of token.split(/(\*)/)) {
      if (part === "*") {
        html += inEm ? "</span>" : '<span class="em">';
        inEm = !inEm;
      } else {
        html += escapeHtml(part);
      }
    }
    if (inEm) html += "</span>";
    words.push(`<span class="w">${html.replaceAll('<span class="em"></span>', "")}</span>`);
  }
  return words.join(" ");
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function overlaps(a: Box, b: Box): boolean {
  return a.w > 0 && b.w > 0 && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/**
 * Device box and text box for a beat, by composition and format, in pixels. The device
 * is fitted inside the frame and never overlaps the text: when they would, it moves below.
 */
export function layout(concept: Concept, format: Format, aspect: number, beatKind: Beat["kind"]): { device: Box; text: Box; textAlign: "left" | "center" } {
  const l = rawLayout(concept, format, aspect, beatKind);
  let device = clampBox(l.device, format);
  if (overlaps(device, l.text)) {
    const gap = Math.min(format.width, format.height) * 0.02;
    const top = l.text.y + l.text.h + gap;
    const k = Math.min(1, (format.height - top - gap) / device.h);
    const w = device.w * k;
    device = { x: device.x + (device.w - w) / 2, y: top, w, h: device.h * k };
  }
  return { ...l, device };
}

/** Shrinks a device box (keeping its centre and aspect) until it fits the frame with a small margin. */
function clampBox(b: Box, format: Format): Box {
  if (b.w === 0) return b;
  const m = Math.min(format.width, format.height) * 0.02;
  const k = Math.min(1, (format.width - 2 * m) / b.w, (format.height - 2 * m) / b.h);
  const w = b.w * k;
  const h = b.h * k;
  const x = Math.min(Math.max(b.x + b.w / 2 - w / 2, m), format.width - m - w);
  const y = Math.min(Math.max(b.y + b.h / 2 - h / 2, m), format.height - m - h);
  return { x, y, w, h };
}

function rawLayout(concept: Concept, format: Format, aspect: number, beatKind: Beat["kind"]): { device: Box; text: Box; textAlign: "left" | "center" } {
  const { width: W, height: H } = format;
  const portrait = H > W;
  const comp = concept.style.composition === "split" && portrait ? "stacked" : concept.style.composition;
  const treatment = concept.style.deviceTreatment;
  // The phone is always whole and at the recording's proportions; treatments change its size
  // and its bezel, never its shape. cropped-focus is the largest: closeness comes from zooms.
  const scale = treatment === "cropped-focus" ? 1.2 : treatment === "full-bleed" ? 1.1 : 1;
  const boxAspect = aspect;
  const fitH = (hFrac: number) => {
    const h = Math.min(H * hFrac * scale, H * 0.96);
    return { h, w: h * boxAspect };
  };
  const none = { x: 0, y: 0, w: 0, h: 0 };

  if (beatKind === "hook" || beatKind === "cta") {
    const center = comp !== "split" || beatKind === "cta";
    return {
      device: none,
      text: portrait ? { x: W * 0.08, y: H * 0.3, w: W * 0.84, h: H * 0.4 } : center ? { x: W * 0.12, y: H * 0.22, w: W * 0.76, h: H * 0.56 } : { x: W * 0.09, y: H * 0.22, w: W * 0.6, h: H * 0.56 },
      textAlign: center ? "center" : "left",
    };
  }
  if (portrait) {
    if (comp === "centered") {
      const d = fitH(0.76);
      return { device: { x: (W - d.w) / 2, y: H * 0.19, ...d }, text: { x: W * 0.08, y: H * 0.04, w: W * 0.84, h: H * 0.13 }, textAlign: "center" };
    }
    const d = fitH(0.64);
    return { device: { x: (W - d.w) / 2, y: H - d.h - H * 0.04, ...d }, text: { x: W * 0.08, y: H * 0.05, w: W * 0.84, h: H * 0.22 }, textAlign: "left" };
  }
  if (comp === "split") {
    const d = fitH(0.86);
    return { device: { x: W * 0.7 - d.w / 2, y: (H - d.h) / 2, ...d }, text: { x: W * 0.09, y: H * 0.3, w: W * 0.42, h: H * 0.4 }, textAlign: "left" };
  }
  if (comp === "centered") {
    const d = fitH(0.88);
    return { device: { x: (W - d.w) / 2, y: (H - d.h) / 2, ...d }, text: { x: W * 0.05, y: H * 0.36, w: Math.max(W * 0.2, W * 0.5 - d.w / 2 - W * 0.08), h: H * 0.28 }, textAlign: "left" };
  }
  // stacked, landscape: a slim text band on top, the device under it.
  const d = fitH(0.76);
  return { device: { x: (W - d.w) / 2, y: H * 0.2, ...d }, text: { x: W * 0.1, y: H * 0.03, w: W * 0.8, h: H * 0.15 }, textAlign: "center" };
}

export interface ComposeInput {
  concept: Concept;
  format: Format;
  timeline: TimedBeat[];
  captures: Record<string, CaptureInput>;
  outDir: string;
  gsapFile: string;
  /** Product name for the closing card when the concept has no kicker (app.yaml app.name). */
  brand: string;
  /** App icon (PNG) for the closing card. */
  icon?: string;
  music?: string;
  /** Sound effects on the film timeline (planSfx); mixed into assets/sfx.wav. */
  sfx?: SfxEvent[];
}

export interface CamState {
  x: number;
  y: number;
  scale: number;
}

/**
 * Camera move for a zoom: the beat's stage (device and its copy) scales by `scale` and
 * shifts so `point` (frame pixels) lands at the centre of the frame. The scale is capped
 * so the screen is never wider than the frame: app rows span the full width, and cutting
 * them reads as a mistake. That holds for a `tight` zoom (a detail shot) too: it moves
 * slower and may hold shorter, but never cuts a row; in a vertical frame it is as close
 * as the width allows. The stage scales from its top-left corner.
 */
export function zoomTransform(frame: { w: number; h: number }, screenWidth: number, point: { x: number; y: number }, scale: number, drift = 1): CamState {
  const widthCap = (frame.w * 0.96) / screenWidth;
  const capped = Math.max(1, Math.min(scale, widthCap));
  // Capped to (almost) nothing: no move at all, rather than a pan that slides the device away.
  if (capped < MIN_EFFECTIVE_ZOOM) return { x: 0, y: 0, scale: 1 };
  // `drift` grows a held zoom a little, around the same point, never past the frame width.
  const k = Math.max(capped, Math.min(capped * drift, (frame.w * 0.99) / screenWidth));
  return { x: round(frame.w / 2 - k * point.x), y: round(frame.h / 2 - k * point.y), scale: round(k) };
}

/**
 * Camera keyframes for one beat, in film time: [time, state, duration] moves. Zooms are in
 * capture time and are mapped through the segment the beat shows; a zoom that starts
 * before the beat moves in at the cut, one that ends after it stays in until the cut, or,
 * with `restAtEnd` (the next beat shows the phone too), comes back out to be at rest on the
 * cut when there is time to do it unhurried, so the cut changes the screen, not the framing.
 *
 * Like a camera operator, a move anticipates: it starts up to LEAD of its length before its
 * moment, so it lands as the thing happens. It lasts `move` (tight: ×TIGHT_MOVE), longer when
 * `travel` says its distance needs it, and gives way to the next move's start.
 */
export function zoomMoves(
  zooms: Zoom[],
  seg: { mediaStart: number },
  beat: { start: number; duration: number },
  move: number,
  transform: (z: Zoom) => CamState,
  /** Capture (raw) time to tight time, when dead time was cut. */
  tight: (t: number) => number = (t) => t,
  options: { travel?: (from: CamState, to: CamState) => number; restAtEnd?: boolean } = {},
): ZoomMove[] {
  const travel = options.travel ?? (() => 0);
  const end = beat.start + beat.duration;
  const toFilm = (t: number) => beat.start + (tight(t) - seg.mediaStart);
  const rest: CamState = { x: 0, y: 0, scale: 1 };
  // A zoom with less than MIN_ZOOM_SECONDS on screen would only jerk in and out: skipped.
  const mapped = zooms
    .map((z) => ({ z, from: toFilm(seconds(z.at)), to: toFilm(seconds(z.until)) }))
    .filter((m) => Math.min(m.to, end) - Math.max(m.from, beat.start) >= MIN_ZOOM_SECONDS);
  // The shots, in order: each zoom, and a return to rest where there may be room for one.
  // `base` is a move's shortest length; its real length depends on where the camera is.
  type Shot = { at: number; to: CamState; base: number; zoom: Zoom | null; optional?: boolean };
  const shots: Shot[] = [];
  mapped.forEach((m, i) => {
    const target = transform(m.z);
    shots.push({ at: Math.max(m.from, beat.start), to: target, base: m.z.tight ? move * TIGHT_MOVE : move, zoom: m.z });
    const back = Math.max(move, travel(target, rest));
    const next = mapped[i + 1];
    if (next) {
      // Out again only when the frame can rest between the zooms (out, a rest, in again);
      // otherwise the camera goes straight to the next one.
      const nextIn = Math.max(next.z.tight ? move * TIGHT_MOVE : move, travel(rest, transform(next.z)));
      if (next.from - m.to >= (1 - LEAD) * back + ZOOM_REST + LEAD * nextIn) shots.push({ at: m.to, to: rest, base: move, zoom: null, optional: true });
    } else if (m.to < end) {
      // The zoom ends before the cut: the camera comes back after a moment held, when an
      // unhurried move still fits.
      shots.push({ at: m.to, to: rest, base: move, zoom: null });
    } else if (options.restAtEnd) {
      // Timed to be at rest on the cut; dropped below if the zoom leaves no room for it.
      shots.push({ at: end - (1 - LEAD) * back, to: rest, base: move, zoom: null, optional: true });
    }
  });
  const out: ZoomMove[] = [];
  let free = beat.start;
  let cam = rest;
  const want = (shot: Shot, from: CamState) => Math.max(shot.base, travel(from, shot.to));
  const anticipated = (shot: Shot, from: CamState) => shot.at - LEAD * want(shot, from);
  for (let k = 0; k < shots.length; k++) {
    const shot = shots[k] as Shot;
    const w = want(shot, cam);
    // A return that is not optional waits for the zoom to have held a moment.
    const start = Math.max(free + (shot.zoom || shot.optional ? 0 : HOLD), beat.start, shot.at - LEAD * w);
    if (start >= end) break;
    // A return to rest is optional: it never squeezes the zoom before it, which gets its
    // whole move and a moment held first.
    const after = shots[k + 1];
    if (shot.zoom && after?.optional && anticipated(after, shot.to) - start < w + HOLD) shots.splice(k + 1, 1);
    const next = shots[k + 1];
    const limit = next ? anticipated(next, shot.to) : end;
    // A zoom's own move keeps most of its length: the next move waits for it instead.
    const d = Math.min(end - start, shot.zoom ? Math.min(w, Math.max(limit - start, w * SQUEEZE)) : Math.min(w, limit - start));
    // A return to rest squeezed to a fraction of its length would whip (a tween covers its
    // whole distance in whatever time it gets): the zoom stays in to the cut instead.
    if (!shot.zoom && d < w * SQUEEZE) continue;
    if (w > 0 && d <= 0) continue;
    out.push({ at: round(start), to: shot.to, duration: round(d), zoom: shot.zoom });
    free = start + d;
    cam = shot.to;
  }
  return out;
}

/** Length of the touch mark (press and release ring), before the rhythm factor. */
export const TOUCH_SECONDS = 0.55;
/** The finger lands a moment before the screen answers. */
const TOUCH_LEAD = 0.1;

/**
 * Taps this beat shows, in film time, with their point: not inside a cut, inside the played
 * part of the segment, and far enough from the beat's end for the mark to play out (`rf`,
 * the rhythm factor, stretches it). A tap at the very end of the action may finish its ring
 * over the held end frame, which shows the same screen.
 */
export function touchesIn(capture: CaptureInput, seg: { mediaStart: number; playFor: number }, beat: { start: number; duration: number }, rf = 1): { at: number; x: number; y: number }[] {
  const out: { at: number; x: number; y: number }[] = [];
  for (const tap of capture.taps ?? []) {
    if (tap.x === undefined || tap.y === undefined) continue;
    if ((capture.cuts ?? []).some((c) => tap.t > c.from && tap.t < c.to)) continue;
    const tt = toTight(capture.cuts, tap.t);
    if (tt < seg.mediaStart || tt > seg.mediaStart + seg.playFor) continue;
    const at = round(beat.start + (tt - seg.mediaStart) - TOUCH_LEAD);
    if (at < beat.start || at + TOUCH_SECONDS * rf > beat.start + beat.duration) continue;
    out.push({ at, x: tap.x, y: tap.y });
  }
  return out;
}

/**
 * A device box whose inner screen (box minus `pad` on every side) has exactly `aspect`,
 * same height and centre as `box`. Without it, object-fit: cover crops the sides.
 */
export function fitBezel(box: Box, aspect: number, pad: number): Box {
  if (box.w === 0 || pad === 0) return box;
  const w = aspect * (box.h - 2 * pad) + 2 * pad;
  return { x: box.x + (box.w - w) / 2, y: box.y, w, h: box.h };
}

export interface ZoomMove {
  at: number;
  to: CamState;
  duration: number;
  /** The zoom this move goes into; null for a move back out. */
  zoom: Zoom | null;
}

/** Zooms that will not show as written: mostly outside what their beat shows. */
export function zoomWarnings(timeline: TimedBeat[], captures: Record<string, CaptureInput>): string[] {
  const out: string[] = [];
  for (const tb of timeline) {
    const capture = tb.beat.scenario ? captures[tb.beat.scenario] : undefined;
    if (!capture || !tb.beat.zooms?.length) continue;
    const seg = beatSegment(capture, tb.beat, tb.duration);
    const shown = zoomMoves(tb.beat.zooms, seg, tb, 0, () => ({ x: 0, y: 0, scale: 2 }), (t) => toTight(capture.cuts, t)).filter((m) => m.to.scale > 1).length;
    const skipped = tb.beat.zooms.length - shown;
    for (const z of tb.beat.zooms) {
      const span = seconds(z.until) - seconds(z.at);
      if (z.tight && span > TIGHT_MAX) out.push(`beat "${tb.beat.id}": a tight zoom of ${round(span)}s holds the detail too long: the viewer loses the phone; detail shots read best under ${TIGHT_MAX}s`);
    }
    if (skipped > 0) {
      out.push(`beat "${tb.beat.id}": ${skipped} zoom(s) skipped, less than ${MIN_ZOOM_SECONDS}s on screen (the beat shows ${tb.beat.scenario} ${toRaw(capture.cuts, seg.mediaStart)}-${toRaw(capture.cuts, round(seg.mediaStart + seg.playFor))}s${seg.holdFor > 0 ? `, then holds the end frame` : ""})`);
    }
  }
  return out;
}

/**
 * Where the progress row goes: vertical, at the top (above the copy band, which starts at 4%
 * of the height); landscape, centred in the larger free band under or over the phones. Never
 * over a phone: null when neither band has room (the row is left out).
 */
export function progressTop(concept: Concept, format: Format, timeline: TimedBeat[], captures: Record<string, CaptureInput>, d: number, s: number): number | null {
  const { width: W, height: H } = format;
  if (H > W) return 44 * s;
  let top = H;
  let bottom = 0;
  for (const tb of timeline) {
    const c = tb.beat.scenario ? captures[tb.beat.scenario] : undefined;
    if (!c) continue;
    const dev = layout(concept, format, c.width / c.height, tb.beat.kind).device;
    top = Math.min(top, dev.y);
    bottom = Math.max(bottom, dev.y + dev.h);
  }
  const below = H - bottom;
  const above = top;
  const need = d + 8 * s;
  if (below >= need && below >= above) return bottom + (below - d) / 2;
  if (above >= need) return (above - d) / 2;
  return below >= need ? bottom + (below - d) / 2 : null;
}

/** Writes the project to `outDir` (replacing it) and returns the total duration in seconds. */
export function compose(input: ComposeInput): number {
  const { concept, format, timeline, captures, outDir } = input;
  const { style, copy: words } = concept;
  const p = style.palette;
  const W = format.width;
  const H = format.height;
  const s = (H > W ? W : H) / 1080;
  const rf = RHYTHM[style.rhythm];
  const xfade = r(XFADE * rf);
  const total = round(timeline.reduce((t, b) => Math.max(t, b.start + b.duration), 0));

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(join(outDir, "assets", "fonts"), { recursive: true });
  copy(input.gsapFile, join(outDir, "assets", "gsap.min.js"));
  const fontFace = (f: FontRef, alias: string) => {
    const name = `${alias}${extname(f.file)}`;
    copy(f.file, join(outDir, "assets", "fonts", name));
    return `@font-face { font-family: "${alias}"; src: url("assets/fonts/${name}"); font-weight: ${f.weight}; font-style: ${f.italic ? "italic" : "normal"}; }`;
  };
  const usedScenarios = new Set(timeline.map((t) => t.beat.scenario).filter((x): x is string => !!x));
  for (const id of usedScenarios) {
    const c = captures[id];
    if (!c) throw new Error(`no capture for scenario "${id}"; run capture first`);
    linkOrCopy(c.file, join(outDir, "assets", `${id}${extname(c.file)}`));
    if (c.endFrame) {
      if (!existsSync(c.endFrame)) throw new Error(`end frame of "${id}" is missing: ${c.endFrame}`);
      copy(c.endFrame, join(outDir, "assets", `${id}-end.png`));
    }
  }
  if (input.icon) copy(input.icon, join(outDir, "assets", "icon.png"));
  if (input.music) copy(input.music, join(outDir, "assets", `music${extname(input.music)}`));
  const sfx = input.sfx ?? [];
  if (sfx.length > 0) writeFileSync(join(outDir, "assets", "sfx.wav"), mixWav(sfx, total));

  const text = (t: string) => escapeHtml(t);
  const elements: string[] = [];
  const script: string[] = [];
  let deviceShown = false;
  const micro = new Set(style.motion.micro ?? []);

  timeline.forEach((tb, i) => {
    const { beat, start, duration } = tb;
    const end = round(start + duration);
    const isLast = i === timeline.length - 1;
    const id = `b${i}`;
    const capture = beat.scenario ? captures[beat.scenario] : undefined;
    const aspect = capture ? capture.width / capture.height : 0.46;
    const lay = layout(concept, format, aspect, beat.kind);
    // The cross-fade with the next beat: this beat stays on screen that much past its end
    // (not into a card of text, which it leaves before the cut).
    const next = timeline[i + 1];
    const prev = timeline[i - 1];
    const xfOut = next ? r(Math.min(xfade, duration / 4, next.duration / 4)) : 0;
    const tailFor = next?.beat.scenario ? xfOut : 0;
    const xfIn = prev ? r(Math.min(xfade, duration / 4, prev.duration / 4)) : 0;
    /**
     * Visible for the beat. A picture (`fadeIn`) cross-fades: it comes in over the beat before,
     * and the next beat comes in over it while it leaves a little behind. Text never dissolves
     * into other text: it is gone by the cut, and the next beat's text builds in on its own.
     */
    const show = (sel: string, fadeIn = false, text = false) => {
      if (fadeIn && xfIn > 0) script.push(`tl.fromTo("${sel}", { autoAlpha: 0 }, { autoAlpha: 1, duration: ${xfIn}, ease: "power1.out", immediateRender: false }, ${start});`);
      else script.push(`tl.set("${sel}", { autoAlpha: 1 }, ${start});`);
      if (!next) return;
      if (text) script.push(`tl.to("${sel}", { autoAlpha: 0, duration: ${r(xfOut * 0.6)}, ease: "power1.in" }, ${r(end - xfOut * 0.6)});`);
      // Into a card of text (hook, CTA) the picture is gone by the cut: the copy builds on a clear ground.
      else if (!next.beat.scenario) script.push(`tl.to("${sel}", { autoAlpha: 0, duration: ${xfOut}, ease: "power1.inOut" }, ${r(end - xfOut)});`);
      else script.push(`tl.to("${sel}", { autoAlpha: 0, duration: ${xfOut}, ease: "power1.in" }, ${end});`);
    };
    const textBlock = (inner: string) =>
      `<div class="text${lay.textAlign === "center" ? " center" : ""}" id="${id}-t" style="left:${px(lay.text.x)};top:${px(lay.text.y)};width:${px(lay.text.w)};height:${px(lay.text.h)};text-align:${lay.textAlign};align-items:${lay.textAlign === "center" ? "center" : "flex-start"}">${micro.has("underline") ? inner.replaceAll('<span class="em">', '<span class="em"><span class="uline"></span>') : inner}</div>`;
    // Text animations fit the beat: everything is in place by about 45% of it, so a 2 s hook reads.
    /** Returns when the text has landed, so microinteractions can follow it. */
    const animateText = (sel: string, at: number, beatSeconds: number, inner: string): { landed: number; k: number; ruleDrawn: number } => {
      const nWords = (inner.match(/class="w"/g) ?? []).length;
      if (style.motion.text === "kinetic-text") {
        const k = Math.min(rf, (beatSeconds * 0.45) / 1.6);
        script.push(`tl.fromTo("${sel} .rule", { scaleX: 0 }, { scaleX: 1, duration: ${r(0.6 * k)}, ease: "power3.out" }, ${r(at + 0.05 * k)});`);
        script.push(`tl.fromTo("${sel} .icon, ${sel} .kicker, ${sel} .sub, ${sel} .cta-btn", { opacity: 0, y: ${r(16 * s)} }, { opacity: 1, y: 0, duration: ${r(0.5 * k)}, ease: "power3.out", stagger: ${r(0.12 * k)} }, ${r(at + 0.15 * k)});`);
        script.push(`tl.fromTo("${sel} .w", { opacity: 0, y: ${r(36 * s)} }, { opacity: 1, y: 0, duration: ${r(0.5 * k)}, ease: "power3.out", stagger: ${r(0.08 * k)} }, ${r(at + 0.2 * k)});`);
        return { landed: r(at + (0.2 + 0.08 * Math.max(0, nWords - 1) + 0.5) * k), k, ruleDrawn: r(at + 0.65 * k) };
      }
      const d = Math.min(0.3, beatSeconds / 6);
      script.push(`tl.fromTo("${sel}", { opacity: 0 }, { opacity: 1, duration: ${r(d)}, ease: "power1.out" }, ${r(at)});`);
      const k = Math.min(rf, (beatSeconds * 0.45) / 1.6);
      return { landed: r(at + d), k, ruleDrawn: r(at + d) };
    };
    /**
     * Microinteractions on the copy, once it has landed (inspired by interface details: a tab
     * indicator, a plucked underline, hold-to-confirm). Each is one short, seek-safe move.
     */
    const microText = (sel: string, inner: string, t: { landed: number; k: number; ruleDrawn: number }, beatEnd: number) => {
      if (micro.has("underline") && inner.includes('class="em"')) {
        // The emphasized word gets its underline drawn left to right, like a tab indicator.
        script.push(`tl.fromTo("${sel} .uline", { scaleX: 0 }, { scaleX: 1, duration: ${r(0.45 * t.k)}, ease: "power3.inOut", stagger: ${r(0.06 * t.k)} }, ${r(Math.min(t.landed, beatEnd - 0.6))});`);
      }
      if (micro.has("pluck") && inner.includes('class="rule"')) {
        // The rule, once drawn, vibrates like a plucked string and settles.
        const a = 3 * s;
        script.push(`tl.to("${sel} .rule", { keyframes: [{ y: ${r(-a)} }, { y: ${r(a * 0.7)} }, { y: ${r(-a * 0.4)} }, { y: ${r(a * 0.2)} }, { y: 0 }], duration: ${r(0.5 * t.k)}, ease: "none" }, ${r(Math.min(t.ruleDrawn, beatEnd - 0.6))});`);
      }
      if (micro.has("cta-button") && inner.includes('class="cta-btn"')) {
        // Hold to confirm: the button fills, gives a small press, and its arrow slides in.
        const from = Math.min(t.landed, beatEnd - 1.2);
        const fill = r(0.7 * t.k);
        script.push(`tl.fromTo("${sel} .cta-fill", { scaleX: 0 }, { scaleX: 1, duration: ${fill}, ease: "power1.inOut" }, ${r(from)});`);
        script.push(`tl.to("${sel} .cta-btn", { keyframes: [{ scale: 0.95 }, { scale: 1 }], duration: ${r(0.22 * t.k)}, ease: "power1.inOut" }, ${r(from + fill)});`);
        script.push(`tl.fromTo("${sel} .cta-arrow", { opacity: 0, x: ${r(-10 * s)} }, { opacity: 1, x: 0, duration: ${r(0.28 * t.k)}, ease: "back.out(2)" }, ${r(from + fill)});`);
      }
    };

    if (beat.kind === "hook" || beat.kind === "cta") {
      let inner: string;
      if (beat.kind === "cta") {
        // Closing card: icon, product name in ink, the call to action as the one accent.
        const name = words.kicker ?? input.brand;
        const ctaLine = micro.has("cta-button")
          ? `<div class="cta-btn"><span class="cta-fill"></span><span class="cta-label">${text(words.cta)}</span><span class="cta-arrow">→</span></div>`
          : `<div class="sub cta-line">${text(words.cta)}</div>`;
        inner = `${input.icon ? '<img class="icon" src="assets/icon.png" alt="" />' : '<div class="rule"></div>'}<div class="headline cta-name">${wordSpans(name)}</div>${ctaLine}${words.ctaDetail ? `<div class="sub">${text(words.ctaDetail)}</div>` : ""}`;
      } else {
        inner = `<div class="rule"></div>${words.kicker ? `<div class="kicker">${text(words.kicker)}</div>` : ""}<div class="headline">${wordSpans(words.headline)}</div>${words.supporting ? `<div class="sub">${text(words.supporting)}</div>` : ""}`;
      }
      elements.push(textBlock(inner));
      show(`#${id}-t`, false, true);
      microText(`#${id}-t`, inner, animateText(`#${id}-t`, start, duration, inner), end);
      return;
    }

    // demo / proof: device with the real capture, plus the beat's line of copy.
    if (!capture || !beat.scenario) throw new Error(`beat "${beat.id}" has no capture`);
    const seg = beatSegment(capture, beat, duration);
    const treatment = style.deviceTreatment;
    const frame = treatment === "framed";
    const realistic = treatment === "realistic";
    // realistic: a phone body (black bezel, metal rim, side buttons, a deep soft shadow).
    const pad = frame ? Math.max(6, 12 * s) : realistic ? Math.max(6, lay.device.w * 0.042) : 0;
    // The screen inside the bezel keeps the recording's exact proportions: the bezel adds the
    // same thickness on every side, so the box's width shifts by pad·(1−aspect) per side
    // (up to ~13 px with the realistic body), inside the frame margin that clampBox keeps.
    const d = fitBezel(lay.device, aspect, pad);
    // A real display's corners: about 13.5% of the screen's width; the body follows them.
    const radius = frame ? d.w * 0.14 : realistic ? (d.w - 2 * pad) * 0.135 + pad : d.w * 0.06;
    const src = `assets/${beat.scenario}${extname(capture.file)}`;
    const timing = (from: number, dur: number) => `data-start="${round(from)}" data-duration="${round(dur)}"`;
    const screen = { w: d.w - 2 * pad, h: d.h - 2 * pad };
    // The whole recording fills the screen exactly (same aspect): nothing cropped, nothing stretched.
    const mediaBox: Box = { x: 0, y: 0, ...screen };
    // One clip per stretch between cuts: dead time is jumped over, the rest plays as recorded.
    // The last piece plays on through the cross-fade into the next beat, as far as there is
    // footage (past the window there may be no frames: the screen would go blank); the end
    // frame covers the rest.
    const pieces = rawPieces(capture.cuts, seg.mediaStart, seg.playFor);
    const tail = seg.holdFor > 0 ? -1 : pieces.length - 1;
    const lastPiece = pieces[pieces.length - 1];
    const room = lastPiece ? Math.max(0, capture.trimOut - (lastPiece.raw + lastPiece.length)) : 0;
    const videoTail = tail >= 0 ? Math.min(tailFor, room) : 0;
    const imageTail = seg.holdFor > 0 ? seg.holdFor + tailFor : capture.endFrame ? round(tailFor - videoTail) : 0;
    let media = pieces
      .map((p, k) => `<video id="${id}-v${k ? k + 1 : ""}" class="clip" src="${src}" ${timing(start + (p.tight - seg.mediaStart), p.length + (k === tail ? videoTail : 0))} data-media-start="${p.raw}" muted playsinline></video>`)
      .join("");
    if (imageTail > 0) media += `<img id="${id}-hold" class="clip" src="assets/${beat.scenario}-end.png" ${timing(start + seg.playFor + (seg.holdFor > 0 ? 0 : videoTail), imageTail)} alt="" />`;
    // Touch marks: where the finger lands, a soft dot that presses in and releases as a ring.
    if (style.motion.touch === "ripple") {
      const dot = screen.w * 0.12;
      touchesIn(capture, seg, tb, rf).forEach((t, k) => {
        const tid = `${id}-touch${k + 1}`;
        media += `<div class="touch" id="${tid}" style="left:${px(t.x * screen.w - dot / 2)};top:${px(t.y * screen.h - dot / 2)};width:${px(dot)};height:${px(dot)}"></div>`;
        const k1 = r(0.12 * rf);
        script.push(`tl.fromTo("#${tid}", { autoAlpha: 0, scale: 0.55 }, { autoAlpha: 1, scale: 1, duration: ${k1}, ease: "power2.out", immediateRender: false }, ${t.at});`);
        script.push(`tl.to("#${tid}", { scale: 0.86, duration: ${r(0.08 * rf)}, ease: "power1.inOut" }, ${r(t.at + k1)});`);
        // The release: the fill clears first, so what grows and fades is the rim, a ring.
        script.push(`tl.to("#${tid}", { backgroundColor: "rgba(40, 40, 40, 0)", duration: ${r(0.12 * rf)}, ease: "power1.out" }, ${r(t.at + k1 + 0.08 * rf)});`);
        script.push(`tl.to("#${tid}", { autoAlpha: 0, scale: 1.9, duration: ${r(0.35 * rf)}, ease: "power2.out" }, ${r(t.at + k1 + 0.08 * rf)});`);
      });
    }
    const stage: string[] = [];
    stage.push(
      `<div class="device ${frame ? "framed" : realistic ? "realistic" : ""}" id="${id}-d" style="left:${px(d.x)};top:${px(d.y)};width:${px(d.w)};height:${px(d.h)};padding:${px(pad)};border-radius:${px(radius)}${realistic ? `;--vol:${px(d.h * 0.06)};--vol-gap:${px(d.h * 0.06 + d.h * 0.018)}` : ""}"><div class="screen" style="border-radius:${px(Math.max(2, radius - pad))}">${media}</div></div>`,
    );
    // The device reveal fades it in on its own; otherwise it cross-fades in.
    const revealed = style.motion.device === "device-reveal" && !deviceShown;
    show(`#${id}-d`, !revealed);
    if (revealed) {
      // spring: the device settles with a small overshoot instead of gliding to a stop.
      script.push(`tl.fromTo("#${id}-d", { y: ${r(H * 0.12)}, opacity: 0 }, { y: 0, opacity: 1, duration: ${r(Math.min((micro.has("spring") ? 1 : 0.9) * rf, duration / 3))}, ease: "${micro.has("spring") ? "back.out(1.6)" : "power3.out"}" }, ${start});`);
    }
    // Zooms are this beat's camera: push-in would shift their target while they run.
    if (style.motion.camera === "push-in" && !beat.zooms?.length) {
      script.push(`tl.fromTo("#${id}-d", { scale: 0.94 }, { scale: 1, duration: ${r(duration)}, ease: "none" }, ${start});`);
    }
    deviceShown = true;
    // Zooms: a camera move on the beat's stage, toward a point of the recording.
    let cam: CamState = { x: 0, y: 0, scale: 1 };
    const textFades: string[] = [];
    const ease = CAMERA_EASE;
    const pace = CAMERA_SPEEDS[style.motion.cameraSpeed ?? "normal"];
    // How long a move needs for its distance, at CAMERA_SPEED (in frame short sides).
    const unit = Math.min(W, H);
    const travel = (a: CamState, b: CamState) => {
      const pan = Math.hypot((W / 2 - a.x) / a.scale - (W / 2 - b.x) / b.scale, (H / 2 - a.y) / a.scale - (H / 2 - b.y) / b.scale) * Math.max(a.scale, b.scale);
      // Not scaled by the rhythm: a brisk film cuts faster, its camera does not whip.
      return Math.max(pan / unit, Math.abs(Math.log(b.scale / a.scale))) / (CAMERA_SPEED * pace.speed);
    };
    const restAtEnd = !!timeline[i + 1]?.beat.scenario;
    const pointOf = (z: Zoom) => ({
      x: d.x + pad + mediaBox.x + z.x * mediaBox.w,
      y: d.y + pad + mediaBox.y + z.y * mediaBox.h,
    });
    const moves = zoomMoves(beat.zooms ?? [], seg, tb, ZOOM_MOVE * rf * pace.move, (z) => zoomTransform({ w: W, h: H }, screen.w, pointOf(z), z.scale), (t) => toTight(capture.cuts, t), { travel, restAtEnd });
    moves.forEach((m, i) => {
      if (m.to.scale === cam.scale && m.to.x === cam.x && m.to.y === cam.y) return;
      script.push(`tl.fromTo("#${id}-s", { x: ${cam.x}, y: ${cam.y}, scale: ${cam.scale} }, { x: ${m.to.x}, y: ${m.to.y}, scale: ${m.to.scale}, duration: ${m.duration}, ease: "${ease}", immediateRender: false }, ${m.at});`);
      // While zoomed in the copy would be cut at the frame edge: it steps aside.
      const zoomedIn = m.to.scale > 1;
      if (zoomedIn !== cam.scale > 1) textFades.push(`tl.fromTo("#${id}-tz", { opacity: ${zoomedIn ? 1 : 0} }, { opacity: ${zoomedIn ? 0 : 1}, immediateRender: false, duration: ${r(m.duration * 0.6)}, ease: "power1.inOut" }, ${zoomedIn ? m.at : r(m.at + m.duration * 0.4)});`);
      cam = m.to;
      // A held zoom keeps drifting in, slowly: the shot never sits still (a still frame reads
      // as frozen, and QA fails stills over 3 s).
      const holdFrom = r(m.at + m.duration);
      const holdTo = r(moves[i + 1]?.at ?? end);
      if (m.zoom && zoomedIn && holdTo - holdFrom >= 0.3) {
        const drift = zoomTransform({ w: W, h: H }, screen.w, pointOf(m.zoom), m.zoom.scale, ZOOM_DRIFT);
        script.push(`tl.fromTo("#${id}-s", { x: ${cam.x}, y: ${cam.y}, scale: ${cam.scale} }, { x: ${drift.x}, y: ${drift.y}, scale: ${drift.scale}, duration: ${r(holdTo - holdFrom)}, ease: "none", immediateRender: false }, ${holdFrom});`);
        cam = drift;
      }
    });

    // Without a hook beat, the first demo beat carries the headline (its callout goes below).
    const carriesHeadline = !timeline.some((t) => t.beat.kind === "hook") && timeline.findIndex((t) => t.beat.kind === "demo") === i;
    const callout = words.callouts?.[beat.id];
    const inner = carriesHeadline
      ? `<div class="rule"></div>${words.kicker ? `<div class="kicker">${text(words.kicker)}</div>` : ""}<div class="callout">${wordSpans(words.headline)}</div>${callout ? `<div class="sub">${text(callout)}</div>` : ""}`
      : callout
        ? `<div class="rule"></div><div class="callout">${wordSpans(callout)}</div>`
        : "";
    if (inner) {
      // Its own wrapper, so zooms can fade the copy without touching its entrance animation.
      stage.push(`<div class="tz" id="${id}-tz">${textBlock(inner)}</div>`);
      script.push(...textFades);
      show(`#${id}-t`, false, true);
      microText(`#${id}-t`, inner, animateText(`#${id}-t`, start, duration, inner), end);
    }
    // Untimed wrapper: the camera moves it; its children keep their own visibility.
    elements.push(`<div class="stage" id="${id}-s">${stage.join("")}</div>`);
  });

  // progress: a dot per beat, and a worm that stretches to the next dot and pulls in behind,
  // landing on each cut (the "worm dots" pagination pattern). Not in the social cut: feeds
  // draw their own progress bar, and their top and bottom belong to the platform's UI.
  const progressY = micro.has("progress") && timeline.length > 1 && format.name !== "social" ? progressTop(concept, format, timeline, captures, 10 * s, s) : null;
  if (progressY !== null) {
    const d = 10 * s;
    const gap = 14 * s;
    const n = timeline.length;
    const rowW = n * d + (n - 1) * gap;
    const x0 = (W - rowW) / 2;
    const dots = timeline.map((_, k) => `<span class="dot" style="left:${px(k * (d + gap))}"></span>`).join("");
    elements.push(`<div class="progress" id="progress" style="left:${px(x0)};top:${px(progressY)};width:${px(rowW)};height:${px(d)}">${dots}<span class="worm" id="worm" style="left:0;width:${px(d)}"></span></div>`);
    script.push(`tl.fromTo("#progress", { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.3, ease: "power1.out", immediateRender: false }, 0.1);`);
    // Transforms only (sub-pixel smooth): the worm scales from its left edge to reach the next
    // dot, then slides while it shrinks back, its right edge staying on the new dot.
    const step = r(0.16 * rf);
    const reach = r((2 * d + gap) / d);
    timeline.slice(1).forEach((tb, k) => {
      const from = r(k * (d + gap));
      const at = Math.max(0.4, tb.start - step);
      script.push(`tl.fromTo("#worm", { x: ${from}, scaleX: 1 }, { scaleX: ${reach}, duration: ${step}, ease: "power2.in", immediateRender: false }, ${r(at)});`);
      script.push(`tl.fromTo("#worm", { x: ${from}, scaleX: ${reach} }, { x: ${r(from + d + gap)}, scaleX: 1, duration: ${step}, ease: "power2.out", immediateRender: false }, ${r(at + step)});`);
    });
  }

  const music = input.music
    ? `<audio id="music" class="clip" src="assets/music${extname(input.music)}" data-start="0" data-duration="${total}" data-fade-out="1.5"></audio>`
    : "";
  const sfxTrack = sfx.length > 0 ? `<audio id="sfx" class="clip" src="assets/sfx.wav" data-start="0" data-duration="${total}"></audio>` : "";
  const html = `<!doctype html>
<html lang="es">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=${W}, height=${H}" />
    <!-- Generated by App Launch Studio from concept "${escapeHtml(concept.id)}" (${format.name} ${W}x${H}). Edit concepts.yaml and re-run, or edit by hand. -->
    <script src="assets/gsap.min.js"></script>
    <style>
      ${fontFace(style.typography.display, "Display")}
      ${fontFace(style.typography.text, "Text")}
      :root { --ground: ${p.ground}; --surface: ${p.surface ?? p.ground}; --ink: ${p.ink}; --muted: ${p.muted ?? p.ink}; --accent: ${p.accent}; --accent-text: ${p.accentText ?? p.accent}; }
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body { width: ${W}px; height: ${H}px; overflow: hidden; background: var(--ground); }
      #root { position: relative; width: 100%; height: 100%; background: var(--ground); font-family: "Text", sans-serif; color: var(--ink); }
      .text { position: absolute; z-index: 2; display: flex; flex-direction: column; justify-content: center; gap: ${px(20 * s)}; visibility: hidden; }
      .rule { width: ${px(120 * s)}; height: ${px(Math.max(2, 2 * s))}; background: var(--ink); transform-origin: left center; }
      .text.center .rule { transform-origin: center; }
      .icon { width: ${px(120 * s)}; height: ${px(120 * s)}; border-radius: ${px(27 * s)}; }
      /* One accent per scene: the emphasized word in a headline, or the call to action. */
      .kicker { font-weight: ${style.typography.text.weight}; font-size: ${px(28 * s)}; color: var(--muted); letter-spacing: 0.01em; }
      .headline { font-family: "Display", serif; font-weight: ${style.typography.display.weight}; font-style: ${style.typography.display.italic ? "italic" : "normal"}; font-size: ${px((H > W ? 104 : 100) * s)}; line-height: 1.04; letter-spacing: -0.02em; }
      .headline.cta-name { font-size: ${px((H > W ? 92 : 84) * s)}; }
      .em { color: var(--accent-text); }
      .w { display: inline-block; }
      .sub { font-size: ${px(34 * s)}; line-height: 1.35; color: var(--muted); }
      .sub.cta-line { color: var(--accent-text); font-weight: 600; }
      /* Microinteractions. */
      .em { position: relative; }
      .uline { position: absolute; left: 0; right: 0; bottom: 0.06em; height: 0.07em; background: var(--accent); border-radius: 0.04em; transform-origin: left center; transform: scaleX(0); }
      .cta-btn { position: relative; display: inline-flex; align-items: center; gap: ${px(14 * s)}; padding: ${px(16 * s)} ${px(30 * s)}; border: ${px(Math.max(2, 2.5 * s))} solid var(--accent-text); border-radius: ${px(40 * s)}; overflow: hidden; color: var(--accent-text); font-size: ${px(34 * s)}; font-weight: 600; line-height: 1.2; }
      .cta-fill { position: absolute; inset: 0; background: color-mix(in srgb, var(--accent) 16%, transparent); transform-origin: left center; transform: scaleX(0); }
      .cta-label, .cta-arrow { position: relative; }
      .cta-arrow { opacity: 0; display: inline-block; }
      .progress { position: absolute; z-index: 4; visibility: hidden; }
      .progress .dot, .progress .worm { position: absolute; top: 0; height: 100%; border-radius: 999px; }
      .progress .dot { width: ${px(10 * s)}; background: color-mix(in srgb, var(--muted) 35%, transparent); }
      .progress .worm { background: var(--accent); transform-origin: left center; }
      .callout { font-family: "Display", serif; font-weight: ${style.typography.display.weight}; font-style: ${style.typography.display.italic ? "italic" : "normal"}; font-size: ${px((H > W ? 64 : 58) * s)}; line-height: 1.1; letter-spacing: -0.01em; }
      .device { position: absolute; z-index: 1; visibility: hidden; }
      /* Frameless: a hairline in the ink and a soft shadow keep the phone's edge visible when
         its screen is close to the ground (a dark app on a dark ground, a light one on light). */
      .device:not(.framed):not(.realistic) .screen { box-shadow: 0 0 0 ${px(Math.max(1, 1.5 * s))} color-mix(in srgb, var(--ink) 22%, transparent), 0 ${px(30 * s)} ${px(70 * s)} ${px(-30 * s)} rgba(0, 0, 0, 0.45); }
      .device.framed { background: var(--ink); box-shadow: 0 ${px(40 * s)} ${px(80 * s)} ${px(-30 * s)} rgba(0, 0, 0, 0.35); }
      /* realistic: a black glass bezel inside a thin metal rim (two inset rings: the edge and
         its highlight), side buttons, and the long soft shadow of a phone lying on a table. */
      .device.realistic { background: #0a0a0b; box-shadow: inset 0 0 0 ${px(Math.max(1.5, 3 * s))} #3c3e43, inset 0 0 0 ${px(Math.max(2, 4 * s))} rgba(255, 255, 255, 0.10), 0 ${px(50 * s)} ${px(110 * s)} ${px(-24 * s)} rgba(0, 0, 0, 0.5), 0 ${px(14 * s)} ${px(32 * s)} rgba(0, 0, 0, 0.28); }
      .device.realistic::before, .device.realistic::after { content: ""; position: absolute; width: ${px(Math.max(2, 4 * s))}; background: linear-gradient(90deg, #2a2b2f, #4a4c52); border-radius: ${px(3 * s)}; }
      .device.realistic::before { right: ${px(-Math.max(2, 3.5 * s))}; top: 24%; height: 11%; }
      .device.realistic::after { left: ${px(-Math.max(2, 3.5 * s))}; top: 19%; height: var(--vol); box-shadow: 0 var(--vol-gap) 0 #34363b; }
      .device.realistic .screen { box-shadow: 0 0 0 ${px(1)} rgba(0, 0, 0, 0.6); }
      .screen { position: relative; width: 100%; height: 100%; overflow: hidden; background: var(--surface); }
      .stage { position: absolute; inset: 0; transform-origin: 0 0; }
      .screen video, .screen img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
      /* A touch, like the simulator's own: a neutral grey fill inside a light rim, with a dark
         halo, so it reads on white and on black screens alike. */
      .touch { position: absolute; z-index: 3; border-radius: 50%; visibility: hidden; background-color: rgba(40, 40, 40, 0.3); border: ${px(Math.max(1.5, 2 * s))} solid rgba(255, 255, 255, 0.9); box-shadow: 0 0 0 ${px(Math.max(1, 1 * s))} rgba(0, 0, 0, 0.25), 0 ${px(4 * s)} ${px(14 * s)} rgba(0, 0, 0, 0.25); }
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="main" data-start="0" data-duration="${total}" data-width="${W}" data-height="${H}">
      ${elements.join("\n      ")}
      ${music}
      ${sfxTrack}
    </div>
    <script>
      window.__timelines = window.__timelines || {};
      const tl = gsap.timeline({ paused: true });
      ${script.join("\n      ")}
      tl.set({}, {}, ${total});
      window.__timelines["main"] = tl;
      tl.seek(0);
    </script>
  </body>
</html>
`;
  writeFileSync(join(outDir, "index.html"), html);
  writeFileSync(join(outDir, "meta.json"), `${JSON.stringify({ generator: "app-launch-studio", concept: concept.id, format: format.name, width: W, height: H, duration: total, source: basename(outDir) }, null, 2)}\n`);
  return total;
}

function px(n: number): string {
  return `${Math.round(n * 10) / 10}px`;
}

function r(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}
