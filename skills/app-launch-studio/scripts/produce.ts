#!/usr/bin/env bun
/**
 * produce: renders the approved concept as the full launch film, horizontal and vertical,
 * and runs technical QA on each.
 *
 *   bun scripts/produce.ts <production-dir> [--format landscape|portrait|social]... [--force]
 *
 * Gate: state.json must hold an approval whose concept hash matches the concept's current
 * style block. Copy, music and CTA can change freely after approval: they re-render the
 * exports but never require a new approval or a recapture. produce never captures; it
 * reads captures/<scenario>/ as they are.
 *
 * Output in the production dir: exports/<concept>-<format>.mp4, exports/<format>/ (the
 * editable HyperFrames project), quality/<format>.json and .png (contact sheet), and
 * QUALITY.md. Exit 0 when every format of the approved concept has a passing export,
 * 1 otherwise, 2 on bad arguments.
 */
import { existsSync, mkdirSync, renameSync } from "node:fs";
import { join, resolve } from "node:path";
import { check } from "./concept.ts";
import { canonicalJson, type Concept, loadConcepts, styleHash, totalSeconds } from "./lib/concept.ts";
import { loadConfig } from "./lib/config.ts";
import { compose, ensureGsap, FORMATS, fullTimeline, GSAP_SHA256, maxStillFor, socialTimeline, type TimedBeat, zoomWarnings } from "./lib/compose.ts";
import type { SfxEvent } from "./lib/sfx.ts";
import { finish } from "./lib/output.ts";
import { qa, type QaReport } from "./lib/qa.ts";
import { contactSheet, lint, render } from "./lib/render.ts";
import { planSfx, sfxHash } from "./lib/sfx.ts";
import { type Approval, type ExportRecord, type ProductionState, readState, writeState } from "./lib/state.ts";
import { VERSIONS } from "./lib/versions.ts";
import { COMPOSER_VERSION, type LoadedCapture, loadCaptures, momentsKey, QA_VERSION, resolveConcept, withCuts } from "./sample.ts";

interface Plan {
  timeline: TimedBeat[];
  captures: Record<string, LoadedCapture>;
  sfx: SfxEvent[];
  duration: number;
  closingHold: number;
  parts: Parameters<typeof exportInputsHash>[2];
}

const FPS = 30;
type FormatName = "landscape" | "portrait" | "social";

async function sha256(path: string): Promise<string> {
  const h = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(path).stream()) h.update(chunk);
  return h.digest("hex");
}

/** Hash of the copy and audio: what may change after approval without a new one. */
export function copyHash(concept: Concept): string {
  return new Bun.CryptoHasher("sha256").update(canonicalJson({ copy: concept.copy, audio: concept.audio ?? null })).digest("hex");
}

export function exportInputsHash(
  concept: Concept,
  format: string,
  parts: { captures: (string | null)[]; brand: string; iconHash: string | null; musicHash: string | null; sfxHash: string; cut: unknown; moments?: unknown },
): string {
  return new Bun.CryptoHasher("sha256")
    .update(canonicalJson({ v: COMPOSER_VERSION, qa: QA_VERSION, hyperframes: VERSIONS.hyperframes, gsap: GSAP_SHA256, style: styleHash(concept.style), copy: copyHash(concept), format, ...parts }))
    .digest("hex");
}

/** The formats to render: the concept's own, narrowed by app.yaml and by --format. */
export function selectFormats(conceptFormats: FormatName[], configFormats: FormatName[], requested: FormatName[]): { formats: FormatName[]; refused: FormatName[] } {
  const allowed = conceptFormats.filter((f) => configFormats.includes(f));
  if (requested.length === 0) return { formats: allowed, refused: [] };
  return { formats: requested.filter((f) => allowed.includes(f)), refused: requested.filter((f) => !allowed.includes(f)) };
}

/** Exports that belong to the approval (same concept style). Anything else is dropped. */
export function currentExports(state: ProductionState, approval: Approval): ExportRecord[] {
  return state.exports.filter((e) => e.styleHash === approval.conceptHash && e.file.includes(`/${approval.conceptId}-`));
}

