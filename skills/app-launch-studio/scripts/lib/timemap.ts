/**
 * Dead time, cut. A recording of a real app has stretches where nothing moves: the app
 * saving to a backend, a screen waiting for a toast, a slow simulator. On screen they read
 * as the video being slow, then the next change lands as an abrupt jump. Screen-recording
 * editors shorten them; this does the same, deterministically.
 *
 * A capture's "stills" are the stretches inside its action window with no visual change
 * (found once with ffmpeg scene detection). A concept keeps at most `maxStill` seconds of
 * each (from its rhythm; less in the social cut) and cuts the rest: half the kept time
 * before the cut, half after, so the viewer still sees the screen settle and the next
 * change start. The result is a time map from capture ("raw") time to "tight" time.
 *
 * Every consumer of capture time (segments, video clips, zooms, sound cues) goes through
 * the same map, so a zoom or a click authored in raw capture seconds lands on the same
 * moment after the cut.
 */

export interface Interval {
  from: number;
  to: number;
}

/** Raw capture seconds removed by a cut. */
export type Cut = Interval;

/** A still shorter than this is never cut (it is just the rhythm of the UI). */
export const MIN_CUT = 0.25;

/** Stills of at least `minLength` between consecutive visual changes, inside [from, to]. */
export function stillsFrom(changes: number[], window: Interval, minLength = 0.5): Interval[] {
  const inside = [...new Set(changes.filter((t) => t >= window.from && t <= window.to))].sort((a, b) => a - b);
  const points = [window.from, ...inside, window.to];
  const out: Interval[] = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1] as number;
    const b = points[i] as number;
    if (b - a >= minLength) out.push({ from: round(a), to: round(b) });
  }
  return out;
}

/**
 * Cuts that leave at most `maxStill` of each still. The window's own edges are left alone:
 * the lead-in and hold are trimmed by the segment, and the last still is the result the
 * viewer reads.
 */
export function cutsFor(stills: Interval[], maxStill: number, window: Interval): Cut[] {
  const out: Cut[] = [];
  for (const s of stills) {
    if (s.from <= window.from + 1e-6 || s.to >= window.to - 1e-6) continue;
    const excess = s.to - s.from - maxStill;
    if (excess < MIN_CUT) continue;
    const from = s.from + maxStill / 2;
    out.push({ from: round(from), to: round(from + excess) });
  }
  return out;
}

/** Raw capture time to tight time. A time inside a cut lands on the cut point. */
export function toTight(cuts: Cut[] | undefined, t: number): number {
  let removed = 0;
  for (const c of cuts ?? []) {
    if (t <= c.from) break;
    removed += Math.min(t, c.to) - c.from;
  }
  return round(t - removed);
}

/** Tight time to raw time (the first raw moment showing it). */
export function toRaw(cuts: Cut[] | undefined, tight: number): number {
  let t = tight;
  for (const c of cuts ?? []) {
    if (t < c.from) break;
    t += c.to - c.from;
  }
  return round(t);
}

/**
 * The raw pieces that play tight time [from, from + length]: one per stretch between
 * cuts, each with its raw start, its tight start and its length.
 */
export function rawPieces(cuts: Cut[] | undefined, from: number, length: number): { raw: number; tight: number; length: number }[] {
  const end = from + length;
  const out: { raw: number; tight: number; length: number }[] = [];
  let tight = from;
  while (tight < end - 1e-6) {
    const raw = toRaw(cuts, tight);
    // The next cut at or after this raw moment ends the piece.
    const next = (cuts ?? []).find((c) => c.from >= raw - 1e-6);
    const pieceEnd = next ? Math.min(end, toTight(cuts, next.from)) : end;
    const len = pieceEnd - tight;
    if (len <= 1e-6) {
      // Exactly at a cut: step over it.
      tight = pieceEnd + 1e-6;
      continue;
    }
    out.push({ raw: round(raw), tight: round(tight), length: round(len) });
    tight = pieceEnd;
  }
  return mergeSlivers(out);
}

/** Pieces shorter than this render no frame at 60 fps: they are folded into a neighbour. */
export const MIN_PIECE = 0.02;

function mergeSlivers(pieces: { raw: number; tight: number; length: number }[]) {
  const out = pieces.map((p) => ({ ...p }));
  for (let i = 0; i < out.length; i++) {
    const p = out[i] as { raw: number; tight: number; length: number };
    if (p.length >= MIN_PIECE || out.length === 1) continue;
    const next = out[i + 1];
    const prev = out[i - 1];
    // The next piece starts that much earlier (a few ms of the dead time it followed), or the
    // previous one runs that much longer: either way the clock stays continuous.
    if (next) Object.assign(next, { raw: round(next.raw - p.length), tight: p.tight, length: round(next.length + p.length) });
    else if (prev) prev.length = round(prev.length + p.length);
    out.splice(i, 1);
    i--;
  }
  return out;
}

/** Seconds a set of cuts removes. */
export function removedSeconds(cuts: Cut[] | undefined): number {
  return round((cuts ?? []).reduce((s, c) => s + (c.to - c.from), 0));
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}
