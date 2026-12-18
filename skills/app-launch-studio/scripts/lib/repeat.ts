/**
 * The repeat check: two takes of the same scenario, compared. A demo that is repeatable
 * (onboard.md, "Make the demo repeatable") shows the same screens at the same pace on every
 * take; what differs points at the part of the app that is still live (data, clock, network,
 * AI, prompts). Pure functions; capture.ts records the takes and measures the frames.
 */

export interface TakeEvent {
  t: number;
  event: string;
  detail?: string;
}

/** What one take gives the comparison. */
export interface Take {
  events: TakeEvent[];
  /** Seconds between the first and the last visual change. */
  activeSeconds: number | null;
  /** How long the scenario's command or scene ran (manifest.command.durationSeconds). */
  commandSeconds?: number | null;
}

export interface StepTime {
  index: number;
  label: string;
  seconds: number;
  ok: boolean;
}

export interface RepeatReport {
  stable: boolean;
  /** One line per difference, worded for the developer. */
  reasons: string[];
  /** SSIM (0..1) of the first and last frames, status bar left out; null when not measured. */
  start: number | null;
  end: number | null;
  active: [number | null, number | null];
  steps: { index: number; label: string; seconds: [number, number] }[];
}

/** Frames this similar are the same screen (the cursor, a shadow, encoder noise). */
export const FRAME_MIN = 0.97;
/** A step may vary this much (seconds) or this fraction of its length, whichever is larger. */
export const STEP_SLACK = 0.6;
export const STEP_FRACTION = 0.2;
/** The whole active window may vary this much (seconds). */
export const ACTIVE_SLACK = 1;

/** Durations of a scene's steps, from their step.start and step.end events. */
export function stepTimes(events: TakeEvent[]): StepTime[] {
  const starts = new Map<number, { t: number; label: string }>();
  const out: StepTime[] = [];
  for (const e of events) {
    const m = /^(\d+) ?(.*)$/.exec(e.detail ?? "");
    if (!m) continue;
    const index = Number(m[1]);
    if (e.event === "step.start") starts.set(index, { t: e.t, label: m[2] ?? "" });
    else if (e.event === "step.end") {
      const start = starts.get(index);
      if (start) out.push({ index, label: start.label, seconds: round(e.t - start.t), ok: (m[2] ?? "").startsWith("ok") });
    }
  }
  return out;
}

function stepTolerance(a: number, b: number): number {
  return Math.max(STEP_SLACK, STEP_FRACTION * Math.max(a, b));
}

/** Compares two takes. `start`/`end` are frame similarities measured by the caller. */
export function compareTakes(a: Take, b: Take, frames: { start: number | null; end: number | null }): RepeatReport {
  const reasons: string[] = [];
  const sa = stepTimes(a.events);
  const sb = stepTimes(b.events);
  const steps: RepeatReport["steps"] = [];
  for (const x of sa) {
    const y = sb.find((s) => s.index === x.index);
    if (!y) {
      reasons.push(`step ${x.index} (${x.label}) ran in one take only`);
      continue;
    }
    steps.push({ index: x.index, label: x.label, seconds: [x.seconds, y.seconds] });
    if (x.ok !== y.ok) reasons.push(`step ${x.index} (${x.label}) ${x.ok ? "passed" : "failed"} then ${y.ok ? "passed" : "failed"}: something on screen is not fixed`);
    else if (Math.abs(x.seconds - y.seconds) > stepTolerance(x.seconds, y.seconds)) {
      reasons.push(`step ${x.index} (${x.label}) took ${x.seconds}s then ${y.seconds}s: a live wait (network, AI, loading) sets its pace`);
    }
  }
  for (const y of sb) if (!sa.some((s) => s.index === y.index)) reasons.push(`step ${y.index} (${y.label}) ran in one take only`);

  // A command scenario has no steps: its whole run is the one pace there is to compare.
  const ca = a.commandSeconds ?? null;
  const cb = b.commandSeconds ?? null;
  if (sa.length === 0 && sb.length === 0 && ca !== null && cb !== null && Math.abs(ca - cb) > stepTolerance(ca, cb)) {
    reasons.push(`the scenario ran for ${round(ca)}s then ${round(cb)}s: a live wait (network, AI, loading) sets its pace`);
  }
  if (a.activeSeconds !== null && b.activeSeconds !== null && Math.abs(a.activeSeconds - b.activeSeconds) > ACTIVE_SLACK) {
    reasons.push(`the screen moved for ${round(a.activeSeconds)}s then ${round(b.activeSeconds)}s`);
  }
  if (frames.start !== null && frames.start < FRAME_MIN) reasons.push(`the first frame differs (similarity ${frames.start}): the reset does not land on the same screen or data`);
  if (frames.end !== null && frames.end < FRAME_MIN) reasons.push(`the last frame differs (similarity ${frames.end}): data, dates or content are not fixed`);

  const active = (x: number | null) => (x === null ? null : round(x));
  return { stable: reasons.length === 0, reasons, start: frames.start, end: frames.end, active: [active(a.activeSeconds), active(b.activeSeconds)], steps };
}

/** "SSIM Y:0.99 U:… All:0.987654 (19.1)" → 0.988 (ffmpeg's ssim filter summary). */
export function parseSsim(stderr: string): number | null {
  const m = /SSIM .*All:([\d.]+)/.exec(stderr);
  return m ? round(Number(m[1])) : null;
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}