export async function produce(productionDir: string, options: { formats?: FormatName[]; force?: boolean } = {}) {
  const dir = resolve(productionDir);
  const checked = await check(dir);
  if (!checked.ok) return { ok: false, error: "concepts do not pass check; run concept.ts check", details: checked };
  let state = await readState(dir);
  if (!state.approval) {
    const revoked = "approvalRevoked" in checked ? ` (${String(checked.approvalRevoked)})` : "";
    return { ok: false, error: `no approved concept${revoked}. Render samples, show them to the owner and record their choice with concept.ts approve.` };
  }
  const approval = state.approval;
  const cfg = await loadConfig(join(dir, "..", "..", "app.yaml"));
  if (!cfg.config) return { ok: false, error: "app.yaml is not usable" };
  const config = cfg.config;
  const loaded = await loadConcepts(join(dir, "concepts.yaml"), config);
  const authored = loaded.set?.concepts.find((c) => c.id === approval.conceptId);
  if (!authored) return { ok: false, error: `approved concept "${approval.conceptId}" is not in concepts.yaml` };
  // check() already revokes a stale approval; this is a second line of defence.
  if (styleHash(authored.style) !== approval.conceptHash) {
    return { ok: false, error: `the style of "${authored.id}" changed after approval; it needs a new sample and approval` };
  }

  const expected = selectFormats(authored.formats, config.production.formats, []).formats;
  const { formats: wanted, refused } = selectFormats(authored.formats, config.production.formats, options.formats ?? []);
  if (refused.length > 0) return { ok: false, error: `format(s) not in the approved concept or app.yaml: ${refused.join(", ")}` };
  if (wanted.length === 0) return { ok: false, error: "no format to render: check concept.formats and production.formats" };

  const scenarios = [...new Set(authored.style.beats.map((b) => b.scenario).filter((x): x is string => !!x))];
  const { captures: loadedCaptures, missing } = await loadCaptures(config, scenarios);
  if (missing.length > 0) return { ok: false, error: `no usable capture for: ${missing.join(", ")}; run capture.ts first` };
  // Marks to capture seconds; approval and copy hashes stay on the concept as written.
  const resolved = resolveConcept(authored, loadedCaptures);
  if (resolved.errors.length > 0) return { ok: false, error: `marks: ${resolved.errors.join("; ")}` };
  const concept = resolved.concept;
  // Content hashes, so a replaced recording or end frame is noticed even with the same manifest.
  const captureHashes: (string | null)[] = [];
  for (const id of scenarios) {
    const c = loadedCaptures[id];
    captureHashes.push(c ? `${c.cacheKey}:${await sha256(c.file)}:${c.endFrame ? await sha256(c.endFrame) : "-"}` : null);
  }
  const music = concept.audio?.music;
  const baseParts = {
    captures: captureHashes,
    brand: config.app.name,
    iconHash: config.app.icon ? await sha256(config.app.icon) : null,
    musicHash: music ? await sha256(music) : null,
    moments: momentsKey(concept, loadedCaptures),
  };
  const gsapFile = await ensureGsap();
  // The full film (landscape, portrait) and the social cut differ in timeline and in how much
  // dead time they cut; everything downstream (sounds, zooms, QA) follows the plan per format.
  const plans: Partial<Record<FormatName, Plan>> = {};
  const warnings: string[] = [];
  for (const formatName of wanted) {
    const social = formatName === "social";
    let timeline: TimedBeat[];
    try {
      timeline = social ? socialTimeline(concept.style.beats, config.production.socialSeconds) : fullTimeline(concept.style.beats);
    } catch (e) {
      return { ok: false, error: `${formatName}: ${(e as Error).message}` };
    }
    const captures = withCuts(loadedCaptures, maxStillFor(concept.style.rhythm, social));
    let planned: Awaited<ReturnType<typeof planSfx>>;
    try {
      planned = await planSfx(concept.audio?.sfx ?? [], timeline, captures);
    } catch (e) {
      return { ok: false, error: `sound effects: ${(e as Error).message}` };
    }
    for (const w of [...planned.warnings, ...zoomWarnings(timeline, captures)]) warnings.push(`${formatName}: ${w}`);
    const length = timeline.reduce((t, b) => Math.max(t, b.start + b.duration), 0);
    if (social && length > config.production.socialSeconds + 0.05) warnings.push(`social: the cut runs ${Math.round(length * 10) / 10}s, over socialSeconds (${config.production.socialSeconds}s): hook, CTA and at least 2.5 s per demo beat do not fit`);
    const last = timeline.at(-1);
    plans[formatName] = {
      timeline,
      captures,
      sfx: planned.events,
      duration: Math.round(timeline.reduce((t, b) => Math.max(t, b.start + b.duration), 0) * 1000) / 1000,
      closingHold: last?.beat.kind === "cta" ? last.duration : 0,
      parts: {
        ...baseParts,
        sfxHash: sfxHash(planned.events),
        cut: { timeline: timeline.map((t) => [t.beat.id, t.duration]), cuts: Object.fromEntries(Object.entries(captures).map(([id, c]) => [id, c.cuts ?? []])) },
      },
    };
  }
  mkdirSync(join(dir, "exports"), { recursive: true });
  mkdirSync(join(dir, "quality"), { recursive: true });

  /** Re-reads state before each write, so an approval changed meanwhile is never overwritten. */
  const save = async (mutate: (s: ProductionState) => void) => {
    const fresh = await readState(dir);
    if (fresh.approval?.conceptHash !== approval.conceptHash || fresh.approval.conceptId !== approval.conceptId) {
      throw new Error("the approval changed while producing; stopped without writing. Run produce again.");
    }
    mutate(fresh);
    await writeState(dir, fresh);
    state = fresh;
  };

  await save((s) => {
    s.exports = currentExports(s, approval);
    s.status = "PRODUCING";
  });
  const results: Record<string, unknown>[] = [];

  for (const formatName of wanted) {
    const format = FORMATS[formatName];
    const file = `exports/${concept.id}-${formatName}.mp4`;
    const plan = plans[formatName] as Plan;
    const { timeline, captures, sfx, closingHold } = plan;
    const expectedDuration = plan.duration;
    const inputs = exportInputsHash(authored, formatName, plan.parts);
    const prev = state.exports.find((e) => e.format === formatName);
    if (!options.force && prev?.inputsHash === inputs && prev.qa?.passed && existsSync(join(dir, prev.file)) && existsSync(join(dir, prev.qa.report)) && prev.fileHash === (await sha256(join(dir, prev.file)))) {
      results.push({ format: formatName, status: "cached", file: prev.file, qa: prev.qa });
      continue;
    }
    try {
      const projectDir = join(dir, "exports", formatName);
      compose({ concept, format, timeline, captures, outDir: projectDir, gsapFile, brand: config.app.name, sfx, ...(config.app.icon ? { icon: config.app.icon } : {}), ...(music ? { music } : {}) });
      const lintResult = await lint(projectDir);
      if (!lintResult.ok) throw new Error(`hyperframes lint found ${lintResult.errors} error(s):\n${lintResult.output}`);
      const renderSeconds = await render(projectDir, join(dir, file), { quality: "delivery", fps: FPS });
      const report = await qa(join(dir, file), { width: format.width, height: format.height, duration: expectedDuration, fps: FPS, closingHold, ground: concept.style.palette.ground, ...(music ? { audio: "music" as const } : sfx.length > 0 ? { audio: "effects" as const } : {}) });
      const reportPath = `quality/${formatName}.json`;
      const tmp = join(dir, `${reportPath}.tmp`);
      await Bun.write(tmp, `${JSON.stringify(report, null, 2)}\n`);
      renameSync(tmp, join(dir, reportPath));
      await contactSheet(join(dir, file), join(dir, "quality", `${formatName}.png`), report.video.duration, 12, 6, formatName === "landscape" ? 400 : 240);
      const record: ExportRecord = {
        format: formatName,
        file,
        styleHash: approval.conceptHash,
        copyHash: copyHash(authored),
        renderedAt: new Date().toISOString(),
        renderSeconds,
        qa: { passed: report.passed, report: reportPath },
        inputsHash: inputs,
        fileHash: await sha256(join(dir, file)),
      };
      await save((s) => {
        s.exports = [...s.exports.filter((e) => e.format !== formatName), record];
      });
      results.push({ format: formatName, status: report.passed ? "ok" : "failed-qa", file, renderSeconds, project: `exports/${formatName}/`, qa: report.checks, lintWarnings: lintResult.warnings });
    } catch (e) {
      const message = (e as Error).message;
      if (message.startsWith("the approval changed")) return { ok: false, error: message };
      // A failed render must not leave an older record claiming this format passed.
      await save((s) => {
        s.exports = s.exports.filter((e) => e.format !== formatName);
      });
      results.push({ format: formatName, status: "failed", error: message });
    }
  }

  // Done only when every format of the approved concept has a passing export, not just this run's.
  const complete = expected.every((f) => state.exports.some((e) => e.format === f && e.qa?.passed));
  const anyFailed = results.some((r) => r.status === "failed" || r.status === "failed-qa");
  await save((s) => {
    s.status = anyFailed ? "FAILED" : complete ? "QUALITY_REVIEW" : "PRODUCING";
  });
  try {
    await writeQualityMd(dir, concept, currentExports(state, approval));
  } catch (e) {
    results.push({ status: "warning", error: `QUALITY.md not written: ${(e as Error).message}` });
  }
  const missingFormats = expected.filter((f) => !state.exports.some((e) => e.format === f && e.qa?.passed));
  return { ok: !anyFailed && complete, concept: concept.id, approval, exports: results, status: state.status, ...(missingFormats.length ? { missingFormats } : {}), ...(warnings.length ? { warnings } : {}) };
}

