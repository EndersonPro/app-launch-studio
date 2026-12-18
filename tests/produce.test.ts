import { describe, expect, test } from "bun:test";
import { copyHash, currentExports, produce, selectFormats } from "../skills/app-launch-studio/scripts/produce.ts";
import { emptyState } from "../skills/app-launch-studio/scripts/lib/state.ts";
import { parseIntervals } from "../skills/app-launch-studio/scripts/lib/qa.ts";
import { readState, writeState } from "../skills/app-launch-studio/scripts/lib/state.ts";
import { makeConcept, productionFixture } from "./helpers/fixtures.ts";

describe("produce gate", () => {
  test("refuses without an approval", async () => {
    const { dir } = productionFixture();
    const r = await produce(dir);
    expect(r.ok).toBe(false);
    expect(r.error).toContain("no approved concept");
  });

  test("refuses when the approval does not match the current style, and says why", async () => {
    const { dir } = productionFixture();
    const state = await readState(dir);
    state.approval = { conceptId: "a", conceptHash: "stale-hash", approvedAt: "t", by: "owner" };
    await writeState(dir, state);
    const r = await produce(dir);
    expect(r.ok).toBe(false);
    expect(r.error).toContain('the style block of "a" changed after approval');
  });

  test("with a valid approval but no captures, asks for capture instead of recapturing", async () => {
    const { dir } = productionFixture();
    const checked = (await (await import("../skills/app-launch-studio/scripts/concept.ts")).check(dir)) as { concepts: { id: string; styleHash: string }[] };
    const state = await readState(dir);
    state.approval = { conceptId: "a", conceptHash: checked.concepts[0]?.styleHash as string, approvedAt: "t", by: "owner" };
    await writeState(dir, state);
    const r = await produce(dir);
    expect(r.error).toContain("no usable capture for: home; run capture.ts first");
  });
});

describe("copyHash", () => {
  test("changes with copy and audio only", () => {
    const a = makeConcept();
    expect(copyHash(makeConcept())).toBe(copyHash(a));
    expect(copyHash(makeConcept({}, { cta: "Otra" }))).not.toBe(copyHash(a));
    expect(copyHash(makeConcept({ rhythm: "brisk" }))).toBe(copyHash(a));
  });
});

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

describe("formats and exports", () => {
  test("selectFormats narrows to the concept and app.yaml, and refuses others", () => {
    expect(selectFormats(["landscape", "portrait"], ["landscape", "portrait"], [])).toEqual({ formats: ["landscape", "portrait"], refused: [] });
    expect(selectFormats(["landscape"], ["landscape", "portrait"], ["portrait"])).toEqual({ formats: [], refused: ["portrait"] });
    expect(selectFormats(["landscape", "portrait"], ["portrait"], [])).toEqual({ formats: ["portrait"], refused: [] });
  });

  test("currentExports keeps only exports of the approved concept style", () => {
    const s = emptyState("/tmp/p");
    const rec = (file: string, styleHash: string) => ({ format: "landscape" as const, file, styleHash, copyHash: "c", renderedAt: "t", renderSeconds: 1 });
    s.exports = [rec("exports/a-landscape.mp4", "h1"), rec("exports/b-landscape.mp4", "h1"), rec("exports/a-landscape.mp4", "old")];
    expect(currentExports(s, { conceptId: "a", conceptHash: "h1", approvedAt: "t", by: "o" }).map((e) => e.file + e.styleHash)).toEqual(["exports/a-landscape.mp4h1"]);
  });

  test("a format outside the approved concept is refused before rendering", async () => {
    const { dir } = productionFixture();
    const checked = (await (await import("../skills/app-launch-studio/scripts/concept.ts")).check(dir)) as { concepts: { id: string; styleHash: string }[] };
    const state = await readState(dir);
    state.approval = { conceptId: "a", conceptHash: checked.concepts[0]?.styleHash as string, approvedAt: "t", by: "owner" };
    await writeState(dir, state);
    const yaml = await Bun.file(`${dir}/concepts.yaml`).text();
    await Bun.write(`${dir}/concepts.yaml`, yaml.replace("    risks: [r]\n", "    risks: [r]\n    formats: [landscape]\n"));
    const r = await produce(dir, { formats: ["portrait"] });
    expect(r.error).toContain("format(s) not in the approved concept or app.yaml: portrait");
  });
});

describe("black threshold", () => {
  test("drops below a dark brand ground, keeps the default otherwise", async () => {
    const { blackThreshold } = await import("../skills/app-launch-studio/scripts/lib/qa.ts");
    expect(blackThreshold()).toBe(0.1);
    expect(blackThreshold("#ECEEEA")).toBe(0.1);
    expect(blackThreshold("#15120F")).toBe(0.043);
    expect(blackThreshold("#000000")).toBe(0.02);
  });
});

describe("withCuts", () => {
  test("cuts dead time only from captures that have an end frame to hold", async () => {
    const { withCuts } = await import("../skills/app-launch-studio/scripts/sample.ts");
    const base = { file: "v.mp4", width: 1, height: 2, trimIn: 0, trimOut: 10, cacheKey: "k", stills: [{ from: 2, to: 6 }], marks: {}, taps: [] };
    const out = withCuts<typeof base & { endFrame?: string; cuts?: { from: number; to: number }[] }>({ a: { ...base, endFrame: "end.png" }, b: base }, 1);
    expect(out.a?.cuts).toEqual([{ from: 2.5, to: 5.5 }]);
    expect(out.b?.cuts).toBeUndefined();
  });
});


describe("frame cache", () => {
  test("HyperFrames' frame cache lives in the skill cache, capped", async () => {
    const { frameCacheEnv, FRAME_CACHE_MAX_MB } = await import("../skills/app-launch-studio/scripts/lib/render.ts");
    expect(frameCacheEnv("/c")).toEqual({ HYPERFRAMES_EXTRACT_CACHE_DIR: "/c/frames", HYPERFRAMES_EXTRACT_CACHE_MAX_MB: String(FRAME_CACHE_MAX_MB) });
  });
});
