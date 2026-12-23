/**
 * Scenarios filmed by an e2e.com test (`runner: e2e`). The test itself records the part worth
 * showing (app.startRecording), and e2e writes report.json with every step's wall-clock time.
 * This turns that report into what a scene leaves behind: events.json step events, the names of
 * the moments, and where the named elements were. lib/marks.ts then pins them to the picture.
 *
 * Names travel as step labels, written by assets/e2e/film.ts (any project may write them itself
 * with test.step):
 *   film mark <name>             the first thing done inside this step
 *   film area <name> x y w h     where an element is, in points
 *   film hold <ms>               the screen holds still
 */
import type { SceneSpec } from "./scene.ts";
import { MARK_NAME } from "./marks.ts";

export interface E2eSpec {
  /** Absolute: the e2e project (its package.json, e2e.config.ts and node_modules). */
  cwd: string;
  /** Test file, relative to cwd. */
  test: string;
  /** Target name in e2e.config.ts. */
  target: string;
  timeoutSeconds: number;
  env: SceneSpec["env"];
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** `captures/<id>/e2e.json`: what events.json does not say. */
export interface E2eSteps {
  v: 1;
  steps: { action: string; mark?: string }[];
  /** In points. */
  areas: Record<string, Box>;
}

export interface FilmedRun {
  /** The recording, relative to the run's results folder. */
  recording: string;
  /** Seconds from the recording request, like a scene's events. */
  events: { t: number; event: string; detail?: string }[];
  steps: E2eSteps;
}

interface Step {
  index: number;
  api: string;
  label: string;
  parent?: number;
  status: string;
  startedAt: string;
  durationMs: number;
  id: string;
}

interface Artifact {
  kind: string;
  path?: string;
  startedAt?: string;
  producer: { kind: string; stepId?: string };
}

interface Attempt {
  status: string;
  error?: { message?: string; code?: string };
  steps?: Step[];
  artifacts?: Artifact[];
}

interface Report {
  schemaVersion?: string;
  run?: { results?: { testId: string; attempts?: Attempt[] }[]; errors?: { message?: string }[] };
}

/** What a step is to lib/marks.ts, or null when it does nothing the viewer sees. */
export function actionOf(api: string, label: string): "tap" | "type" | "wait" | "scroll" | "pause" | null {
  const name = api.split(".").at(-1) ?? "";
  if (api === "test.step") return /^film hold /.test(label) ? "pause" : null;
  if (api.startsWith("expect.")) return "wait";
  if (/^(waitFor)$/.test(name)) return "wait";
  if (/^(tap|tapAt|doubleTap|doubleTapAt|longPress|check|uncheck|back)$/.test(name)) return "tap";
  if (/^(fill|clear|type|press|pressSequentially)$/.test(name)) return "type";
  if (/^(swipe|drag|dragTo|scroll|scrollTo|scrollIntoView)$/.test(name)) return "scroll";
  return null;
}

const NAME = new RegExp(MARK_NAME);

/** Reads the one passing, recorded test of a run. Throws with the reason when there is none. */
export function readRun(report: unknown, gestures?: unknown): FilmedRun {
  const run = (report as Report | null)?.run;
  if (!run?.results) throw new Error("the e2e report has no results (is this e2e 0.26 or later?)");
  const ran = run.results.filter((r) => (r.attempts?.length ?? 0) > 0);
  if (ran.length === 0) throw new Error(run.errors?.[0]?.message ?? "no test ran: check the test path and the target");
  if (ran.length > 1) throw new Error(`${ran.length} tests ran; a scenario films one test, so give it a file of its own`);
  const { testId, attempts } = ran[0] as { testId: string; attempts: Attempt[] };
  const attempt = attempts.at(-1) as Attempt;
  if (attempt.status !== "passed") throw new Error(`${testId} ${attempt.status}${attempt.error?.message ? `: ${attempt.error.message}` : ""}`);

  const steps = attempt.steps ?? [];
  const videos = (attempt.artifacts ?? []).filter((a) => a.kind === "video" && a.path && a.producer.kind === "step");
  if (videos.length !== 1) throw new Error(`${testId} made ${videos.length} recordings; film exactly one part with film.record (assets/e2e/film.ts) or app.startRecording`);
  const video = videos[0] as Artifact;
  const stop = steps.find((s) => s.id === video.producer.stepId);
  const start = steps.filter((s) => s.api === "app.startRecording" && s.index < (stop?.index ?? Number.POSITIVE_INFINITY)).at(-1);
  if (!stop || !start) throw new Error(`${testId}: the report does not say when its recording started`);

  const zero = Date.parse(start.startedAt);
  const at = (ms: number) => Math.round((ms - zero) / 10) / 100;
  const byIndex = new Map(steps.map((s) => [s.index, s]));
  const events: FilmedRun["events"] = [
    { t: 0, event: "record.requested" },
    { t: at(Date.parse(video.startedAt ?? start.startedAt)), event: "record.ready" },
  ];
  const out: E2eSteps = { v: 1, steps: [], areas: {} };
  /** Marks whose first action has been seen. */
  const placed = new Set<number>();
  const tapEvents: { index: number; point?: { x: number; y: number } }[] = [];

  const filmed = steps.filter((s) => s.index > start.index && s.index < stop.index);
  const markOf = (s: Step): Step | undefined => {
    for (let p: Step | undefined = s; p; p = p.parent === undefined ? undefined : byIndex.get(p.parent)) {
      if (p.api === "test.step" && p.label.startsWith("film mark ")) return p;
    }
    return undefined;
  };
  const acts = (s: Step) => filmed.some((c) => c !== s && actionOf(c.api, c.label) !== null && markOf(c) === s);
  for (const s of filmed) {
    const area = /^film area (\S+) (-?[\d.]+) (-?[\d.]+) ([\d.]+) ([\d.]+)$/.exec(s.api === "test.step" ? s.label : "");
    if (area) {
      const name = named(area[1] as string);
      if (out.areas[name]) throw new Error(`${testId}: the area "${name}" is measured twice; give each its own name`);
      out.areas[name] = { x: Number(area[2]), y: Number(area[3]), width: Number(area[4]), height: Number(area[5]) };
      continue;
    }
    const mark = markOf(s);
    // A mark around something e2e does not list (typing through the raw driver) is that thing.
    const action = actionOf(s.api, s.label) ?? (mark === s && !acts(s) ? "type" : null);
    if (!action) continue;
    const begins = Date.parse(s.startedAt);
    const entry: E2eSteps["steps"][number] = { action };
    if (mark && !placed.has(mark.index) && s.status === "passed") {
      placed.add(mark.index);
      const name = named(mark.label.slice("film mark ".length));
      if (out.steps.some((e) => e.mark === name)) throw new Error(`${testId}: the mark "${name}" is used twice`);
      entry.mark = name;
    }
    out.steps.push(entry);
    const n = out.steps.length;
    events.push({ t: at(begins), event: "step.start", detail: `${n} ${action}` });
    events.push({ t: at(begins + s.durationMs), event: "step.end", detail: `${n} ${s.status === "passed" ? "ok" : `failed (${s.status})`}` });
    if (action === "tap" && s.status === "passed") {
      const p = /^\((-?[\d.]+), (-?[\d.]+)\)/.exec(s.label);
      tapEvents.push({ index: n, ...(p ? { point: { x: Number(p[1]), y: Number(p[2]) } } : {}) });
    }
  }

  for (const s of filmed) {
    if (s.api === "test.step" && s.label.startsWith("film mark ") && !placed.has(s.index)) throw new Error(`${testId}: nothing done inside "${s.label}" worked, so it names no moment`);
  }

  // agent-device's own log of the touches knows where locator taps landed. It has no step ids,
  // so it is used only when it lists the same taps.
  const touches = ((gestures as { events?: { kind: string; x: number; y: number }[] } | undefined)?.events ?? []).filter((g) => /tap|press/i.test(g.kind));
  tapEvents.forEach((tap, i) => {
    const point = tap.point ?? (touches.length === tapEvents.length ? touches[i] : undefined);
    if (point) events.push({ t: at(zero), event: "step.point", detail: `${tap.index} ${point.x},${point.y}` });
  });
  return { recording: video.path as string, events, steps: out };
}

function named(name: string): string {
  if (!NAME.test(name)) throw new Error(`"${name}" is not a name: use lowercase words joined by hyphens`);
  return name;
}