async function writeQualityMd(dir: string, concept: Concept, exports: ExportRecord[]): Promise<void> {
  const lines = [
    `# Quality report: ${concept.name} (${concept.id})`,
    "",
    "Automatic checks: ffprobe (resolution, duration, constant frame rate, H.264), blackdetect, freezedetect, and audio when music or sound effects are set.",
    "**Creative quality and privacy are NOT verified automatically**: a person must review the contact sheets and the videos.",
    "",
  ];
  for (const e of exports) {
    let report: QaReport | undefined;
    try {
      report = (await Bun.file(join(dir, e.qa?.report ?? "")).json()) as QaReport;
    } catch {
      report = undefined;
    }
    lines.push(`## ${e.format}: ${e.qa?.passed ? "passed" : "FAILED"}`, "", `- File: \`${e.file}\` (rendered ${e.renderedAt}, ${e.renderSeconds}s)`, `- Contact sheet: \`quality/${e.format}.png\``);
    for (const c of report?.checks ?? []) lines.push(`- ${c.passed ? "✓" : "✗"} ${c.name}: ${c.detail}`);
    lines.push("");
  }
  lines.push(
    "## Human checklist",
    "",
    "- [ ] Hook, benefit and CTA read in time on a phone screen",
    "- [ ] Each callout matches what the UI shows at that moment",
    "- [ ] Brand colours, type and naming are right; no claim beyond PRODUCT.md",
    "- [ ] The real UI shows what the copy says; the build shown is the one users get",
    "- [ ] No personal or production data, tokens or notifications in any frame (seed data only)",
    "- [ ] Device language and keyboard match the video's language",
    "- [ ] Nothing cut off by safe areas in the vertical version",
    "",
  );
  const tmp = join(dir, "QUALITY.md.tmp");
  await Bun.write(tmp, lines.join("\n"));
  renameSync(tmp, join(dir, "QUALITY.md"));
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const formats: FormatName[] = [];
  let force = false;
  let dir = "";
  let bad = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    const next = args[i + 1];
    if (a === "--format" && (next === "landscape" || next === "portrait" || next === "social")) {
      formats.push(next);
      i++;
    } else if (a === "--force") force = true;
    else if (!a.startsWith("--") && !dir) dir = a;
    else bad = true;
  }
  if (bad || !dir) {
    console.error(JSON.stringify({ error: "usage: produce.ts <production-dir> [--format landscape|portrait|social]... [--force]" }));
    process.exit(2);
  }
  const r = await produce(dir, { formats, force });
  await finish(r, r.ok ? 0 : 1);
}
