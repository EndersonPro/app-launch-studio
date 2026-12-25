import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { e2eFileHashes } from "../skills/app-launch-studio/scripts/capture.ts";
import { parseConfig } from "../skills/app-launch-studio/scripts/lib/config.ts";
import { actionOf, readRun } from "../skills/app-launch-studio/scripts/lib/e2e.ts";
import { redactConfig } from "../skills/app-launch-studio/scripts/config.ts";
import { extractFrame } from "../skills/app-launch-studio/scripts/lib/media.ts";
import { captureMarks } from "../skills/app-launch-studio/scripts/lib/captures.ts";

/** A real run of e2e 0.26.1 on an iPhone 17 Pro simulator, cut down to a few steps. */
const real = () => Bun.file(join(import.meta.dir, "fixtures", "e2e-report.json")).json();

let clock = 0;
type S = { api: string; label?: string; parent?: number; status?: string; ms?: number };
function report(steps: S[], over: { status?: string; error?: string; artifacts?: unknown[] } = {}) {
  clock = Date.parse("2026-01-01T00:00:00Z");
  const all: S[] = [{ api: "app.startRecording" }, ...steps, { api: "app.stopRecording" }];
  const list = all.map((s, index) => {
    const startedAt = new Date(clock).toISOString();
    if (s.api !== "test.step" || /^film hold/.test(s.label ?? "")) clock += s.ms ?? 100;
    return { id: `s${index}`, index, kind: "x", api: s.api, label: s.label ?? "", status: s.status ?? "passed", startedAt, durationMs: s.ms ?? 100, ...(s.parent === undefined ? {} : { parent: s.parent }) };
  });
  const artifacts = over.artifacts ?? [{ kind: "video", path: "t/attempt-1/recordings/001-film.mp4", startedAt: "2026-01-01T00:00:00.100Z", producer: { kind: "step", stepId: `s${all.length - 1}` } }];
  return { run: { results: [{ testId: "t", attempts: [{ status: over.status ?? "passed", ...(over.error ? { error: { message: over.error } } : {}), steps: list, artifacts }] }] } };
}

