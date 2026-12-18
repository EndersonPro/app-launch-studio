/**
 * Integration: a composed project passes the real `hyperframes lint` (pinned CLI, cached by
 * npx) for every composition and device treatment, in both delivery formats.
 * Run with `bun run test:integration`.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compose, FORMATS, fullTimeline } from "../../skills/app-launch-studio/scripts/lib/compose.ts";
import { lint } from "../../skills/app-launch-studio/scripts/lib/render.ts";
import { run } from "../../skills/app-launch-studio/scripts/lib/run.ts";
import { makeConcept } from "../helpers/fixtures.ts";

const hasTools = Bun.which("ffmpeg") !== null && Bun.which("npx") !== null;

describe.skipIf(!hasTools)("composed projects pass hyperframes lint", () => {
  const work = mkdtempSync(join(tmpdir(), "als-compose-lint-"));
  const video = join(work, "clip.mp4");
  const gsap = join(work, "gsap.min.js");

  test("lint: 0 errors, 0 warnings", async () => {
    const r = await run(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=402x874:r=30:d=4", "-pix_fmt", "yuv420p", "-g", "30", video]);
    expect(r.code).toBe(0);
    const endFrame = join(work, "end.png");
    expect((await run(["ffmpeg", "-loglevel", "error", "-y", "-sseof", "-0.1", "-i", video, "-frames:v", "1", endFrame])).code).toBe(0);
    writeFileSync(gsap, "/* stub: lint does not run the timeline */ window.gsap = { timeline: () => ({}) };");
    const cap = { file: video, width: 402, height: 874, trimIn: 0, trimOut: 4, endFrame };
    // s1 has dead time cut: its beat plays as several clips of the same file, back to back.
    const captures = { s1: { ...cap, cuts: [{ from: 1.2, to: 1.8 }, { from: 2.6, to: 3.1 }], taps: [{ t: 0.8, x: 0.5, y: 0.6 }, { t: 2.2, x: 0.3, y: 0.8 }] }, s2: cap };
    const cases = [
      { composition: "split", deviceTreatment: "framed", format: FORMATS.landscape },
      { composition: "centered", deviceTreatment: "cropped-focus", format: FORMATS.portrait },
      { composition: "stacked", deviceTreatment: "full-bleed", format: FORMATS.landscape },
    ] as const;
    for (const c of cases) {
      const out = join(work, `${c.composition}-${c.format.name}`);
      // Zooms on the demo beat, touch marks and a sound track, so the stage, copy fades, touches and audio are linted too.
      const zoomed = makeConcept().style.beats.map((b) => (b.id === "demo" ? { ...b, zooms: [{ at: 0.5, until: 2.5, scale: 2, x: 0.5, y: 0.6 }] } : b));
      compose({ concept: makeConcept({ composition: c.composition, deviceTreatment: c.deviceTreatment, beats: zoomed, motion: { device: "device-reveal", camera: "push-in", text: "kinetic-text", touch: "ripple" } }), format: c.format, timeline: fullTimeline(zoomed), captures, outDir: out, gsapFile: gsap, brand: "Brand", sfx: [{ kind: "tap", time: 4, variant: 0, gain: 0.6 }] });
      const result = await lint(out);
      expect(readFileSync(join(out, "index.html"), "utf8")).toContain('id="b1-v2"');
      expect({ case: `${c.composition}/${c.deviceTreatment}/${c.format.name}`, errors: result.errors, warnings: result.warnings }).toEqual({ case: `${c.composition}/${c.deviceTreatment}/${c.format.name}`, errors: 0, warnings: 0 });
    }
  }, 180_000);
});
