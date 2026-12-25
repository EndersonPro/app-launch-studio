/** Contact sheets and strips: stills of a video for people and agents to look at. */
import { existsSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "./run.ts";

/** A grid of `count` evenly spaced frames, for human review. */
export async function contactSheet(video: string, out: string, duration: number, count = 8, cols = 4, thumbWidth = 480, filter = ""): Promise<void> {
  const fps = count / Math.max(duration, 0.1);
  const rows = Math.ceil(count / cols);
  const partial = out.replace(/\.png$/, ".partial.png");
  rmSync(partial, { force: true });
  const r = await run(
    ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", video, "-vf", `fps=${fps.toFixed(4)},${filter ? `${filter},` : ""}scale=${thumbWidth}:-2,tile=${cols}x${rows}:padding=8:margin=8:color=0x888888`, "-frames:v", "1", partial],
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
