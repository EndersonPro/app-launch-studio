/**
 * Sound effects: key clicks, taps and whooshes, synthesized here (no sample files, no
 * licences, no network, deterministic) and mixed into one WAV per project.
 *
 * Cues live in the concept's audio block (outside the style hash, like music):
 * - { kind: typing, scenario, at, until, band? }: one click per keystroke the recording
 *   shows between `at` and `until` (seconds of the capture). Keystrokes are the frames
 *   where the text field changes; `band` is the field's vertical span [top, bottom] as
 *   fractions of the screen (default: the whole screen).
 * - { kind: tap, scenario, at }: a soft tap at that moment of the capture.
 * - { kind: whoosh, beat }: a short air sweep into that beat's cut (not the first beat:
 *   there is no cut before it). Also allowed with scenario + at.
 * Capture times are mapped onto the film through the segment each beat shows (beatSegment), so
 * the same cues work for samples and for the full film.
 */
import { beatSegment, type CaptureInput, type TimedBeat } from "./compose.ts";
import { parseShowinfoTimes } from "./media.ts";
import { type MomentRef, seconds } from "./marks.ts";
import { toTight } from "./timemap.ts";
import { run } from "./run.ts";

export const SFX_KINDS = ["typing", "tap", "whoosh"] as const;
export type SfxKind = (typeof SFX_KINDS)[number];

export interface SfxCue {
  kind: SfxKind;
  scenario?: string;
  beat?: string;
  /** Capture seconds, or a mark until resolved (resolveMoments). */
  at?: MomentRef;
  until?: MomentRef;
  band?: number[];
  /** 0..1, default 0.6. */
  volume?: number;
}

/** A sound on the film timeline. */
export interface SfxEvent {
  kind: SfxKind;
  time: number;
  variant: number;
  gain: number;
}

export const SAMPLE_RATE = 48_000;
/** Bump when synthesis, mixing or keystroke detection changes, so cached renders re-render. */
export const SFX_VERSION = 2;
/** Real keyboards rarely go faster than this; automation types ~30 keys/s, so clicks are thinned. */
export const MIN_KEY_GAP = 0.07;
const DEFAULT_VOLUME = 0.6;
/** A whoosh starts this long before the cut it leads into: it swells through the cross-fade. */
const WHOOSH_LEAD = 0.1;

/** mulberry32: small, fast, deterministic. */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One sound, mono, at SAMPLE_RATE. Same kind and variant, same samples. */
export function synth(kind: SfxKind, variant: number): Float32Array {
  const rnd = prng(1 + SFX_KINDS.indexOf(kind) * 1000 + variant);
  const noise = () => rnd() * 2 - 1;
  const seconds = kind === "typing" ? 0.05 : kind === "tap" ? 0.12 : 0.7;
  const n = Math.round(seconds * SAMPLE_RATE);
  const out = new Float32Array(n);
  let lp = 0;
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SAMPLE_RATE;
    let v: number;
    if (kind === "typing") {
      // A plastic click: a bright transient, a short ring and a soft low "thock".
      const ring = 2300 + (variant % 4) * 310;
      const click = noise() * Math.exp(-t * 900) * 0.55 + Math.sin(2 * Math.PI * ring * t) * Math.exp(-t * 650) * 0.3;
      const thock = Math.sin(2 * Math.PI * (170 + (variant % 3) * 25) * t) * Math.exp(-t * 140) * 0.3;
      // First-order high-pass on the noise part keeps it crisp, not hissy.
      const hp = click - prev * 0.6;
      prev = click;
      v = hp + thock;
    } else if (kind === "tap") {
      v = Math.sin(2 * Math.PI * 150 * t) * Math.exp(-t * 45) * 0.6 + noise() * Math.exp(-t * 500) * 0.15;
    } else {
      // Soft air: darker low-passed noise whose cutoff rises and falls under a slow swell, to
      // sit under a cross-fade rather than announce a swipe.
      const env = Math.sin((Math.PI * t) / seconds) ** 2;
      const cutoff = 0.008 + 0.05 * env;
      lp += cutoff * (noise() - lp);
      v = lp * env * 2.2;
    }
    out[i] = v;
  }
  return out;
}

/** Mixes events into a mono 16-bit WAV of `seconds`. Peaks are soft-limited. */
export function mixWav(events: SfxEvent[], seconds: number): Uint8Array {
  const n = Math.max(1, Math.ceil(seconds * SAMPLE_RATE));
  const mix = new Float32Array(n);
  const cache = new Map<string, Float32Array>();
  for (const e of events) {
    const key = `${e.kind}:${e.variant}`;
    let s = cache.get(key);
    if (!s) {
      s = synth(e.kind, e.variant);
      cache.set(key, s);
    }
    const at = Math.round(e.time * SAMPLE_RATE);
    for (let i = 0; i < s.length && at + i < n; i++) if (at + i >= 0) mix[at + i] = (mix[at + i] as number) + (s[i] as number) * e.gain;
  }
  const buf = new ArrayBuffer(44 + n * 2);
  const view = new DataView(buf);
  const ascii = (o: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(o + i, str.charCodeAt(i));
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + n * 2, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) view.setInt16(44 + i * 2, Math.round(Math.tanh(mix[i] as number) * 32767), true);
  return new Uint8Array(buf);
}

