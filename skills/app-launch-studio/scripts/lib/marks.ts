/**
 * Marks: named moments of a capture, so concepts say `at: send` instead of `at: 13.7`.
 *
 * A scene step may carry `mark: <name>` in app.yaml. After a recording, every step's
 * moment is found in the video (capture time), and concept zooms and sound cues can name
 * it, with an optional offset: `send`, `send+0.4`, `draft-0.2`. A recapture moves the
 * moments with the footage; the concept does not change (nor its approval).
 *
 * The simulator recorder's clock runs at a near-constant offset from the wall clock (about
 * -1.1 s on a light app, -2.2 s on a busy one), but it drops frames while the app is busy:
 * a take can have no frame at all for 2 s. Step times from events.json are therefore shifted
 * by one offset per take, and each step is then pinned to the picture:
 *
 * 1. The offset is the one that puts the most taps, taps-at and scrolls right before a
 *    visual change (the screen answers a touch at once), refined to the median of those fits.
 *    A touch answered only after the wait that follows it returned rules an offset down.
 * 2. A touch or typing step takes the first change that starts after a quiet moment (an
 *    onset) near its shifted start; when the shifted start falls in a dropped-frame gap, the
 *    first frame after the gap is where the viewer sees the answer.
 * 3. A wait is the thing it waited for appearing: an onset near the shifted end of the wait.
 *    A Maestro, run or replay step is placed at its shifted end, a pause at its start.
 * 4. Anything without a fitting change (typing inside the caret's blinking, a pause) is
 *    shifted by the offset of its nearest pinned step ("estimated"), and moments keep the
 *    steps' order.
 *
 * Each mark says how it was found ("matched" or "estimated"). The marks strip
 * (captures/<id>/marks.png) shows the frame at each mark, for a quick visual check.
 */

export interface StepTiming {
  /** 1-based, as in events.json. */
  index: number;
  action: string;
  /** Wall-clock seconds from the recording request. */
  start: number;
  end: number;
  ok: boolean;
  /** Touch point in device points, when the tool reported it. */
  point?: { x: number; y: number };
}

export interface Moment {
  index: number;
  action: string;
  /** The step succeeded (a failed optional tap touched nothing). */
  ok?: boolean;
  /** Capture seconds. */
  t: number;
  how: "matched" | "estimated";
  point?: { x: number; y: number };
}

export interface Mark {
  t: number;
  how: "matched" | "estimated";
  step: number;
}

/** A touch on screen, in capture seconds; x and y as fractions of the recording, when known. */
export interface Tap {
  t: number;
  x?: number;
  y?: number;
}

/** A change after this much quiet starts something new on screen. */
export const ONSET_GAP = 0.12;
/** Where a touch's onset may fall around its expected time. */
const BEFORE = 0.35;
const AFTER = 0.75;
/** A wait's appearance comes at least this long after the previous moment (its own animation). */
const SETTLE = 0.15;
/** How long before a wait returned its target may have appeared. */
const WAIT_BEFORE = 1.5;
/** A stretch without frames at least this long is a dropped-frame gap... */
const GAP = 0.5;
/** ...and the first frame after one counts as the answer up to this far from the step. */
const MAX_GAP = 3;
/** Stillness a touch's answer needs before it. */
const TOUCH_QUIET = 0.2;
/** Stillness before an answer counts up to this much when fitting the offset. */
const QUIET_CAP = 0.5;
/** A gap answer counts this much of an onset answer when fitting the offset. */
const GAP_WEIGHT = 0.5;
/** A wait's appearance may show this long after it returned, whatever comes next. */
const WAIT_LATE = 0.15;
/** Tolerance on where the first step may land relative to the start of the video. */
const START_SLACK = 0.5;
const TOUCH = new Set(["tap", "tapAt", "scroll"]);
const MATCHABLE = new Set(["tap", "tapAt", "scroll", "type"]);
const WAITS = new Set(["wait", "waitText"]);
const AT_END = new Set(["maestro", "run", "replay"]);

