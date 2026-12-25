/**
 * Integration tests: real ffmpeg/ffprobe, a fake simctl recorder, real processes.
 * Run with `bun run test:integration` (not part of the fast unit suite).
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { capture, type CaptureDeps, type CaptureEvent, type CaptureManifest, parseArgs } from "../../skills/app-launch-studio/scripts/capture.ts";
import { type Recorder, type SimDevice, simctlRecorder } from "../../skills/app-launch-studio/scripts/lib/device.ts";
import { probe } from "../../skills/app-launch-studio/scripts/lib/media.ts";
import { run } from "../../skills/app-launch-studio/scripts/lib/run.ts";

const hasFfmpeg = Bun.which("ffmpeg") !== null && Bun.which("ffprobe") !== null;
const work = mkdtempSync(join(tmpdir(), "als-capture-"));
/** 3 s clip: black, then 1 s of motion, then black again. */
const fixture = join(work, "fixture.mp4");
const fakeXcrun = join(work, "fake-xcrun");
const marker = `als-fakerec-${process.pid}`;

beforeAll(async () => {
  if (!hasFfmpeg) return;
  const r = await run([
    "ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=120x240:r=30:d=3",
    "-vf", "drawbox=x=0:y=0:w=iw:h=ih:color=black:t=fill:enable='lt(t,1)+gte(t,2)'", "-pix_fmt", "yuv420p", fixture,
  ]);
  if (r.code !== 0) throw new Error(r.stderr);
  // Behaves like `xcrun simctl io <udid> recordVideo ... <out>`: announces itself, finalizes on SIGINT.
  writeFileSync(
    fakeXcrun,
    `#!/bin/sh\nfor last; do :; done\nout="$last"\ntrap 'cp "${fixture}" "$out"; exit 0' INT\necho "Recording started" >&2\nexec -a ${marker} sh -c 'trap "exit 0" INT; while :; do sleep 0.05; done' &\nwait $!\nwhile :; do sleep 0.05; done\n`,
  );
  chmodSync(fakeXcrun, 0o755);
});

const device: SimDevice = { udid: "FAKE-UDID", name: "iPhone Test", state: "Booted", runtime: "iOS-26-0" };

function project(scenarioYaml: string, extra = "") {
  const root = mkdtempSync(join(tmpdir(), "als-cap-app-"));
  mkdirSync(join(root, ".app-launch"));
  const configPath = join(root, ".app-launch", "app.yaml");
  writeFileSync(
    configPath,
    `schemaVersion: 1\napp: { name: Test }\ndemo:\n  ios: { bundleId: dev.test.app, device: FAKE-UDID }\n${extra}  scenarios:\n${scenarioYaml}`,
  );
  return { root, configPath, captures: join(root, ".app-launch", "captures") };
}

const deps = (overrides: Partial<CaptureDeps> = {}): CaptureDeps => ({
  listDevices: async () => [device],
  recorder: () => simctlRecorder(device.udid, "hevc", [fakeXcrun]),
  verifier: () => undefined,
  deviceLocale: async () => "(es-CO) | es_CO | (es_419@sw=QWERTY-Spanish)",
  ...overrides,
});

const quick = (cmd: string, extra = "") =>
  `    - { id: demo, description: d, benefit: b, runner: command, command: [sh, -c, "${cmd}"], leadInSeconds: 0.2, holdSeconds: 0.2${extra} }\n`;

