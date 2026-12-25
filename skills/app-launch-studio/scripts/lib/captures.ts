/**
 * What a film reads of the captures: each recording with its named moments, its taps and where
 * the named elements were (lib/marks.ts).
 */
import { existsSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import type { CaptureEvent } from "../capture.ts";
import type { AppConfig, Scenario } from "./config.ts";
import type { E2eSteps } from "./e2e.ts";
import { alignSteps, captureMoments, type Mark, onsets, pointScale, stepTimings, type Tap } from "./marks.ts";
import { CHANGE_DETECTION_ID, changeTimes } from "./media.ts";
import { frameStrip } from "./stills.ts";

interface CaptureManifestLite {
  status: string;
  file: string;
  cacheKey: string;
  video?: { width: number; height: number };
}

export interface LoadedCapture {
  file: string;
  width: number;
  height: number;
  marks: Record<string, Mark>;
  taps: Tap[];
  areas: Record<string, ScreenArea>;
}

/** Stillness before a change that starts a new moment of an imported recording, and how many are named. */
const IMPORT_QUIET = 0.4;
const IMPORT_MARKS = 40;

/** Bump when moment detection changes. */
const MOMENT_DETECTION = 1;

/** When the picture changes in a capture, cached next to it in analysis.json. */
async function captureChanges(dir: string, file: string, cacheKey: string): Promise<number[]> {
  const st = statSync(file);
  const key = JSON.stringify({ v: 3, cacheKey, size: st.size, mtime: st.mtimeMs, method: CHANGE_DETECTION_ID });
  const cachePath = join(dir, "analysis.json");
  try {
    const cached = (await Bun.file(cachePath).json()) as { key: string; changes: number[] };
    if (cached.key === key) return cached.changes;
  } catch {
    // Not computed yet, or unreadable: compute.
  }
  const changes = await changeTimes(file);
  const tmp = `${cachePath}.tmp-${process.pid}`;
  await Bun.write(tmp, `${JSON.stringify({ key, changes })}\n`);
  renameSync(tmp, cachePath);
  return changes;
}

/** A named element's place on screen, as fractions of the recording from its top left. */
export interface ScreenArea {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** marks.json, and marks.png with the frame at each mark, when they change. */
async function writeMarks(dir: string, file: string, found: { marks: Record<string, Mark>; taps: Tap[]; areas?: Record<string, ScreenArea> }): Promise<void> {
  const record = { v: MOMENT_DETECTION, ...found };
  const path = join(dir, "marks.json");
  let previous = "";
  try {
    previous = await Bun.file(path).text();
  } catch {
    // First time.
  }
  const text = `${JSON.stringify(record, null, 2)}\n`;
  // Only when the marks change: a strip that fails to render is not retried on every load.
  if (text !== previous) {
    await Bun.write(path, text);
    const strip = join(dir, "marks.png");
    rmSync(strip, { force: true });
    const times = Object.values(found.marks).map((m) => m.t);
    if (times.length > 0) await frameStrip(file, times, strip).catch(() => rmSync(strip, { force: true }));
  }
}

/**
 * Marks, taps and areas of a scene or e2e capture (lib/marks.ts), from its events.json (plus
 * e2e.json, what the test named) and the picture.
 * Writes marks.json, and marks.png (the frame at each mark, in marks.json order) when they
 * change, so a person or an agent can check them at a glance.
 */
export async function captureMarks(dir: string, file: string, scenario: Scenario | undefined, changes: number[], video: { width: number; height: number }): Promise<{ marks: Record<string, Mark>; taps: Tap[]; areas: Record<string, ScreenArea> }> {
  const none = { marks: {}, taps: [], areas: {} };
  if (scenario?.runner === "import") {
    // Nobody named its moments: each time the screen starts to change is change1, change2...
    const marks = Object.fromEntries(onsets(changes, IMPORT_QUIET).slice(0, IMPORT_MARKS).map((t, i) => [`change${i + 1}`, { t, how: "matched" as const, step: i + 1 }]));
    await writeMarks(dir, file, { marks, taps: [] });
    return { ...none, marks };
  }
  let filmed: E2eSteps | undefined;
  if (scenario?.runner === "e2e") {
    try {
      filmed = (await Bun.file(join(dir, "e2e.json")).json()) as E2eSteps;
    } catch {
      return none;
    }
  }
  const scene = scenario?.scene?.steps;
  const steps = scene ?? filmed?.steps;
  if (!steps) return none;
  let events: CaptureEvent[];
  try {
    events = (await Bun.file(join(dir, "events.json")).json()) as CaptureEvent[];
  } catch {
    return none;
  }
  // Marks go by step number: steps edited since the take would name the wrong moments.
  const filmedSteps = events.filter((e) => e.event === "step.start").map((e) => (e.detail ?? "").split(" ")[1]);
  if (scene && (filmedSteps.length !== scene.length || scene.some((s, i) => s.action !== filmedSteps[i]))) {
    throw new Error(`the steps of "${scenario?.id}" changed since it was recorded: run capture.ts again`);
  }
  // tapAt knows its point from app.yaml (captures from before step.point events have none).
  const timings = stepTimings(events, steps.map((s) => s.action)).map((t) => {
    const st = scene?.[t.index - 1];
    return !t.point && t.ok && st?.action === "tapAt" ? { ...t, point: { x: st.x, y: st.y } } : t;
  });
  const ready = events.find((e) => e.event === "record.ready")?.t ?? 0;
  const moments = alignSteps(timings, changes, -ready);
  const scale = pointScale(video.width, video.height);
  const part = (n: number, of: number) => Math.round(Math.min(1, Math.max(0, (n * scale) / of)) * 10_000) / 10_000;
  const areas = Object.fromEntries(
    Object.entries(filmed?.areas ?? {}).map(([name, b]) => [name, { x0: part(b.x, video.width), y0: part(b.y, video.height), x1: part(b.x + b.width, video.width), y1: part(b.y + b.height, video.height) }]),
  );
  const moved = captureMoments(moments, steps.map((s) => s.mark), video);
  const found = { ...moved, areas };
  await writeMarks(dir, file, { ...moved, ...(Object.keys(areas).length > 0 ? { areas } : {}) });
  return found;
}

/** The captures of these scenarios; `missing` names the ones to record. */
export async function loadCaptures(config: AppConfig, scenarioIds: string[]): Promise<{ captures: Record<string, LoadedCapture>; missing: string[] }> {
  const captures: Record<string, LoadedCapture> = {};
  const missing: string[] = [];
  for (const id of [...new Set(scenarioIds)]) {
    const dir = join(config.configDir, "captures", id);
    let m: CaptureManifestLite | undefined;
    try {
      m = (await Bun.file(join(dir, "manifest.json")).json()) as CaptureManifestLite;
    } catch {
      m = undefined;
    }
    if (!m || m.status !== "ok" || !m.video || !(m.video.width > 0 && m.video.height > 0) || !existsSync(join(dir, m.file))) {
      missing.push(id);
      continue;
    }
    const file = join(dir, m.file);
    const changes = await captureChanges(dir, file, m.cacheKey);
    const scenario = config.demo.scenarios.find((s) => s.id === id);
    captures[id] = {
      file,
      width: m.video.width,
      height: m.video.height,
      ...(await captureMarks(dir, file, scenario, changes, m.video)),
    };
  }
  return { captures, missing };
}