/** A mark's name: words joined by hyphens, each starting with a letter (so `send-0.2` is unambiguous). */
export const MARK_NAME = "^[a-z][a-z0-9]*(-[a-z][a-z0-9]*)*$";
const NAME = "[a-z][a-z0-9]*(?:-[a-z][a-z0-9]*)*";
/** `name`, `name+0.4`, `name-0.25`. */
export const MOMENT_PATTERN = `^${NAME}([+-][0-9]+(\\.[0-9]+)?)?$`;
const MOMENT = new RegExp(`^(${NAME})(?:([+-])([0-9]+(?:\\.[0-9]+)?))?$`);

/** Changes that follow at least `gap` seconds of stillness. */
export function onsets(changes: number[], gap = ONSET_GAP): number[] {
  const out: number[] = [];
  let prev = Number.NEGATIVE_INFINITY;
  for (const t of [...changes].sort((a, b) => a - b)) {
    if (t - prev >= gap) out.push(t);
    prev = t;
  }
  return out;
}

/** Step timings from a capture's events.json (step.start, step.end, step.point). */
export function stepTimings(events: { t: number; event: string; detail?: string }[], actions: string[]): StepTiming[] {
  const steps = new Map<number, StepTiming>();
  for (const e of events) {
    const m = /^(\d+) ?(.*)$/.exec(e.detail ?? "");
    if (!m) continue;
    const index = Number(m[1]);
    const rest = m[2] ?? "";
    if (e.event === "step.start") steps.set(index, { index, action: actions[index - 1] ?? rest.split(" ")[0] ?? "", start: e.t, end: e.t, ok: false });
    const s = steps.get(index);
    if (!s) continue;
    if (e.event === "step.end") {
      s.end = e.t;
      s.ok = rest.startsWith("ok");
    } else if (e.event === "step.point") {
      const p = /^(-?[0-9.]+),(-?[0-9.]+)$/.exec(rest);
      if (p) s.point = { x: Number(p[1]), y: Number(p[2]) };
    }
  }
  return [...steps.values()].sort((a, b) => a.index - b.index);
}

/**
 * Where the screen answers a step expected at `est`: the first onset near it, or, when `est`
 * falls in a dropped-frame gap, the first frame after the gap. `quiet` is how long the
 * screen was still before that answer.
 */
export function answerAt(changes: number[], marks: number[], est: number, after = Number.NEGATIVE_INFINITY): { t: number; quiet: number; gap: boolean } | undefined {
  const quietBefore = (t: number) => {
    const prev = lastBefore(changes, t);
    return prev === undefined ? MAX_GAP : t - prev;
  };
  // A touch comes on a settled screen: a change straight out of other motion (typing, an
  // animation) is not its answer.
  for (let i = firstAtOrAfter(marks, Math.max(est - BEFORE, after + 1e-6)); i < marks.length && (marks[i] as number) <= est + AFTER; i++) {
    const t = marks[i] as number;
    if (quietBefore(t) >= TOUCH_QUIET) return { t, quiet: quietBefore(t), gap: false };
  }
  // A gap is frames missing between two changes; before the first change there is no gap.
  const next = changes[firstAtOrAfter(changes, est)];
  const prev = lastBefore(changes, est);
  if (next !== undefined && prev !== undefined && next > after && next - est <= MAX_GAP && next - prev >= GAP) return { t: next, quiet: next - prev, gap: true };
  return undefined;
}

