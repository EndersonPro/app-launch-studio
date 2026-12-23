#!/usr/bin/env bun
/**
 * sample: renders a short sample of each concept from the real captures, so the owner
 * chooses after seeing them.
 *
 *   bun scripts/sample.ts <production-dir> [--concept <id>]... [--force]
 *
 * Each sample is the concept's hook (≤2 s), first demo beat and CTA (≤2 s), fitted to
 * production.sampleSeconds (default 8 s), at 1280×720 and 30 fps, rendered locally with
 * HyperFrames. Output: samples/<concept>.mp4, samples/<concept>.png (contact sheet) and the
 * editable project in samples/<concept>/. state.json records each sample with the style
 * hash it shows; the approval needs it. Unchanged samples are reused unless --force.
 *
 * Exit 0 when every requested sample exists, 1 otherwise, 2 on bad arguments.
 */
import { existsSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { check } from "./concept.ts";
import { canonicalJson, type Concept, loadConcepts, normalZooms, styleHash } from "./lib/concept.ts";
import type { CaptureEvent } from "./capture.ts";
import { type AppConfig, loadConfig, type Scenario } from "./lib/config.ts";
import { alignSteps, captureMoments, type Mark, resolveMoments, stepTimings, type Tap, pointScale } from "./lib/marks.ts";
import { type CaptureInput, compose, ensureGsap, FORMATS, GSAP_SHA256, maxStillFor, sampleTimeline, zoomWarnings } from "./lib/compose.ts";
import { probe } from "./lib/media.ts";
import type { E2eSteps } from "./lib/e2e.ts";
import { finish } from "./lib/output.ts";
import { contactSheet, frameStrip, lint, render } from "./lib/render.ts";
import { planSfx, sfxHash } from "./lib/sfx.ts";
import { cutsFor, type Interval, stillsFrom } from "./lib/timemap.ts";
import { CHANGE_DETECTION_ID, changeTimes } from "./lib/media.ts";
import { readState, writeState } from "./lib/state.ts";
import { VERSIONS } from "./lib/versions.ts";

/**
 * What renders a video, by content: the composer and everything it builds with. Any edit to
 * these files re-renders samples and exports; no version number to remember to bump.
 */
export function sourceHash(files: string[]): string {
  const h = new Bun.CryptoHasher("sha256");
  for (const f of files) h.update(f).update(readFileSync(join(import.meta.dir, f)));
  return h.digest("hex").slice(0, 16);
}
export const COMPOSER_VERSION = sourceHash(["lib/compose.ts", "lib/sfx.ts", "lib/timemap.ts", "lib/marks.ts", "lib/render.ts", "lib/schema.ts", "lib/concept.ts", "sample.ts"]);
/** QA rules: a changed rule re-checks exports instead of serving a pass from the old rules. */
export const QA_VERSION = sourceHash(["lib/qa.ts", "lib/media.ts"]);

interface CaptureManifestLite {
  status: string;
  file: string;
  cacheKey: string;
  video?: { width: number; height: number };
  window?: { trimIn: number; trimOut: number };
}

/** Capture inputs for every scenario a set of concepts uses; errors name what to capture. */
export type LoadedCapture = CaptureInput & { cacheKey: string; stills: Interval[]; marks: Record<string, Mark>; taps: Tap[]; areas?: Record<string, ScreenArea> };

/** Bump when still or moment detection changes. */
const STILL_DETECTION = 3;
const MOMENT_DETECTION = 1;
/** Stills shorter than this are left alone. */
const STILL_MIN = 0.5;

/**
 * What the picture does in a capture: its visual changes, and the still stretches inside its
 * action window. Cached next to it in analysis.json (keyed by the capture's cache key, file
 * size and mtime, and the detection settings).
 */
export async function captureAnalysis(dir: string, file: string, cacheKey: string, window: Interval): Promise<{ stills: Interval[]; changes: number[] }> {
  const st = statSync(file);
  const key = JSON.stringify({ v: 2, cacheKey, size: st.size, mtime: st.mtimeMs, detection: STILL_DETECTION, method: CHANGE_DETECTION_ID, min: STILL_MIN, window });
  const cachePath = join(dir, "analysis.json");
  try {
    const cached = (await Bun.file(cachePath).json()) as { key: string; stills: Interval[]; changes: number[] };
    if (cached.key === key) return cached;
  } catch {
    // Not computed yet, or unreadable: compute.
  }
  const changes = await changeTimes(file);
  const stills = stillsFrom(changes, window, STILL_MIN);
  const tmp = `${cachePath}.tmp-${process.pid}`;
  await Bun.write(tmp, `${JSON.stringify({ key, stills, changes })}\n`);
  renameSync(tmp, cachePath);
  rmSync(join(dir, "stills.json"), { force: true }); // the cache before analysis.json
  return { stills, changes };
}

/** A named element's place on screen, as fractions of the recording from its top left. */
export interface ScreenArea {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * Marks, taps and areas of a scene or e2e capture (lib/marks.ts), from its events.json (plus
 * e2e.json, what the test named) and the picture.
 * Writes marks.json, and marks.png (the frame at each mark, in marks.json order) when they
 * change, so a person or an agent can check them at a glance.
 */
export async function captureMarks(dir: string, file: string, scenario: Scenario | undefined, changes: number[], video: { width: number; height: number }): Promise<{ marks: Record<string, Mark>; taps: Tap[]; areas: Record<string, ScreenArea> }> {
  const none = { marks: {}, taps: [], areas: {} };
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
  const record = { v: MOMENT_DETECTION, ...moved, ...(Object.keys(areas).length > 0 ? { areas } : {}) };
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
  return found;
}

/**
 * The captures with their dead time cut down to `maxStill` (see lib/timemap.ts). A capture
 * without an end frame is left whole: a beat longer than its action reaches back into the
 * recording instead of holding, and cuts would leave it too little footage.
 */
export function withCuts<T extends LoadedCapture>(captures: Record<string, T>, maxStill: number): Record<string, T> {
  return Object.fromEntries(
    Object.entries(captures).map(([id, c]) => [id, c.endFrame ? { ...c, cuts: cutsFor(c.stills, maxStill, { from: c.trimIn, to: c.trimOut }) } : c]),
  );
}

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
    if (!m || m.status !== "ok" || !m.video || !(m.video.width > 0 && m.video.height > 0) || !m.window || !existsSync(join(dir, m.file))) {
      missing.push(id);
      continue;
    }
    const endFrame = join(dir, "end.png");
    const file = join(dir, m.file);
    const analysis = await captureAnalysis(dir, file, m.cacheKey, { from: m.window.trimIn, to: m.window.trimOut });
    const scenario = config.demo.scenarios.find((s) => s.id === id);
    captures[id] = {
      file,
      width: m.video.width,
      height: m.video.height,
      trimIn: m.window.trimIn,
      trimOut: m.window.trimOut,
      ...(existsSync(endFrame) ? { endFrame } : {}),
      cacheKey: m.cacheKey,
      stills: analysis.stills,
      ...(await captureMarks(dir, file, scenario, analysis.changes, m.video)),
    };
  }
  return { captures, missing };
}

