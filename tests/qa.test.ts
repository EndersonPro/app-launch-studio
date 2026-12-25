import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loudnessOf, parseIntervals, qa } from "../skills/app-launch-studio/scripts/lib/qa.ts";
import { contactSheet } from "../skills/app-launch-studio/scripts/lib/stills.ts";
import { run } from "../skills/app-launch-studio/scripts/lib/run.ts";

describe("qa parsing", () => {
  test("reads blackdetect and freezedetect output, including an open freeze", () => {
    const stderr = [
      "[blackdetect @ 0x1] black_start:0 black_end:0.2 black_duration:0.2",
      "[freezedetect @ 0x2] lavfi.freezedetect.freeze_start: 4.5",
      "[freezedetect @ 0x2] lavfi.freezedetect.freeze_duration: 1.2",
      "[freezedetect @ 0x2] lavfi.freezedetect.freeze_end: 5.7",
      "[freezedetect @ 0x2] lavfi.freezedetect.freeze_start: 9",
    ].join("\n");
    expect(parseIntervals(stderr, "black")).toEqual([{ start: 0, end: 0.2, duration: 0.2 }]);
    const frozen = parseIntervals(stderr, "freeze");
    expect(frozen[0]).toEqual({ start: 4.5, end: 5.7, duration: 1.2 });
    expect(frozen[1]?.start).toBe(9);
    expect(Number.isNaN(frozen[1]?.duration)).toBe(true);
  });
});

describe("qa on real files", () => {
  const work = mkdtempSync(join(tmpdir(), "als-qa-"));
  const make = async (name: string, picture: string, sound?: string) => {
    const out = join(work, name);
    const r = await run(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", `${picture}:s=64x64:r=30:d=1`, ...(sound ? ["-f", "lavfi", "-i", `${sound}:duration=1`] : []), "-pix_fmt", "yuv420p", "-c:v", "libx264", out]);
    expect(r.code).toBe(0);
    const report = await qa(out, { width: 64, height: 64, duration: 1, fps: 30, audio: true });
    return Object.fromEntries(report.checks.map((c) => [c.name, c.passed]));
  };

  test("sound must be there; a dark ground is not a missing picture, true black is", async () => {
    expect(await make("tone.mp4", "color=c=0x15120F", "sine=frequency=440")).toMatchObject({ audio: true, black: true });
    expect(await make("mute.mp4", "color=c=black")).toMatchObject({ audio: false, black: false });
    expect((await loudnessOf(join(work, "tone.mp4")))?.lufs).toBeLessThan(-5);
    expect(await loudnessOf(join(work, "mute.mp4"))).toBeNull();
    await contactSheet(join(work, "tone.mp4"), join(work, "sheet.png"), 1, 4, 2, 64);
    expect(existsSync(join(work, "sheet.png"))).toBe(true);
  });
});