/** Index of the first value >= t in a sorted list (its length when none). */
function firstAtOrAfter(sorted: number[], t: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((sorted[mid] as number) < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The last value < t in a sorted list. */
function lastBefore(sorted: number[], t: number): number | undefined {
  return sorted[firstAtOrAfter(sorted, t) - 1];
}

/**
 * The offset (video − wall clock) that best explains the touch steps. Each touch that gets an
 * answer scores the stillness before it (capped): a person, and a scene, waits before
 * touching, so the right answer follows a quiet screen, while an offset off by one change
 * lands touches in the middle of typing or of an animation.
 */
export function globalOffset(steps: StepTiming[], changes: number[]): number | null {
  const sorted = [...changes].sort((a, b) => a - b);
  const marks = onsets(sorted);
  const touches = steps.filter((s) => s.ok && TOUCH.has(s.action));
  if (touches.length === 0 || marks.length === 0) return null;
  // The recording starts before the scene does (it is requested first), and its clock never
  // runs ahead of the wall clock: the first step lands at or after the start of the video.
  const lo = Math.round(-((steps[0]?.start ?? 0) + START_SLACK) * 100);
  let best: { d: number; score: number; err: number } | null = null;
  for (let k = lo; k <= 0; k++) {
    const d = k / 100;
    let score = 0;
    let err = 0;
    let after = Number.NEGATIVE_INFINITY;
    let late = Number.NEGATIVE_INFINITY;
    // In order, each change answering one touch at most.
    for (const s of steps) {
      // A wait saw the screen the touch before it led to: that answer cannot come after the
      // wait returned. An offset that says so has matched each touch to the next one's change
      // (a dropped-frame gap makes that look plausible), and pays for it, once per answer.
      if (s.ok && WAITS.has(s.action) && after > s.end + d + WAIT_LATE && after !== late) {
        score -= QUIET_CAP;
        late = after;
      }
      if (!(s.ok && TOUCH.has(s.action))) continue;
      const a = answerAt(sorted, marks, s.start + d, after);
      if (!a) continue;
      after = a.t;
      // A frame after a gap is weaker evidence than an onset: the gap may be a still screen.
      score += Math.min(a.quiet, QUIET_CAP) * (a.gap ? GAP_WEIGHT : 1);
      err += Math.abs(a.t - (s.start + d));
    }
    if (score > 0 && (!best || score > best.score + 1e-9 || (Math.abs(score - best.score) <= 1e-9 && err < best.err - 1e-9))) best = { d, score, err };
  }
  if (!best) return null;
  // Refined to the median residual of the touches answered by an onset (not after a gap).
  const d0 = best.d;
  let after = Number.NEGATIVE_INFINITY;
  const fits = touches
    .map((s) => {
      const a = answerAt(sorted, marks, s.start + d0, after);
      if (a) after = a.t;
      return a && !a.gap ? a.t - s.start : undefined;
    })
    .filter((x): x is number => x !== undefined)
    .sort((a, b) => a - b);
  const refined = fits[Math.floor((fits.length - 1) / 2)] ?? d0;
  return round(Math.min(0, Math.max(lo / 100, refined)));
}

/**
 * Every step's moment in capture time. `fallbackOffset` (video − wall clock) is used when no
 * touch step pins the take, for example a scene made only of a Maestro flow.
 */
export function alignSteps(steps: StepTiming[], changes: number[], fallbackOffset: number): Moment[] {
  const sorted = [...changes].sort((a, b) => a - b);
  const marks = onsets(sorted);
  const d = globalOffset(steps, sorted) ?? fallbackOffset;
  let last = Number.NEGATIVE_INFINITY;
  const out: (Moment & { wall: number })[] = [];
  for (const [i, s] of steps.entries()) {
    const wall = WAITS.has(s.action) || AT_END.has(s.action) ? s.end : s.start;
    const est = wall + d;
    let t: number | undefined;
    if (s.ok && MATCHABLE.has(s.action)) {
      t = answerAt(sorted, marks, est, last)?.t;
    } else if (s.ok && WAITS.has(s.action)) {
      // It appeared before the wait returned: the last onset up to the shifted end, and never
      // the answer to the touch that follows.
      const lo = Math.max(last + SETTLE, est - WAIT_BEFORE);
      const next = steps.slice(i + 1).find((n) => n.ok && MATCHABLE.has(n.action));
      const hi = Math.min(est + AFTER, next ? next.start + d - BEFORE : Number.POSITIVE_INFINITY);
      t = [...marks].reverse().find((m) => m >= lo && m <= Math.max(hi, est + WAIT_LATE));
    }
    if (t !== undefined) last = t;
    out.push({ index: s.index, action: s.action, ok: s.ok, t: t ?? Number.NaN, how: t === undefined ? "estimated" : "matched", wall, ...(s.point ? { point: s.point } : {}) });
  }
  // The rest: shifted by the offset of the nearest pinned step (the take's offset wanders by a
  // few tenths with dropped frames), or by the take's offset when nothing is pinned.
  const pinned = out.filter((m) => m.how === "matched");
  for (const m of out) {
    if (m.how === "matched") continue;
    const ref = pinned.reduce<(typeof out)[number] | undefined>((a, p) => (!a || Math.abs(p.wall - m.wall) < Math.abs(a.wall - m.wall) ? p : a), undefined);
    m.t = round(Math.max(0, m.wall + (ref ? ref.t - ref.wall : d)));
  }
  // Moments keep the steps' order. Only estimates move: between the moments around them.
  for (let i = 1; i < out.length; i++) {
    const cur = out[i] as Moment;
    if (cur.how === "estimated") cur.t = Math.max(cur.t, (out[i - 1] as Moment).t);
  }
  for (let i = out.length - 2; i >= 0; i--) {
    const cur = out[i] as Moment;
    if (cur.how === "estimated") cur.t = Math.min(cur.t, (out[i + 1] as Moment).t);
  }
  return out.map(({ wall: _w, ...m }) => ({ ...m, t: round(m.t) }));
}

/** Device points to recording pixels: iPads 2x; iPhones 3x, 2x when under 320 points wide at 3x. */
export function pointScale(width: number, height: number): number {
  if (Math.max(width, height) / Math.min(width, height) < 1.6) return 2;
  return Math.min(width, height) / 3 >= 320 ? 3 : 2;
}

/**
 * Named marks and taps of a capture. `names[i]` is the mark of step i+1 (or undefined).
 * Tap points become fractions of the recording.
 */
export function captureMoments(moments: Moment[], names: (string | undefined)[], video: { width: number; height: number }): { marks: Record<string, Mark>; taps: Tap[] } {
  const marks: Record<string, Mark> = {};
  const scale = pointScale(video.width, video.height);
  const taps: Tap[] = [];
  for (const m of moments) {
    const name = names[m.index - 1];
    if (name) marks[name] = { t: m.t, how: m.how, step: m.index };
    if ((m.action === "tap" || m.action === "tapAt") && m.ok !== false) {
      const p = m.point;
      const inside = p && p.x >= 0 && p.y >= 0 && (p.x * scale) / video.width <= 1 && (p.y * scale) / video.height <= 1;
      taps.push(inside ? { t: m.t, x: round((p.x * scale) / video.width), y: round((p.y * scale) / video.height) } : { t: m.t });
    }
  }
  return { marks, taps };
}

/** A time in a concept: capture seconds, or a mark with an optional offset. */
export type MomentRef = number | string;

/** Resolves `ref` against a capture's marks; a string error when the mark is unknown. */
export function resolveMoment(ref: MomentRef, marks: Record<string, Mark>): number | string {
  if (typeof ref === "number") return ref;
  const m = MOMENT.exec(ref);
  if (!m) return `"${ref}" is not a mark (name, name+seconds or name-seconds)`;
  const mark = Object.hasOwn(marks, m[1] as string) ? marks[m[1] as string] : undefined;
  if (!mark) {
    const known = Object.keys(marks);
    return `no mark "${m[1]}"${known.length ? ` (marks: ${known.join(", ")})` : " (the scene has no marks: add mark: <name> to its steps)"}`;
  }
  const offset = m[2] ? (m[2] === "-" ? -1 : 1) * Number(m[3]) : 0;
  return round(Math.max(0, mark.t + offset));
}

/** A resolved time. Throws on a mark: concepts are resolved (resolveMoments) before rendering. */
export function seconds(ref: MomentRef): number {
  if (typeof ref === "number") return ref;
  throw new Error(`mark "${ref}" was not resolved against its capture`);
}

/** The mark name a reference uses, or null for plain seconds. */
export function markName(ref: MomentRef): string | null {
  if (typeof ref === "number") return null;
  return MOMENT.exec(ref)?.[1] ?? ref;
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/**
 * The concept with every mark replaced by capture seconds, from the captures' marks. Errors
 * name the beat or cue: an unknown mark, or zooms out of order once resolved. A mark-based zoom
 * that a faster take overlaps with the next one ends where the next one starts.
 */
export function resolveMoments<C extends ConceptLike>(concept: C, marksOf: (scenario: string) => Record<string, Mark> | undefined): { concept: C; errors: string[] } {
  const errors: string[] = [];
  const out = structuredClone(concept);
  let failed = false;
  const resolve = (ref: MomentRef, scenario: string, where: string): number => {
    const marks = marksOf(scenario);
    if (!marks && typeof ref === "string") {
      errors.push(`${where}: no capture of "${scenario}" to find mark "${markName(ref)}" in (run capture.ts)`);
      failed = true;
      return 0;
    }
    const r = resolveMoment(ref, marks ?? {});
    if (typeof r === "string") {
      errors.push(`${where}: ${r}`);
      failed = true;
      return 0;
    }
    return r;
  };
  for (const b of out.style.beats) {
    if (!b.scenario || !b.zooms) continue;
    const scenario = b.scenario;
    const written = b.zooms.map((z) => ({ at: z.at, until: z.until }));
    b.zooms.forEach((z, k) => {
      z.at = resolve(z.at, scenario, `beat ${b.id} zoom ${k + 1} at`);
      z.until = resolve(z.until, scenario, `beat ${b.id} zoom ${k + 1} until`);
      if (failed) return; // order means nothing next to an unknown mark
      if ((z.until as number) <= (z.at as number)) errors.push(`beat ${b.id} zoom ${k + 1}: until (${z.until}s) is not after at (${z.at}s) in this capture`);
      const prev = b.zooms?.[k - 1];
      if (!prev || (z.at as number) >= (prev.until as number)) return;
      // Marks move with the recording: a faster take can bring the next moment in before the
      // previous zoom's mark-based end. The next zoom's start wins. Plain seconds that overlap
      // are the author's mistake and stay an error.
      const fromMarks = markName(written[k - 1]?.until ?? 0) !== null || markName(written[k]?.at ?? 0) !== null;
      if (fromMarks && (z.at as number) > (prev.at as number)) prev.until = z.at;
      else errors.push(`beat ${b.id} zoom ${k + 1}: starts at ${z.at}s, before zoom ${k} ends (${prev.until}s)`);
    });
  }
  (out.audio?.sfx ?? []).forEach((cue, k) => {
    if (!cue.scenario) return;
    const scenario = cue.scenario;
    if (cue.at !== undefined) cue.at = resolve(cue.at, scenario, `sfx ${k + 1} (${cue.kind}) at`);
    if (cue.until !== undefined) cue.until = resolve(cue.until, scenario, `sfx ${k + 1} (${cue.kind}) until`);
    if (!failed && cue.kind === "typing" && cue.at !== undefined && cue.until !== undefined && (cue.until as number) <= (cue.at as number)) errors.push(`sfx ${k + 1} (typing): until (${cue.until}s) is not after at (${cue.at}s) in this capture`);
  });
  return { concept: out, errors };
}

/** What resolveMoments reads of a concept (kept structural, so this module needs no concept import). */
interface ConceptLike {
  style: { beats: { id: string; scenario?: string; zooms?: { at: MomentRef; until: MomentRef }[] }[] };
  audio?: { sfx?: { kind: string; scenario?: string; at?: MomentRef; until?: MomentRef }[] };
}