/** The concept with its marks in capture seconds, or the reasons it cannot be. */
export function resolveConcept(concept: Concept, captures: Record<string, LoadedCapture>): { concept: Concept; errors: string[] } {
  return resolveMoments(concept, (id) => captures[id]?.marks);
}

/**
 * What marks resolved to, and the taps the touch marks show, for cache keys: a moved mark or
 * a re-recorded take (same capture key, new events) re-renders.
 */
export function momentsKey(resolved: Concept, captures: Record<string, { taps?: Tap[] }>): unknown {
  const used = [...new Set(resolved.style.beats.map((b) => b.scenario).filter((x): x is string => !!x))];
  return {
    zooms: resolved.style.beats.map((b) => normalZooms(b.zooms ?? [])),
    sfx: resolved.audio?.sfx ?? [],
    ...(resolved.style.motion.touch === "ripple" ? { taps: used.map((id) => captures[id]?.taps ?? []) } : {}),
  };
}

/** Everything a sample is rendered from: change any of it and the sample renders again. */
export function sampleInputsHash(
  concept: Concept,
  captures: Record<string, { cacheKey: string; cuts?: unknown }>,
  extra: { seconds: number; brand: string; iconHash: string | null; musicHash: string | null; sfxHash: string; moments?: unknown },
): string {
  const used = concept.style.beats.map((b) => b.scenario).filter((x): x is string => !!x);
  return new Bun.CryptoHasher("sha256")
    .update(
      canonicalJson({
        v: COMPOSER_VERSION,
        hyperframes: VERSIONS.hyperframes,
        gsap: GSAP_SHA256,
        style: styleHash(concept.style),
        copy: concept.copy,
        audio: concept.audio ?? null,
        ...extra,
        captures: used.map((id) => (captures[id] ? [captures[id]?.cacheKey, captures[id]?.cuts ?? []] : null)),
      }),
    )
    .digest("hex");
}

async function fileHash(path: string | undefined): Promise<string | null> {
  if (!path) return null;
  return new Bun.CryptoHasher("sha256").update(await Bun.file(path).arrayBuffer()).digest("hex");
}

