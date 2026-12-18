/**
 * HyperFrames lint and render, with the cleaned tool environment (no paid-provider keys,
 * telemetry off). The CLI version is pinned so every render of a production matches.
 */
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { run } from "./run.ts";
import { HYPERFRAMES_CMD } from "./versions.ts";

export interface LintResult {
  ok: boolean;
  errors: number;
  warnings: number;
  output: string;
}

export async function lint(projectDir: string): Promise<LintResult> {
  const r = await run([...HYPERFRAMES_CMD, "lint", projectDir], { timeoutMs: 300_000 });
  const output = `${r.stdout}\n${r.stderr}`;
  const summary = /(\d+)\s+error\(s\),\s+(\d+)\s+warning\(s\)/.exec(output) ?? /(\d+)\s+errors?,\s+(\d+)\s+warnings?/.exec(output);
  const errors = summary ? Number(summary[1]) : r.code === 0 ? 0 : 1;
  const warnings = summary ? Number(summary[2]) : 0;
  return { ok: r.code === 0 && errors === 0, errors, warnings, output: output.trim().slice(-3000) };
}

export interface RenderOptions {
  quality?: "draft" | "looks" | "delivery";
  fps?: number;
}

/** Megabytes HyperFrames may keep in its extracted-frame cache. */
export const FRAME_CACHE_MAX_MB = 1024;

/**
 * HyperFrames caches every frame it extracts from the recordings. By default that cache
 * lives in the OS temp dir and only evicts files older than an hour, so a day of renders
 * fills gigabytes (4.4 GB seen). Here it lives in the skill's own cache, capped.
 */
export function frameCacheEnv(cacheRoot = join(homedir(), ".cache", "app-launch-studio")): Record<string, string> {
  return { HYPERFRAMES_EXTRACT_CACHE_DIR: join(cacheRoot, "frames"), HYPERFRAMES_EXTRACT_CACHE_MAX_MB: String(FRAME_CACHE_MAX_MB) };
}

/** Renders `projectDir` to `out` (MP4). Returns wall-clock seconds. */
export async function render(projectDir: string, out: string, options: RenderOptions = {}): Promise<number> {
  mkdirSync(dirname(out), { recursive: true });
  const partial = out.replace(/\.mp4$/, ".partial.mp4");
  rmSync(partial, { force: true });
  const started = performance.now();
  const r = await run(
    [
      ...HYPERFRAMES_CMD,
      "render",
      projectDir,
      "-o",
      partial,
      "--quiet",
      "--video-frame-format",
      "png",
      "-q",
      options.quality ?? "looks",
      ...(options.fps ? ["-f", String(options.fps)] : []),
    ],
    { timeoutMs: 1_800_000, env: frameCacheEnv() },
  );
  const seconds = Math.round((performance.now() - started) / 10) / 100;
  if (r.code !== 0 || !existsSync(partial)) {
    rmSync(partial, { force: true });
    throw new Error(`hyperframes render failed (${r.timedOut ? "timed out" : `exit ${r.code}`}): ${`${r.stderr}\n${r.stdout}`.trim().slice(-1500)}`);
  }
  renameSync(partial, out);
  return seconds;
}

/** A grid of `count` evenly spaced frames, for human review. */
export async function contactSheet(video: string, out: string, duration: number, count = 8, cols = 4, thumbWidth = 480): Promise<void> {
  const fps = count / Math.max(duration, 0.1);
  const rows = Math.ceil(count / cols);
  const partial = out.replace(/\.png$/, ".partial.png");
  rmSync(partial, { force: true });
  const r = await run(
    ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", video, "-vf", `fps=${fps.toFixed(4)},scale=${thumbWidth}:-2,tile=${cols}x${rows}:padding=8:margin=8:color=0x888888`, "-frames:v", "1", partial],
    { timeoutMs: 120_000 },
  );
  if (r.code !== 0 || !existsSync(partial)) {
    rmSync(partial, { force: true });
    throw new Error(`contact sheet failed: ${r.stderr.trim()}`);
  }
  renameSync(partial, out);
}

/** The frames at `times` (seconds), side by side, in order: a strip for checking marks. */
export async function frameStrip(video: string, times: number[], out: string, thumbWidth = 220): Promise<void> {
  const work = mkdtempSync(join(tmpdir(), "als-strip-"));
  try {
    for (const [i, t] of times.entries()) {
      const r = await run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-ss", String(Math.max(0, t)), "-i", video, "-frames:v", "1", "-vf", `scale=${thumbWidth}:-2`, join(work, `f${String(i).padStart(3, "0")}.png`)], { timeoutMs: 60_000 });
      if (r.code !== 0) throw new Error(`frame at ${t}s: ${r.stderr.trim()}`);
    }
    const cols = Math.min(times.length, 8);
    const rows = Math.ceil(times.length / cols);
    const partial = out.replace(/\.png$/, ".partial.png");
    const r = await run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", join(work, "f%03d.png"), "-vf", `tile=${cols}x${rows}:padding=6:margin=6:color=0x888888`, "-frames:v", "1", partial], { timeoutMs: 120_000 });
    if (r.code !== 0 || !existsSync(partial)) throw new Error(`strip failed: ${r.stderr.trim()}`);
    renameSync(partial, out);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
