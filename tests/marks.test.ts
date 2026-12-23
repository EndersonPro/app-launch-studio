import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sceneKey } from "../skills/app-launch-studio/scripts/capture.ts";
import { parseConcepts } from "../skills/app-launch-studio/scripts/lib/concept.ts";
import { parseConfig } from "../skills/app-launch-studio/scripts/lib/config.ts";
import {
  alignSteps,
  captureMoments,
  globalOffset,
  markName,
  onsets,
  pointScale,
  resolveMoment,
  resolveMoments,
  seconds,
  type StepTiming,
  stepTimings,
} from "../skills/app-launch-studio/scripts/lib/marks.ts";
import { validate } from "../skills/app-launch-studio/scripts/lib/schema.ts";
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

  test("references resolve to seconds, with an offset; unknown names say which marks exist", () => {
    const marks = { send: { t: 14.3, how: "matched" as const, step: 4 }, "draft-ready": { t: 16, how: "matched" as const, step: 5 } };
    expect(resolveMoment(12, marks)).toBe(12);
    expect(resolveMoment("send", marks)).toBe(14.3);
    expect(resolveMoment("send+0.4", marks)).toBe(14.7);
    expect(resolveMoment("send-0.25", marks)).toBe(14.05);
    expect(resolveMoment("draft-ready-1", marks)).toBe(15);
    expect(resolveMoment("seal", marks)).toContain("marks: send, draft-ready");
    expect(resolveMoment("seal", {})).toContain("add mark: <name>");
    expect(markName("draft-ready+2")).toBe("draft-ready");
    expect(markName(3)).toBeNull();
    expect(() => seconds("send")).toThrow("not resolved");
  });

  test("a concept's zooms and cues resolve; order is checked once resolved", () => {
    type Ref = number | string;
    const concept: { style: { beats: { id: string; scenario: string; zooms: { at: Ref; until: Ref }[] }[] }; audio: { sfx: { kind: string; scenario?: string; beat?: string; at?: Ref; until?: Ref }[] } } = {
      style: { beats: [{ id: "demo", scenario: "cap", zooms: [{ at: "type-0.5", until: "send" }, { at: "send+0.5", until: 20 }] }] },
      audio: { sfx: [{ kind: "typing", scenario: "cap", at: "type", until: "send" }, { kind: "whoosh", beat: "demo" }] },
    };
    const marks = { type: { t: 10, how: "estimated" as const, step: 2 }, send: { t: 14, how: "matched" as const, step: 3 } };
    const r = resolveMoments(concept, () => marks);
    expect(r.errors).toEqual([]);
    expect(r.concept.style.beats[0]?.zooms).toEqual([{ at: 9.5, until: 14 }, { at: 14.5, until: 20 }]);
    expect(r.concept.audio.sfx[0]).toEqual({ kind: "typing", scenario: "cap", at: 10, until: 14 });
    expect(concept.style.beats[0]?.zooms[0]?.at).toBe("type-0.5"); // the authored concept is untouched
    const late = resolveMoments({ style: { beats: [{ id: "demo", scenario: "cap", zooms: [{ at: "send", until: "type" }] }] } }, () => marks);
    expect(late.errors.join()).toContain("is not after at");
    const unknown = resolveMoments(concept, () => ({})).errors;
    expect(unknown.join()).toContain('no mark "type"');
    expect(resolveMoments(concept, () => undefined).errors.join()).toContain('no capture of "cap" to find mark "type"');
    expect(unknown.join()).not.toContain("is not after"); // no noise next to an unknown mark
    expect(resolveMoment("constructor", marks)).toContain('no mark "constructor"');
  });

  test("a faster take trims a mark-based zoom to the next one's start; written seconds still error", () => {
    const marks = { seal: { t: 20, how: "matched" as const, step: 3 }, toast: { t: 20.5, how: "estimated" as const, step: 4 } };
    type Zoom = { at: number | string; until: number | string };
    const zooms = (...z: Zoom[]) => ({ style: { beats: [{ id: "demo", scenario: "cap", zooms: z }] } });
    const r = resolveMoments(zooms({ at: 18, until: "seal+0.8" }, { at: "toast-0.1", until: "toast+2" }), () => marks);
    expect(r.errors).toEqual([]);
    expect(r.concept.style.beats[0]?.zooms).toEqual([{ at: 18, until: 20.4 }, { at: 20.4, until: 22.5 }]);
    const fixed = resolveMoments(zooms({ at: 10, until: 15 }, { at: 14, until: 16 }), () => marks);
    expect(fixed.errors.join()).toContain("before zoom 1 ends");
    const swallowed = resolveMoments(zooms({ at: "toast", until: 25 }, { at: "seal", until: 22 }), () => marks);
    expect(swallowed.errors.join()).toContain("before zoom 1 ends"); // the next zoom starts before this one does
    const oneSided = resolveMoments(zooms({ at: 18, until: 21 }, { at: "toast", until: "toast+1" }, { at: 21.5, until: 23 }), () => marks);
    expect(oneSided.errors).toEqual([]); // only the next zoom's start is a mark
    expect(oneSided.concept.style.beats[0]?.zooms).toEqual([{ at: 18, until: 20.5 }, { at: 20.5, until: 21.5 }, { at: 21.5, until: 23 }]);
  });

  test("agent-device's tap report gives the point", () => {
    expect(tapPoint('Tapped @e12 (201, 310)\n')).toEqual({ x: 201, y: 310 });
    expect(tapPoint('Tapped @e7 "Añadir (2, 3)" (40.5, 700)')).toEqual({ x: 40.5, y: 700 });
    expect(tapPoint("ok")).toBeNull();
  });
});