describe.skipIf(!hasFfmpeg)("capture with a fake simctl recorder", () => {
  test("records, probes, finds the action window and writes the manifest", async () => {
    const { configPath, captures } = project(quick("sleep 0.3"));
    const summary = await capture({ configPath }, deps());
    expect(summary).toMatchObject({ ok: true, results: [{ id: "demo", status: "ok" }] });
    const dir = join(captures, "demo");
    for (const f of ["raw.mp4", "start.png", "end.png", "manifest.json", "events.json"]) expect(existsSync(join(dir, f))).toBe(true);
    const manifest = (await Bun.file(join(dir, "manifest.json")).json()) as CaptureManifest;
    expect(manifest.device?.locale).toBe("(es-CO) | es_CO | (es_419@sw=QWERTY-Spanish)");
    expect(manifest).toMatchObject({ status: "ok", runner: "command", recorder: "simctl", command: { exitCode: 0, timedOut: false } });
    expect(manifest.video?.duration).toBeCloseTo(3, 1);
    expect(manifest.window?.firstChange).toBeGreaterThan(0.9);
    expect(manifest.window?.lastChange).toBeLessThan(2.1);
    expect(manifest.window?.trimIn).toBeCloseTo((manifest.window?.firstChange ?? 0) - 0.2, 2);
    const events = (await Bun.file(join(dir, "events.json")).json()) as CaptureEvent[];
    expect(events.map((e) => e.event)).toEqual(["record.requested", "record.ready", "command.start", "command.end", "record.stop_requested", "record.stopped"]);
    expect((await run(["pgrep", "-f", marker])).stdout.trim()).toBe("");
  });

  test("reset and the scenario command learn the simulator's UDID", async () => {
    const { configPath, root } = project(quick("echo $SIMULATOR_UDID > scenario.txt"), '  reset: { command: [sh, -c, "echo $SIMULATOR_UDID > reset.txt"] }\n');
    expect((await capture({ configPath }, deps())).ok).toBe(true);
    expect(readFileSync(join(root, "reset.txt"), "utf8").trim()).toBe("FAKE-UDID");
    expect(readFileSync(join(root, "scenario.txt"), "utf8").trim()).toBe("FAKE-UDID");
  });

  test("reuses a capture whose inputs did not change, and --force records again", async () => {
    const { configPath } = project(quick("true"));
    expect((await capture({ configPath }, deps())).results[0]?.status).toBe("ok");
    expect((await capture({ configPath }, deps())).results[0]?.status).toBe("cached");
    expect((await capture({ configPath, force: true }, deps())).results[0]?.status).toBe("ok");
  });

  test("a scenario that times out fails, stops the recorder and leaves no processes", async () => {
    const { configPath, captures } = project(quick(`exec -a ${marker}-cmd sleep 30`, ", timeoutSeconds: 1"));
    const started = performance.now();
    const summary = await capture({ configPath }, deps());
    expect(performance.now() - started).toBeLessThan(8000);
    expect(summary.ok).toBe(false);
    expect(summary.results[0]).toMatchObject({ status: "failed" });
    expect(summary.results[0]?.error).toContain("timed out");
    expect(existsSync(join(captures, "demo", "raw.mp4"))).toBe(false);
    const manifest = (await Bun.file(join(captures, "demo", "manifest.json")).json()) as CaptureManifest;
    expect(manifest.command).toMatchObject({ timedOut: true, exitCode: null });
    expect((await run(["pgrep", "-f", marker])).stdout.trim()).toBe("");
  });

  test("editing a file the command names (a Maestro flow) invalidates the capture", async () => {
    const { configPath, root } = project("    - { id: demo, description: d, benefit: b, runner: command, command: [sh, flow.sh], cwd: .., leadInSeconds: 0.1, holdSeconds: 0.1 }\n");
    writeFileSync(join(root, "flow.sh"), "true\n");
    expect((await capture({ configPath }, deps())).results[0]?.status).toBe("ok");
    expect((await capture({ configPath }, deps())).results[0]?.status).toBe("cached");
    writeFileSync(join(root, "flow.sh"), "true # edited\n");
    expect((await capture({ configPath }, deps())).results[0]?.status).toBe("ok");
  });

  test("a recorder that dies mid-recording fails the scenario", async () => {
    const dying = join(work, "dying-xcrun");
    writeFileSync(dying, "#!/bin/sh\necho 'Recording started' >&2\nsleep 0.2\necho 'disk full' >&2\nexit 7\n");
    chmodSync(dying, 0o755);
    const { configPath } = project(quick("sleep 0.5"));
    const summary = await capture({ configPath }, deps({ recorder: () => simctlRecorder(device.udid, "hevc", [dying]) }));
    expect(summary.results[0]?.status).toBe("failed");
    expect(summary.results[0]?.error).toContain("ended on its own with exit 7");
  });

  test("an unusable recording fails and is never served from cache", async () => {
    const junk = join(work, "junk-xcrun");
    writeFileSync(junk, `#!/bin/sh\nfor last; do :; done\ntrap 'echo not-a-video > "$last"; exit 0' INT\necho "Recording started" >&2\nwhile :; do sleep 0.05; done\n`);
    chmodSync(junk, 0o755);
    const { configPath, captures } = project(quick("true"));
    const d = deps({ recorder: () => simctlRecorder(device.udid, "hevc", [junk]) });
    expect((await capture({ configPath }, d)).results[0]?.error).toContain("the recording is not usable");
    expect((await capture({ configPath }, d)).results[0]?.status).toBe("failed");
    expect(existsSync(join(captures, "demo", "raw.mp4"))).toBe(false);
  });

  test("verify: not visible fails the capture, unknown keeps it", async () => {
    const verifier = (visible: boolean | undefined): Recorder => ({ kind: "agent-device", start: async () => {}, stop: async () => {}, isVisible: async () => visible });
    const { configPath } = project(quick("true", ', verify: { selector: "id=done" }'));
    const failed = await capture({ configPath, force: true }, deps({ verifier: () => verifier(false) }));
    expect(failed.results[0]?.error).toContain("end state not reached: id=done");
    const unknown = await capture({ configPath, force: true }, deps({ verifier: () => verifier(undefined) }));
    expect(unknown.results[0]?.status).toBe("ok");
  });

  test("a failing reset stops before recording", async () => {
    const { configPath, captures } = project(quick("true"), "  reset: { command: [sh, -c, \"echo nope >&2; exit 3\"] }\n");
    const summary = await capture({ configPath }, deps());
    expect(summary.results[0]?.error).toContain("reset exited with 3: nope");
    const events = (await Bun.file(join(captures, "demo", "events.json")).json()) as CaptureEvent[];
    expect(events.map((e) => e.event)).toEqual(["reset.start", "reset.end"]);
  });

  test("a missing ${VAR} stops before recording", async () => {
    const { configPath } = project(quick("true", ', env: { TOKEN: "${ALS_TEST_UNSET_VAR}" }'));
    const summary = await capture({ configPath }, deps());
    expect(summary.results[0]?.error).toContain("missing ALS_TEST_UNSET_VAR");
  });

  test("an import scenario needs no device and keeps the file as is", async () => {
    const { configPath, captures, root } = project("    - { id: intro, description: d, benefit: b, runner: import, file: ../clip.mp4 }\n");
    writeFileSync(join(root, "clip.mp4"), await Bun.file(fixture).bytes());
    const summary = await capture({ configPath }, deps({ listDevices: async () => { throw new Error("should not be called"); } }));
    expect(summary).toMatchObject({ ok: true, results: [{ id: "intro", status: "ok" }] });
    const original = await probe(fixture);
    const copied = await probe(join(captures, "intro", "raw.mp4"));
    expect(copied.sizeBytes).toBe(original.sizeBytes);
  });

  test("a recording inside the folder a capture rewrites is refused, not deleted", async () => {
    const { configPath, captures } = project("    - { id: demo, description: d, benefit: b, runner: import, file: Captures/demo/raw.mp4 }\n");
    mkdirSync(join(captures, "demo"), { recursive: true });
    writeFileSync(join(captures, "demo", "raw.mp4"), readFileSync(fixture));
    const summary = await capture({ configPath }, deps());
    expect(summary.results[0]).toMatchObject({ status: "failed" });
    expect(summary.results[0]?.error).toContain("move the recording somewhere else");
    expect(existsSync(join(captures, "demo", "raw.mp4"))).toBe(true);
  });

  test("a simulator that is off is booted; an app without scenarios says what to do", async () => {
    const { configPath } = project(quick("true"));
    const booted: string[] = [];
    const off = { listDevices: async () => [{ ...device, state: "Shutdown" }] };
    expect((await capture({ configPath }, deps({ ...off, boot: async (d) => void booted.push(d.udid) }))).ok).toBe(true);
    expect(booted).toEqual(["FAKE-UDID"]);
    expect((await capture({ configPath: project("").configPath.replace("app.yaml", "none.yaml") }, deps())).error).toContain("init.ts");
    const empty = project("");
    writeFileSync(empty.configPath, readFileSync(empty.configPath, "utf8").replace("scenarios:", "scenarios: []"));
    expect((await capture({ configPath: empty.configPath }, deps())).error).toContain("no scenarios yet");
  });

  test("arguments of a command never reach events.json", async () => {
    const { configPath, captures } = project(quick("true hunter2"));
    expect((await capture({ configPath }, deps())).ok).toBe(true);
    const events = readFileSync(join(captures, "demo", "events.json"), "utf8");
    expect(events).toContain("sh (2 args)");
    expect(events).not.toContain("hunter2");
  });

  test("interrupted, it stops what a daemon is recording and leaves no partial file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "als-int-"));
    const log = join(dir, "calls.log");
    const ad = join(dir, "agent-device");
    writeFileSync(ad, `#!/bin/sh\necho "$*" >> "${log}"\ncase "$*" in *"record start"*) echo partial > "$3";; esac\nexit 0\n`);
    chmodSync(ad, 0o755);
    const lib = join(import.meta.dir, "../../skills/app-launch-studio/scripts");
    const { configPath, captures } = project(quick("sleep 30"));
    writeFileSync(join(dir, "main.ts"), `import { capture } from "${lib}/capture.ts";\nimport { agentDeviceRecorder } from "${lib}/lib/device.ts";\nawait capture({ configPath: ${JSON.stringify(configPath)} }, { listDevices: async () => [${JSON.stringify(device)}], recorder: () => agentDeviceRecorder([${JSON.stringify(ad)}], "FAKE-UDID", "dev.test.app"), verifier: () => undefined });\n`);
    const proc = Bun.spawn(["bun", join(dir, "main.ts")], { stdout: "ignore", stderr: "ignore" });
    const partial = join(captures, "demo", "raw.partial.mp4");
    for (let i = 0; i < 100 && !existsSync(partial); i++) await Bun.sleep(50);
    expect(existsSync(partial)).toBe(true);
    await Bun.sleep(300);
    proc.kill("SIGINT");
    expect(await proc.exited).toBe(130);
    expect(readFileSync(log, "utf8")).toContain("record stop");
    expect(existsSync(partial)).toBe(false);
  });

  test("interrupted during reset, nothing new starts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "als-int2-"));
    const lib = join(import.meta.dir, "../../skills/app-launch-studio/scripts");
    const { configPath, root } = project(quick("touch ran.txt"), '  reset: { command: [sh, -c, "touch resetting.txt; sleep 1"] }\n');
    writeFileSync(join(dir, "main.ts"), `import { capture } from "${lib}/capture.ts";\nimport { onInterrupt } from "${lib}/lib/run.ts";\nimport { writeFileSync } from "node:fs";\nonInterrupt(() => Bun.sleep(2500));\nawait capture({ configPath: ${JSON.stringify(configPath)} }, { listDevices: async () => [${JSON.stringify(device)}], recorder: () => ({ kind: "simctl", start: async () => writeFileSync(${JSON.stringify(join(root, "recording.txt"))}, ""), stop: async () => {} }), verifier: () => undefined });\n`);
    const proc = Bun.spawn(["bun", join(dir, "main.ts")], { stdout: "ignore", stderr: "ignore" });
    for (let i = 0; i < 100 && !existsSync(join(root, "resetting.txt")); i++) await Bun.sleep(50);
    proc.kill("SIGINT");
    expect(await proc.exited).toBe(130);
    expect(existsSync(join(root, "recording.txt"))).toBe(false);
    expect(existsSync(join(root, "ran.txt"))).toBe(false);
  });

  test("a recorder that never starts fails the scenario with its output", async () => {
    const broken = join(work, "broken-xcrun");
    writeFileSync(broken, "#!/bin/sh\necho 'device not booted' >&2\nexit 1\n");
    chmodSync(broken, 0o755);
    const { configPath } = project(quick("true"));
    const summary = await capture({ configPath }, deps({ recorder: () => simctlRecorder(device.udid, "hevc", [broken]) }));
    expect(summary.results[0]?.error).toContain("device not booted");
  });
});