describe("readRun", () => {
  test("reads the filmed part of a real run: actions, marks, areas, not the off-camera steps", async () => {
    const run = readRun(await real());
    expect(run.recording).toEndWith("attempt-1/recordings/001-film.mp4");
    expect(run.steps.steps).toEqual([
      { action: "pause" },
      { action: "tap", mark: "acentos" },
      { action: "wait" },
      { action: "pause" },
      { action: "tap", mark: "elige-indigo" },
      { action: "tap", mark: "elige-menta" },
      { action: "wait" },
      { action: "pause" },
      { action: "pause" },
    ]);
    expect(run.steps.areas.indigo).toEqual({ x: 207, y: 504, width: 83.5, height: 102 });
    // Times count from the recording request.
    expect(run.events.slice(0, 4)).toEqual([
      { t: 0, event: "record.requested" },
      { t: 1, event: "record.ready" },
      { t: 1, event: "step.start", detail: "1 pause" },
      { t: 2, event: "step.end", detail: "1 ok" },
    ]);
    expect(run.events.find((e) => e.detail === "2 tap")?.t).toBeCloseTo(2, 1);
  });

  test("taps get their point from the label, or from the touch log when it lists the same taps", () => {
    const steps = [{ api: "locator.tap", label: 'getByLabel("Send")' }, { api: "screen.tapAt", label: "(201, 310)" }];
    const points = (r: ReturnType<typeof readRun>) => r.events.filter((e) => e.event === "step.point").map((e) => e.detail);
    expect(points(readRun(report(steps)))).toEqual(["2 201,310"]);
    const log = (n: number) => ({ events: Array.from({ length: n }, (_, i) => ({ kind: "tap", x: i + 1, y: 5 })) });
    expect(points(readRun(report(steps), log(2)))).toEqual(["1 1,5", "2 201,310"]);
    expect(points(readRun(report(steps), log(3)))).toEqual(["2 201,310"]);
    // A percentage is not a point.
    expect(points(readRun(report([{ api: "screen.tapAt", label: "(50%, 85%)" }])))).toEqual([]);
  });

  test("a mark names the first thing done inside it, however deep, and typing e2e does not list", () => {
    const run = readRun(report([
      { api: "test.step", label: "film mark send" },
      { api: "test.step", label: "tap send", parent: 1 },
      { api: "expect.toBeVisible", parent: 2 },
      { api: "screen.tapAt", label: "(1, 2)", parent: 2 },
      { api: "test.step", label: "film mark write" },
    ]));
    expect(run.steps.steps).toEqual([{ action: "wait", mark: "send" }, { action: "tap" }, { action: "type", mark: "write" }]);
  });

  test("a failed optional step keeps no mark and is not ok", () => {
    const run = readRun(report([{ api: "test.step", label: "film mark a" }, { api: "locator.waitFor", parent: 1, status: "failed" }, { api: "locator.tap", parent: 1 }]));
    expect(run.steps.steps).toEqual([{ action: "wait" }, { action: "tap", mark: "a" }]);
    expect(run.events.find((e) => e.event === "step.end")?.detail).toBe("1 failed (failed)");
  });

  test("says why a run cannot be used", () => {
    const why = (r: unknown) => {
      try {
        readRun(r);
      } catch (e) {
        return (e as Error).message;
      }
      return "";
    };
    expect(why({})).toContain("no results");
    expect(why({ run: { results: [], errors: [{ message: "device is owned" }] } })).toBe("device is owned");
    expect(why(report([], { status: "failed", error: "no Save button" }))).toContain("no Save button");
    expect(why(report([], { artifacts: [] }))).toContain("0 recordings");
    expect(why(report([{ api: "test.step", label: "film mark a" }, { api: "test.step", label: "film mark a" }]))).toContain("twice");
    expect(why(report([{ api: "test.step", label: "film area Bad 1 2 3 4" }]))).toContain("not a name");
    expect(why(report([{ api: "test.step", label: "film area a 1 2 3 4" }, { api: "test.step", label: "film area a 1 2 3 4" }]))).toContain("measured twice");
    expect(why(report([{ api: "test.step", label: "film mark a" }, { api: "locator.tap", parent: 1, status: "failed" }]))).toContain("names no moment");
    const two = report([]);
    two.run.results.push(...report([]).run.results);
    expect(why(two)).toContain("2 tests ran");
  });

  test("knows what each e2e call is", () => {
    expect(["locator.tap", "screen.tapAt", "locator.fill", "expect.toBeHidden", "locator.waitFor", "screen.swipe", "device.setAppearance", "locator.boundingBox"].map((a) => actionOf(a, ""))).toEqual(["tap", "tap", "type", "wait", "wait", "scroll", null, null]);
  });
});

