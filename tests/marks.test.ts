import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sceneKey } from "../skills/app-launch-studio/scripts/capture.ts";
import { parseConfig } from "../skills/app-launch-studio/scripts/lib/config.ts";
import {
  alignSteps,
  captureMoments,
  globalOffset,
  onsets,
  pointScale,
  type StepTiming,
  stepTimings,
} from "../skills/app-launch-studio/scripts/lib/marks.ts";
import { tapPoint } from "../skills/app-launch-studio/scripts/lib/scene.ts";

/** A touch answered `lag` seconds later by a short burst of changes, in video time. */
const burst = (t: number, n = 4) => Array.from({ length: n }, (_, i) => Math.round((t + i * 0.03) * 1000) / 1000);
const step = (index: number, action: string, start: number, end = start + 0.3, ok = true): StepTiming => ({ index, action, start, end, ok });

describe("onsets", () => {
  test("a change is an onset when the screen was still before it", () => {
    expect(onsets([1, 1.05, 1.1, 2, 2.05, 2.5])).toEqual([1, 2, 2.5]);
  });
});

describe("stepTimings", () => {
  test("reads step starts, ends and touch points from events.json", () => {
    const events = [
      { t: 2.69, event: "step.start", detail: "1 tap label=\"Abrir\"" },
      { t: 3, event: "step.point", detail: "1 201,310" },
      { t: 3, event: "step.end", detail: "1 ok" },
      { t: 3, event: "step.start", detail: "2 pause 700 ms" },
      { t: 3.7, event: "step.end", detail: "2 ok" },
      { t: 3.7, event: "step.start", detail: "3 wait id=\"x\"" },
      { t: 9, event: "step.end", detail: "3 failed (exit 1), optional" },
    ];
    expect(stepTimings(events, ["tap", "pause", "wait"])).toEqual([
      { index: 1, action: "tap", start: 2.69, end: 3, ok: true, point: { x: 201, y: 310 } },
      { index: 2, action: "pause", start: 3, end: 3.7, ok: true },
      { index: 3, action: "wait", start: 3.7, end: 9, ok: false },
    ]);
  });
});

describe("alignSteps", () => {
  test("a steady take: every touch lands on the change it caused (Pear Music, measured)", () => {
    // Wall-clock starts from events.json and the onsets found in the recording.
    const starts = [2.69, 3.7, 5.02, 6.31, 7.52, 8.85, 10.15];
    const answers = [1.6, 2.62, 3.81, 5.2, 6.43, 7.75, 9.01];
    const steps = starts.flatMap((s, i) => [step(2 * i + 1, "tap", s), step(2 * i + 2, "pause", s + 0.3, s + 1)]);
    const changes = answers.flatMap((a) => burst(a));
    const moments = alignSteps(steps, changes, -1.69);
    expect(moments.filter((m) => m.action === "tap").map((m) => [m.t, m.how])).toEqual(answers.map((a) => [a, "matched"]));
    // A pause is placed by its neighbours' offset, in order.
    expect(moments[1]?.how).toBe("estimated");
    expect(moments[1]?.t).toBeGreaterThanOrEqual(1.6);
  });

  test("an offset that would land touches in the middle of typing loses to one after a still screen", () => {
    // Typing (changes every 0.05 s) until 14.2, then nothing until a tap's answer at 16.
    const typing = Array.from({ length: 80 }, (_, i) => Math.round((10 + i * 0.05) * 100) / 100);
    const changes = [...typing, ...burst(16), ...burst(17.2), ...burst(18.4)];
    const steps = [step(1, "type", 12.4, 16.6), step(2, "tap", 17.05), step(3, "tap", 18.3), step(4, "tap", 19.5)];
    const m = alignSteps(steps, changes, 0);
    expect(m.slice(1).map((x) => x.t)).toEqual([16, 17.2, 18.4]);
  });

  test("a dropped-frame gap does not shift every touch onto the next one's change (a real take)", () => {
    // Typing, the draft at 17.885, then no frames until the confirm at 19.758. Matching each
    // touch one change late scores well too, but then the send's answer comes after the wait
    // for the draft returned: that offset loses.
    const take = JSON.parse(readFileSync(join(import.meta.dir, "fixtures", "gap-take.json"), "utf8")) as { steps: [number, string, number, number][]; changes: number[] };
    const steps = take.steps.map(([i, a, s, e]) => step(i, a, s, e));
    const m = alignSteps(steps, take.changes, -2.16);
    expect(m.filter((x) => x.action === "tap").map((x) => x.t)).toEqual([17.885, 19.758, 20.648]);
  });

  test("a wait is pinned to what appeared, before it returned", () => {
    const changes = [...burst(2), ...burst(4.1), ...burst(6)];
    const steps = [step(1, "tap", 3), step(2, "wait", 3.3, 5.6), step(3, "tap", 7)];
    const m = alignSteps(steps, changes, 0);
    expect(m.map((x) => [x.t, x.how])).toEqual([
      [2, "matched"],
      [4.1, "matched"],
      [6, "matched"],
    ]);
  });

  test("a wait never takes the answer of the touch right after it", () => {
    const changes = [...burst(2), ...burst(4.1), ...burst(4.9)];
    const steps = [step(1, "tap", 3), step(2, "wait", 3.3, 5.5), step(3, "tap", 5.9)];
    expect(alignSteps(steps, changes, 0).map((x) => x.t)).toEqual([2, 4.1, 4.9]);
  });

  test("the offset never puts the scene before the video starts, nor runs ahead of the wall clock", () => {
    // An earlier lone change (a Maestro setup tap at 0.5) must not pull the offset to -10.
    const changes = [...burst(0.5), ...burst(3), ...burst(4)];
    const steps = [step(1, "maestro", 1, 3.2), step(2, "tap", 4.1), step(3, "tap", 5.1)];
    expect(globalOffset(steps, changes)).toBeGreaterThanOrEqual(-1.5);
    expect(alignSteps(steps, changes, 0).map((m) => m.t)).toEqual([2.1, 3, 4]);
  });

  test("without a touch to pin the take, steps are shifted by the fallback offset", () => {
    const m = alignSteps([step(1, "maestro", 3, 8), step(2, "pause", 8, 9)], [1, 2, 3], -2);
    expect(m.map((x) => [x.t, x.how])).toEqual([
      [6, "estimated"],
      [6, "estimated"],
    ]);
  });
});