/** Keeps clicks at least `gap` apart, so automation-speed typing sounds like a person. */
export function thin(times: number[], gap = MIN_KEY_GAP): number[] {
  const out: number[] = [];
  for (const t of [...times].sort((a, b) => a - b)) if (out.length === 0 || t - (out.at(-1) as number) >= gap) out.push(t);
  return out;
}

/** Frames where the band [top, bottom] of the recording changes, between `from` and `to`. */
export async function detectKeystrokes(file: string, from: number, to: number, band: number[] = [0, 1]): Promise<number[]> {
  const [top = 0, bottom = 1] = band;
  const h = Math.max(0.01, bottom - top);
  const r = await run(
    ["ffmpeg", "-hide_banner", "-nostats", "-i", file, "-an", "-vf", `crop=iw:ih*${h}:0:ih*${top},scale=240:-2,select='gt(scene\\,0.002)',showinfo`, "-f", "null", "-"],
    { timeoutMs: 300_000 },
  );
  if (r.code !== 0) throw new Error(`ffmpeg keystroke detection failed: ${r.stderr.slice(-400)}`);
  return parseShowinfoTimes(r.stderr).filter((t) => t >= from && t <= to);
}

export type KeystrokeDetector = (file: string, from: number, to: number, band?: number[]) => Promise<number[]>;

/**
 * Places the cues on the film. Capture-time cues appear once per beat that shows that
 * moment of the capture (and not during a held end frame).
 */
export async function planSfx(
  cues: SfxCue[],
  timeline: TimedBeat[],
  captures: Record<string, CaptureInput>,
  detect: KeystrokeDetector = detectKeystrokes,
): Promise<{ events: SfxEvent[]; warnings: string[] }> {
  const events: SfxEvent[] = [];
  const warnings: string[] = [];
  const total = timeline.reduce((t, b) => Math.max(t, b.start + b.duration), 0);
  let n = 0;
  const jitter = prng(7);
  const push = (kind: SfxKind, time: number, volume: number) => {
    if (time < 0 || time >= total) return;
    events.push({ kind, time: Math.round(time * 1000) / 1000, variant: n++ % 4, gain: volume * (kind === "typing" ? 0.75 + 0.25 * jitter() : 1) });
  };
  for (const cue of cues) {
    const volume = cue.volume ?? DEFAULT_VOLUME;
    if (cue.beat) {
      const tb = timeline.find((t) => t.beat.id === cue.beat);
      // The first beat has no cut to lead into.
      if (tb && tb.start > 0) push(cue.kind, Math.max(0, tb.start - WHOOSH_LEAD), volume);
      else if (tb) warnings.push(`${cue.kind} on beat "${cue.beat}": it opens the film, there is no cut to lead into; skipped`);
      continue;
    }
    if (!cue.scenario || cue.at === undefined) continue;
    const capture = captures[cue.scenario];
    if (!capture) continue;
    const at = seconds(cue.at);
    let keys: number[] | undefined;
    for (const tb of timeline) {
      if (tb.beat.scenario !== cue.scenario) continue;
      const seg = beatSegment(capture, tb.beat, tb.duration);
      // Capture seconds go through the same dead-time map as the picture.
      const toFilm = (t: number) => tb.start + (toTight(capture.cuts, t) - seg.mediaStart);
      // A moment inside a cut is never on screen; otherwise it is if its tight time is in the segment.
      const visible = (t: number) => {
        if ((capture.cuts ?? []).some((c) => t > c.from && t < c.to)) return false;
        const tt = toTight(capture.cuts, t);
        return tt >= seg.mediaStart && tt <= seg.mediaStart + seg.playFor;
      };
      if (cue.kind === "typing") {
        const until = cue.until === undefined ? at : seconds(cue.until);
        if (!keys) {
          keys = await detect(capture.file, at, until, cue.band);
          if (keys.length === 0) warnings.push(`typing ${cue.scenario} ${at}-${until}s: no change detected in band [${(cue.band ?? [0, 1]).join(", ")}]; using an even patter. Check the band covers the text field.`);
        }
        // Nothing detected (a still field, or a wrong band): an even patter over the span.
        const times = keys.length > 0 ? keys : Array.from({ length: Math.floor((until - at) / 0.09) + 1 }, (_, i) => at + i * 0.09);
        // Thinned on the film clock, after the cuts, so clicks never bunch up at a cut point.
        for (const f of thin(times.filter(visible).map(toFilm))) push("typing", f, volume);
      } else if (visible(at)) {
        push(cue.kind, toFilm(at) - (cue.kind === "whoosh" ? WHOOSH_LEAD : 0), volume);
      }
    }
  }
  return { events: events.sort((a, b) => a.time - b.time), warnings };
}

/** What the sound track is made of, for cache keys: the planned events and the synth version. */
export function sfxHash(events: SfxEvent[]): string {
  return new Bun.CryptoHasher("sha256").update(JSON.stringify({ v: SFX_VERSION, rate: SAMPLE_RATE, events })).digest("hex");
}