describe("capture arguments and selection", () => {
  test("rejects unknown scenarios and invalid configs before touching a device", async () => {
    const { configPath } = project(quick("true"));
    const called = { list: false };
    const d = deps({ listDevices: async () => ((called.list = true), [device]) });
    expect((await capture({ configPath, only: ["nope"] }, d)).error).toContain("unknown scenario(s): nope");
    writeFileSync(configPath, "schemaVersion: 1\n");
    expect((await capture({ configPath }, d)).error).toStartWith("invalid config");
    expect(called.list).toBe(false);
  });

  test("parseArgs", () => {
    expect(parseArgs(["app", "--scenario", "a", "--scenario", "b", "--force"])).toEqual({ target: "app", only: ["a", "b"], force: true, install: false, build: false, repeat: false });
    expect(parseArgs(["app", "--build", "--repeat"])).toMatchObject({ build: true, repeat: true });
    expect(() => parseArgs([])).toThrow("give the app root");
    expect(() => parseArgs(["a", "--bogus"])).toThrow("unknown option");
  });
});

describe.skipIf(!hasFfmpeg)("scene scenarios", () => {
  /** An agent-device stand-in: logs its arguments, fails a press on id="missing". */
  function fakeAgentDevice() {
    const dir = mkdtempSync(join(tmpdir(), "als-fake-ad-"));
    const bin = join(dir, "agent-device");
    const log = join(dir, "calls.log");
    writeFileSync(bin, `#!/bin/sh\nprintf '%s|' "$@" >> "${log}"\necho >> "${log}"\ncase "$*" in *'id="missing"'*) echo "Selector did not match" >&2; exit 1;; *press*) echo "Tapped @e3 (120, 640)";; esac\nexit 0\n`);
    chmodSync(bin, 0o755);
    return { bin, log };
  }
  /** project() puts `extra` inside demo; capture is top level, so it goes after the scenarios. */
  const sceneProject = (steps: string, agentDevice: string) => {
    const p = project(sceneYaml(steps));
    writeFileSync(p.configPath, `${readFileSync(p.configPath, "utf8")}capture: { agentDevice: ${agentDevice} }\n`);
    return p;
  };
  const sceneYamlWith = (steps: string, extra: string) => `    - id: demo\n      description: d\n      benefit: b\n      runner: scene\n      leadInSeconds: 0.2\n      holdSeconds: 0.2\n${extra}      steps:\n${steps}`;
  const sceneYaml = (steps: string) => `    - id: demo\n      description: d\n      benefit: b\n      runner: scene\n      leadInSeconds: 0.2\n      holdSeconds: 0.2\n      steps:\n${steps}`;

  test("runs the steps through agent-device while recording and marks each in events.json", async () => {
    const ad = fakeAgentDevice();
    const { configPath, captures } = sceneProject(
      `        - type: "Taxi al aeropuerto"\n        - pause: 300\n        - tap: 'id="send"'\n        - waitText: Listo\n          optional: true\n          timeoutMs: 500\n`,
      `["${ad.bin}", "--udid", "{udid}"]`,
    );
    const summary = await capture({ configPath }, deps());
    expect(summary).toMatchObject({ ok: true, results: [{ id: "demo", status: "ok" }] });
    const calls = (await Bun.file(ad.log).text()).trim().split("\n");
    // One named session for every call, whatever folder each runs in, and closed at the end.
    const flags = "--udid|FAKE-UDID|--session|app-launch-FAKE-UDID|";
    expect(calls).toEqual(["open|dev.test.app|", "type|Taxi al aeropuerto|", 'press|id="send"|', "wait|text|Listo|500|", "close|"].map((c) => flags + c));
    const manifest = (await Bun.file(join(captures, "demo", "manifest.json")).json()) as CaptureManifest;
    expect(manifest).toMatchObject({ status: "ok", runner: "scene", command: { exitCode: 0 } });
    const events = (await Bun.file(join(captures, "demo", "events.json")).json()) as CaptureEvent[];
    const steps = events.filter((e) => e.event.startsWith("step."));
    expect(steps.map((e) => `${e.event} ${e.detail}`)).toEqual(["step.start 1 type 18 chars", "step.end 1 ok", "step.start 2 pause 300 ms", "step.end 2 ok", 'step.start 3 tap id="send"', "step.end 3 ok", "step.point 3 120,640", 'step.start 4 waitText "Listo"', "step.end 4 ok"]);
    // Times run from the recording request and grow step by step.
    const times = steps.map((e) => e.t);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect((times[3] ?? 0) - (times[2] ?? 0)).toBeGreaterThanOrEqual(0.29);
    // Unchanged steps reuse the capture; edited steps record again.
    expect((await capture({ configPath }, deps())).results[0]?.status).toBe("cached");
    // A mark names a moment of the footage: adding one never recaptures.
    writeFileSync(configPath, readFileSync(configPath, "utf8").replace(`        - tap: 'id="send"'\n`, `        - tap: 'id="send"'\n          mark: envia\n`));
    expect((await capture({ configPath }, deps())).results[0]?.status).toBe("cached");
  });

  test("a failing required step fails the capture and keeps no recording", async () => {
    const ad = fakeAgentDevice();
    const { configPath, captures } = sceneProject(`        - tap: 'id="missing"'\n        - type: never\n`, `["${ad.bin}"]`);
    const summary = await capture({ configPath }, deps());
    expect(summary.ok).toBe(false);
    expect(summary.results[0]?.error).toContain('step 1 (tap id="missing") failed, exit 1: Selector did not match');
    expect(existsSync(join(captures, "demo", "raw.mp4"))).toBe(false);
    expect((await Bun.file(ad.log).text()).trim().split("\n").length).toBe(3); // open, the step that failed, close
  });

  test("run and replay steps: a real script in the app root with the scenario env, a replay through agent-device", async () => {
    const ad = fakeAgentDevice();
    const p = project(
      sceneYamlWith(
        `        - run: [sh, scripts/open.sh]\n        - replay: flows/open.ad\n        - type: hola\n`,
        "      env: { DEMO_GREETING: hola }\n",
      ),
    );
    mkdirSync(join(p.root, "scripts"));
    writeFileSync(join(p.root, "scripts", "open.sh"), 'echo "$DEMO_GREETING" > ran.txt\n');
    mkdirSync(join(p.root, ".app-launch", "flows"));
    writeFileSync(join(p.root, ".app-launch", "flows", "open.ad"), "open dev.test.app\n");
    writeFileSync(p.configPath, `${readFileSync(p.configPath, "utf8")}capture: { agentDevice: ["${ad.bin}", "--session", "mine"] }\n`);
    const summary = await capture({ configPath: p.configPath }, deps());
    expect(summary).toMatchObject({ ok: true, results: [{ status: "ok" }] });
    expect(readFileSync(join(p.root, "ran.txt"), "utf8").trim()).toBe("hola");
    const calls = (await Bun.file(ad.log).text()).trim().split("\n");
    expect(calls[1]).toMatch(new RegExp(`^--session\\|mine\\|replay\\|${join(p.root, ".app-launch", "flows", "open.ad").replaceAll("/", "\\/")}\\|--keep-session\\|--timeout\\|\\d+\\|$`));
    expect(calls[2]).toBe("--session|mine|type|hola|");
    expect(calls).toHaveLength(3); // a session app.yaml names is not ours to close
    // Editing the script the run step names records again.
    expect((await capture({ configPath: p.configPath }, deps())).results[0]?.status).toBe("cached");
    writeFileSync(join(p.root, "scripts", "open.sh"), 'echo "$DEMO_GREETING!" > ran.txt\n');
    expect((await capture({ configPath: p.configPath }, deps())).results[0]?.status).toBe("ok");
  });

  test("refuses to start without agent-device", async () => {
    const { configPath } = sceneProject("        - tap: a\n", '["/nonexistent/agent-device"]');
    const summary = await capture({ configPath }, deps());
    expect(summary.error).toContain("scene scenarios run through agent-device");
  });
});