describe("marks in app.yaml and concepts", () => {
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

  test("a concept may only name marks its scenario declares", () => {
    const path = root();
    const config = parseConfig(app(["escribe", "envia"]), path).config;
    if (!config) throw new Error("no config");
    const yaml = (at: string) => `schemaVersion: 1
concepts:
  - id: a
    name: a
    premise: p
    argument: a
    whyItFits: w
    audience: u
    risks: [r]
    style:
      structure: feature-first
      palette: { ground: "#ECEEEA", ink: "#15181C", accent: "#CC3621" }
      typography: { display: { family: S, file: /dev/null }, text: { family: S, file: /dev/null } }
      rhythm: calm
      composition: split
      deviceTreatment: framed
      motion: { device: none, camera: none, text: static }
      beats:
        - { id: demo, kind: demo, scenario: cap, seconds: 5, zooms: [{ at: ${at}, until: envia+1, scale: 2 }] }
        - { id: cta, kind: cta, seconds: 2 }
    copy: { headline: h, cta: c }
    audio:
      sfx:
        - { kind: tap, scenario: cap, at: ${at} }
`;
    expect(parseConcepts(yaml("escribe-0.5"), join(path, "..", "c.yaml"), config).errors).toEqual([]);
    const bad = parseConcepts(yaml("sella"), join(path, "..", "c.yaml"), config).errors.map((e) => `${e.path}: ${e.message}`).join("\n");
    expect(bad).toContain('zooms[0].at: "sella" is not a mark of cap (marks: escribe, envia)');
    expect(bad).toContain('sfx[0].at: "sella" is not a mark of cap');

    // An e2e test names its marks itself: any name is fine until it films, then only those.
    const e2e = { ...config, demo: { ...config.demo, scenarios: config.demo.scenarios.map((sc) => ({ ...sc, runner: "e2e" as const, scene: undefined as never })) } };
    const messages = () => parseConcepts(yaml("sella"), join(path, "..", "c.yaml"), e2e).errors.map((e) => e.message).join("\n");
    expect(messages()).toBe("");
    mkdirSync(join(e2e.configDir, "captures", "cap"), { recursive: true });
    writeFileSync(join(e2e.configDir, "captures", "cap", "e2e.json"), JSON.stringify({ v: 1, steps: [{ action: "tap", mark: "envia" }], areas: {} }));
    expect(messages()).toContain('"sella" is not a mark of cap (marks: envia)');
    expect(parseConcepts(yaml('"1,5"'), join(path, "..", "c.yaml"), config).errors.map((e) => e.message).join()).toContain("expected seconds or a mark");
  });

  test("the moment schema takes seconds or a mark", () => {
    const spec = { kind: "moment", min: 0, max: 10, pattern: "^[a-z]+$" } as const;
    expect(validate(spec, 3).issues).toEqual([]);
    expect(validate(spec, "send").issues).toEqual([]);
    expect(validate(spec, 11).issues[0]?.message).toContain("<= 10");
    expect(validate(spec, true).issues[0]?.message).toContain("expected seconds or a mark");
  });
});