export async function sample(productionDir: string, options: { only?: string[]; force?: boolean } = {}) {
  const dir = resolve(productionDir);
  const checked = await check(dir);
  if (!checked.ok) return { ok: false, error: "concepts do not pass check; run concept.ts check", details: checked };
  const cfg = await loadConfig(join(dir, "..", "..", "app.yaml"));
  if (!cfg.config) return { ok: false, error: "app.yaml is not usable" };
  const config = cfg.config;
  const loaded = await loadConcepts(join(dir, "concepts.yaml"), config);
  if (!loaded.set) return { ok: false, error: "concepts.yaml did not load", details: loaded.errors };
  const unknown = (options.only ?? []).filter((id) => !loaded.set?.concepts.some((c) => c.id === id));
  if (unknown.length > 0) return { ok: false, error: `unknown concept(s): ${unknown.join(", ")}` };
  const concepts = loaded.set.concepts.filter((c) => !options.only?.length || options.only.includes(c.id));

  // Only the first demo beat's scenario is needed for a sample, but marks resolve for the
  // whole concept, so every scenario it names is loaded when there is a capture of it.
  const needed = concepts.map((c) => c.style.beats.find((b) => b.kind === "demo")?.scenario).filter((x): x is string => !!x);
  const named = concepts.flatMap((c) => [...c.style.beats.map((b) => b.scenario), ...(c.audio?.sfx ?? []).map((q) => q.scenario)]).filter((x): x is string => !!x);
  const { captures: loadedCaptures, missing: absent } = await loadCaptures(config, [...needed, ...named]);
  const missing = absent.filter((id) => needed.includes(id));
  if (missing.length > 0) return { ok: false, error: `no usable capture for: ${missing.join(", ")}; run capture.ts first` };

  const gsapFile = await ensureGsap();
  const seconds = config.production.sampleSeconds;
  const iconHash = await fileHash(config.app.icon);
  const state = await readState(dir);
  const results: Record<string, unknown>[] = [];

  for (const authored of concepts) {
    // The approval is bound to the concept as written (marks by name); rendering uses seconds.
    const hash = styleHash(authored.style);
    const resolved = resolveConcept(authored, loadedCaptures);
    if (resolved.errors.length > 0) {
      results.push({ id: authored.id, status: "failed", error: `marks: ${resolved.errors.join("; ")}` });
      continue;
    }
    const concept = resolved.concept;
    const timeline = sampleTimeline(concept.style.beats, seconds);
    const captures = withCuts(loadedCaptures, maxStillFor(concept.style.rhythm));
    const music = concept.audio?.music;
    let planned: Awaited<ReturnType<typeof planSfx>>;
    try {
      planned = await planSfx(concept.audio?.sfx ?? [], timeline, captures);
    } catch (e) {
      results.push({ id: concept.id, status: "failed", error: `sound effects: ${(e as Error).message}` });
      continue;
    }
    const warnings = [...planned.warnings, ...zoomWarnings(timeline, captures)];
    const inputs = sampleInputsHash(authored, captures, { seconds, brand: config.app.name, iconHash, musicHash: await fileHash(music), sfxHash: sfxHash(planned.events), moments: momentsKey(concept, captures) });
    const file = `samples/${concept.id}.mp4`;
    const sheet = `samples/${concept.id}.png`;
    const prev = state.samples[concept.id];
    if (!options.force && prev && prev.styleHash === hash && prev.inputsHash === inputs && existsSync(join(dir, file)) && existsSync(join(dir, sheet)) && existsSync(join(dir, "samples", concept.id, "index.html"))) {
      results.push({ id: concept.id, status: "cached", file, contactSheet: sheet, ...(warnings.length ? { warnings } : {}) });
      continue;
    }
    try {
      const projectDir = join(dir, "samples", concept.id);
      const total = compose({ concept, format: FORMATS.sample, timeline, captures, outDir: projectDir, gsapFile, brand: config.app.name, sfx: planned.events, ...(config.app.icon ? { icon: config.app.icon } : {}), ...(music ? { music } : {}) });
      const lintResult = await lint(projectDir);
      if (!lintResult.ok) throw new Error(`hyperframes lint found ${lintResult.errors} error(s):\n${lintResult.output}`);
      const renderSeconds = await render(projectDir, join(dir, file));
      const info = await probe(join(dir, file));
      if (info.width !== FORMATS.sample.width || info.height !== FORMATS.sample.height || Math.abs(info.duration - total) > 0.1) {
        throw new Error(`render is ${info.width}x${info.height}, ${info.duration}s; expected ${FORMATS.sample.width}x${FORMATS.sample.height}, ${total}s`);
      }
      await contactSheet(join(dir, file), join(dir, sheet), info.duration);
      state.samples[concept.id] = { file, contactSheet: sheet, styleHash: hash, renderedAt: new Date().toISOString(), renderSeconds, inputsHash: inputs };
      await writeState(dir, state);
      results.push({ id: concept.id, status: "ok", file, contactSheet: sheet, project: `samples/${concept.id}/`, renderSeconds, video: { width: info.width, height: info.height, duration: info.duration, fps: info.nominalFps }, lintWarnings: lintResult.warnings, ...(warnings.length ? { warnings } : {}) });
    } catch (e) {
      results.push({ id: concept.id, status: "failed", error: (e as Error).message });
    }
  }

  if (!state.approval && Object.keys(state.samples).length > 0) state.status = "SAMPLES_READY";
  await writeState(dir, state);
  return { ok: results.every((r) => r.status !== "failed"), samples: results, status: state.status, approval: state.approval };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const only: string[] = [];
  let force = false;
  let dir = "";
  let bad = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--concept" && args[i + 1]) only.push(args[++i] as string);
    else if (a === "--force") force = true;
    else if (!a.startsWith("--") && !dir) dir = a;
    else bad = true;
  }
  if (bad || !dir) {
    console.error(JSON.stringify({ error: "usage: sample.ts <production-dir> [--concept <id>]... [--force]" }));
    process.exit(2);
  }
  const r = await sample(dir, { only, force });
  await finish(r, r.ok ? 0 : 1);
}