describe.skipIf(!hasFfmpeg)("repeatable demo: --repeat and --build", () => {
  /** A recorder that hands out `files` in turn, one per take. */
  const takes = (files: string[]): Recorder => {
    let n = 0;
    let out = "";
    return {
      kind: "simctl",
      start: async (path) => {
        out = path;
      },
      stop: async () => {
        writeFileSync(out, readFileSync(files[Math.min(n++, files.length - 1)] as string));
      },
    };
  };

  test("two identical takes are stable; the kept capture is untouched", async () => {
    const { configPath, captures } = project(quick("true"), "  mode: { kind: demo-build }\n");
    const summary = await capture({ configPath, repeat: true }, deps({ recorder: () => takes([fixture, fixture]) }));
    expect(summary).toMatchObject({ ok: true, stable: true, results: [{ status: "ok", repeat: { stable: true, reasons: [] } }] });
    const dir = join(captures, "demo");
    for (const f of ["repeat.json", "repeat/raw.mp4", "repeat/end.png", "raw.mp4"]) expect(existsSync(join(dir, f))).toBe(true);
    const report = await Bun.file(join(dir, "repeat.json")).json();
    expect(report.end).toBeGreaterThan(0.99);
    // A cached capture can be checked again without recording the kept take.
    const again = await capture({ configPath, repeat: true }, deps({ recorder: () => takes([fixture]) }));
    expect(again.results[0]).toMatchObject({ status: "cached", repeat: { stable: true } });
  });

  test("a take that ends on a different screen is unstable and says why", async () => {
    const other = join(work, "other.mp4");
    const r = await run(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=120x240:r=30:d=3", "-vf", "drawbox=x=0:y=0:w=iw:h=ih:color=black:t=fill:enable='lt(t,1)',hue=h=120", "-pix_fmt", "yuv420p", other]);
    expect(r.code).toBe(0);
    const { configPath, captures } = project(quick("true"));
    const summary = await capture({ configPath, repeat: true }, deps({ recorder: () => takes([fixture, other]) }));
    expect(summary).toMatchObject({ ok: true, stable: false });
    const repeat = summary.results[0]?.repeat as { stable: boolean; reasons: string[] };
    expect(repeat.stable).toBe(false);
    expect(repeat.reasons.join("\n")).toContain("the last frame differs");
    // Recording the kept take again drops the report made against the old one.
    await capture({ configPath, force: true }, deps({ recorder: () => takes([fixture]) }));
    expect(existsSync(join(captures, "demo", "repeat.json"))).toBe(false);
    expect(existsSync(join(captures, "demo", "repeat"))).toBe(false);
  });

  test("a second take that fails replaces an older report with an unstable one", async () => {
    const { configPath, captures } = project(quick("true"));
    expect((await capture({ configPath, repeat: true }, deps({ recorder: () => takes([fixture, fixture]) }))).stable).toBe(true);
    const dying: Recorder = { kind: "simctl", start: async () => {}, stop: async () => {} };
    const summary = await capture({ configPath, repeat: true }, deps({ recorder: () => dying }));
    expect(summary.results[0]).toMatchObject({ status: "cached", repeat: { error: expect.stringContaining("the second take failed") } });
    expect(summary.stable).toBe(false);
    expect((await Bun.file(join(captures, "demo", "repeat.json")).json()).stable).toBe(false);
  });

  test("--repeat with only imports says there is nothing to repeat", async () => {
    const { configPath } = project(`    - { id: intro, description: d, benefit: b, runner: import, file: ${fixture} }\n`);
    const summary = await capture({ configPath, repeat: true }, deps());
    expect(summary).toMatchObject({ ok: true, note: expect.stringContaining("no recorded scenario") });
    expect(summary.stable).toBeUndefined();
  });

  test("--build runs demo.mode.build, then installs what it wrote", async () => {
    const extra = '  mode: { kind: demo-build, build: { command: [sh, -c, "mkdir -p build/Demo.app && echo built > build/Demo.app/Info.plist"] } }\n';
    const { configPath, root } = project(quick("true"), extra);
    writeFileSync(configPath, readFileSync(configPath, "utf8").replace("device: FAKE-UDID }", "device: FAKE-UDID, appPath: ../build/Demo.app }"));
    const installed: string[] = [];
    const recorder = (): Recorder => ({ ...takes([fixture]), install: async (p) => void installed.push(p) });
    const summary = await capture({ configPath, build: true }, deps({ recorder }));
    expect(summary.error).toBeUndefined();
    expect(summary.ok).toBe(true);
    expect(existsSync(join(root, "build", "Demo.app", "Info.plist"))).toBe(true);
    expect(installed).toEqual([join(root, "build", "Demo.app")]);
    // A failing build stops before anything is recorded.
    const broken = project(quick("true"), '  mode: { kind: demo-build, build: { command: [sh, -c, "echo nope >&2; exit 3"] } }\n');
    writeFileSync(broken.configPath, readFileSync(broken.configPath, "utf8").replace("device: FAKE-UDID }", "device: FAKE-UDID, appPath: ../build/Demo.app }"));
    const failed = await capture({ configPath: broken.configPath, build: true }, deps({ recorder }));
    expect(failed.error).toContain("demo build exited with 3");
    expect(existsSync(join(broken.captures, "demo", "raw.mp4"))).toBe(false);
    // No build command: --build says what is missing instead of guessing.
    const bare = project(quick("true"));
    expect((await capture({ configPath: bare.configPath, build: true }, deps())).error).toContain("demo.mode.build");
  });
});