describe("marks and taps", () => {
  test("named marks, and tap points as fractions of the recording", () => {
    const moments = [
      { index: 1, action: "tapAt", t: 1.6, how: "matched" as const, point: { x: 201, y: 310 } },
      { index: 2, action: "pause", t: 1.9, how: "estimated" as const },
      { index: 3, action: "tap", t: 2.6, how: "matched" as const },
    ];
    const out = captureMoments(moments, ["oscuro", undefined, "menta"], { width: 1206, height: 2622 });
    expect(out.marks).toEqual({ oscuro: { t: 1.6, how: "matched", step: 1 }, menta: { t: 2.6, how: "matched", step: 3 } });
    expect(out.taps).toEqual([{ t: 1.6, x: 0.5, y: 0.355 }, { t: 2.6 }]);
    // A failed (optional) tap touched nothing: no tap, no touch mark.
    expect(captureMoments([{ ...(moments[0] as (typeof moments)[0]), ok: false }], [undefined], { width: 1206, height: 2622 }).taps).toEqual([]);
  });

  test("device points per pixel: 3x iPhones, 2x small iPhones and iPads", () => {
    expect(pointScale(1206, 2622)).toBe(3);
    expect(pointScale(750, 1334)).toBe(2); // iPhone SE: 16:9, 375 points wide
    expect(pointScale(640, 1136)).toBe(2);
    expect(pointScale(2064, 2752)).toBe(2);
    expect(pointScale(1242, 2208)).toBe(3); // iPhone 8 Plus: 16:9 at 3x
  });

  test("agent-device's tap report gives the point", () => {
    expect(tapPoint('Tapped @e12 (201, 310)\n')).toEqual({ x: 201, y: 310 });
    expect(tapPoint('Tapped @e7 "Añadir (2, 3)" (40.5, 700)')).toEqual({ x: 40.5, y: 700 });
    expect(tapPoint("ok")).toBeNull();
  });
});

describe("marks in app.yaml", () => {
  const app = (marks: string[]) => `schemaVersion: 1
app: { name: T }
demo:
  ios: { bundleId: dev.t.app }
  scenarios:
    - id: cap
      description: d
      benefit: b
      runner: scene
      steps:
        - { type: hola${marks[0] ? `, mark: ${marks[0]}` : ""} }
        - { tap: 'id="send"'${marks[1] ? `, mark: ${marks[1]}` : ""} }
`;
  const root = () => {
    const dir = mkdtempSync(join(tmpdir(), "als-marks-"));
    return join(dir, ".app-launch", "app.yaml");
  };

  test("a step names its moment; names are unique and unambiguous", () => {
    const path = root();
    const ok = parseConfig(app(["escribe", "envia"]), path);
    expect(ok.errors).toEqual([]);
    expect(ok.config?.demo.scenarios[0]?.scene?.steps.map((s) => s.mark)).toEqual(["escribe", "envia"]);
    expect(parseConfig(app(["envia", "envia"]), path).errors.map((e) => e.message).join()).toContain('duplicate mark "envia"');
    // send-2 would read as "send minus 2 seconds".
    expect(parseConfig(app(["send-2", "x"]), path).errors.map((e) => e.path).join()).toContain("mark");
  });

  test("marks never change the capture key", () => {
    const path = root();
    const a = parseConfig(app([]), path).config?.demo.scenarios[0]?.scene;
    const b = parseConfig(app(["escribe", "envia"]), path).config?.demo.scenarios[0]?.scene;
    if (!a || !b) throw new Error("did not parse");
    expect(JSON.stringify(sceneKey(b, "/x"))).toBe(JSON.stringify(sceneKey(a, "/x")));
  });
});