test("the frame of a still screen is the one showing, not the next", async () => {
  const dir = mkdtempSync(join(tmpdir(), "als-shown-"));
  // Two frames: red at 0 s, blue at 1.4 s, nothing between, like the simulator's recorder.
  const file = join(dir, "v.mp4");
  const made = Bun.spawnSync(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=red:s=64x64:r=10:d=0.1", "-f", "lavfi", "-i", "color=blue:s=64x64:r=10:d=0.5", "-filter_complex", "[1]setpts=PTS+1.4/TB[b];[0][b]concat=n=2:v=1:a=0,setpts='if(eq(N,0),0,1.4/TB+(N-1)*0.1/TB)'", "-fps_mode", "vfr", file]);
  expect(made.exitCode).toBe(0);
  const out = join(dir, "f.png");
  const color = async (t: number) => {
    await extractFrame(file, t, out);
    const px = Bun.spawnSync(["ffmpeg", "-v", "error", "-i", out, "-vf", "scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]).stdout;
    return (px[0] as number) > (px[2] as number) ? "red" : "blue";
  };
  expect([await color(0.4), await color(1.3), await color(1.45)]).toEqual(["red", "red", "blue"]);
});

describe("runner: e2e", () => {
  const app = () => {
    const dir = mkdtempSync(join(tmpdir(), "als-e2e-"));
    mkdirSync(join(dir, "e2e", "tests"), { recursive: true });
    writeFileSync(join(dir, "e2e", "tests", "a.e2e.ts"), "a");
    return dir;
  };
  const parse = (dir: string, fields: string) =>
    parseConfig(`schemaVersion: 1\napp: { name: T, root: . }\ndemo:\n  ios: { bundleId: dev.t.app }\n  scenarios:\n    - { id: s, description: d, benefit: b, ${fields} }\n`, join(dir, "app.yaml"));

  test("lives in the e2e folder next to app.yaml unless cwd says otherwise", () => {
    const dir = app();
    expect(parse(dir, "runner: e2e, test: tests/a.e2e.ts").config?.demo.scenarios[0]?.e2e).toEqual({ cwd: join(dir, "e2e"), test: "tests/a.e2e.ts", target: "ios", timeoutSeconds: 300, env: {} });
  });

  test("literal env values are never printed", () => {
    const config = parse(app(), "runner: e2e, test: tests/a.e2e.ts, env: { DEMO_USER: literal-123 }").config;
    expect(JSON.stringify(redactConfig(config as NonNullable<typeof config>))).not.toContain("literal-123");
  });

  test("rejects what does not fit", () => {
    const dir = app();
    const errors = (fields: string) => parse(dir, fields).errors.map((e) => `${e.path} ${e.message}`).join("\n");
    expect(errors("runner: e2e")).toContain("test is required");
    expect(errors("runner: e2e, test: tests/none.e2e.ts")).toContain("not a test file");
    expect(errors("runner: e2e, test: ../app.yaml")).toContain("inside the e2e project");
    expect(errors("runner: e2e, test: tests/a.e2e.ts, cwd: nope")).toContain("no e2e project");
    expect(errors("runner: e2e, test: tests/a.e2e.ts, verify: { selector: x }")).toContain("use expect");
    expect(errors("runner: command, command: [ls], test: tests/a.e2e.ts")).toContain("only applies to runner e2e");
  });

  test("the test and its helpers change the capture; other tests, results and packages do not", async () => {
    const dir = join(app(), "e2e");
    const spec = { cwd: dir, test: "tests/a.e2e.ts", target: "ios", timeoutSeconds: 1, env: {} };
    const put = (path: string, text: string) => {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      writeFileSync(join(dir, path), text);
    };
    put("film.ts", "1");
    const before = await e2eFileHashes(spec);
    expect(Object.keys(before)).toEqual(["film.ts", "tests/a.e2e.ts"]);
    put("tests/b.e2e.ts", "b");
    put("node_modules/e2e/index.js", "x");
    put(".e2e/report.json", "{}");
    expect(await e2eFileHashes(spec)).toEqual(before);
    put("seed.yaml", "s");
    expect(await e2eFileHashes(spec)).not.toEqual(before);
    put("film.ts", "2");
    expect(await e2eFileHashes(spec)).not.toEqual(before);
  });

  test("marks, taps and areas come out in recording time and fractions", async () => {
    const dir = app();
    const scenario = parse(dir, "runner: e2e, test: tests/a.e2e.ts").config?.demo.scenarios[0];
    const run = readRun(await real());
    writeFileSync(join(dir, "events.json"), JSON.stringify(run.events));
    writeFileSync(join(dir, "e2e.json"), JSON.stringify(run.steps));
    // The recording's clock runs 0.4 s ahead; the screen answers each tap.
    const changes = run.events.filter((e) => e.event === "step.start" && / tap$/.test(e.detail ?? "")).map((e) => e.t - 0.4);
    const found = await captureMarks(dir, join(dir, "none.mp4"), scenario, changes, { width: 1206, height: 2622 });
    expect(Object.keys(found.marks)).toEqual(["acentos", "elige-indigo", "elige-menta"]);
    expect(found.marks.acentos).toMatchObject({ how: "matched" });
    expect(found.marks.acentos?.t).toBeCloseTo(changes[0] as number, 2);
    expect(found.areas.indigo).toEqual({ x0: 0.5149, y0: 0.5767, x1: 0.7226, y1: 0.6934 });
  });
});
