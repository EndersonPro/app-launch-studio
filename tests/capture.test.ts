import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { argumentFileHashes, buildIdentity, cacheKey, defaultsValue, sceneFileHashes, sceneKey } from "../skills/app-launch-studio/scripts/capture.ts";
import { parseConfig } from "../skills/app-launch-studio/scripts/lib/config.ts";
import { lockDevice, parseDevices, pickDevice, type SimDevice, visibilityFrom } from "../skills/app-launch-studio/scripts/lib/device.ts";
import { activeWindow, parseProbe, parseShowinfoTimes } from "../skills/app-launch-studio/scripts/lib/media.ts";

const work = mkdtempSync(join(tmpdir(), "als-capture-unit-"));

const device: SimDevice = { udid: "FAKE-UDID", name: "iPhone Test", state: "Booted", runtime: "iOS-26-0" };

describe("cacheKey", () => {
  const yaml = (cmd: string, envValue = "${X}", extra = "") =>
    `schemaVersion: 1\napp: { name: T, root: /tmp }\ndemo:\n  ios: { bundleId: dev.t.app }\n${extra}  scenarios:\n    - { id: s, description: d, benefit: b, runner: command, command: [${cmd}], env: { API_TOKEN: "${envValue}" } }\n    - { id: i, description: d, benefit: b, runner: import, file: /dev/null.mp4 }\n`;
  const parse = (text: string) => {
    const config = parseConfig(text.replace("/dev/null.mp4", fixtureOrTmp()), "/tmp/.app-launch/app.yaml").config;
    if (!config) throw new Error("bad fixture");
    return config;
  };
  const key = (text: string, build = "1.0+1:abc", which = 0) => {
    const config = parse(text);
    const scenario = config.demo.scenarios[which];
    if (!scenario) throw new Error("no scenario");
    return cacheKey({ scenario, config, build, device, importHash: "h" });
  };

  test("command scenarios: changes with command, build, recorder and reset, and with env values as written", () => {
    const a = key(yaml("run"));
    expect(key(yaml("run"))).toBe(a);
    expect(key(yaml("run2"))).not.toBe(a);
    expect(key(yaml("run"), "2.0+1:abc")).not.toBe(a);
    expect(key(yaml("run", "Bearer ${X}"))).not.toBe(a);
    expect(key(`${yaml("run")}capture: { recorder: agent-device }\n`)).not.toBe(a);
    expect(key(yaml("run", "${X}", "  reset: { command: [r] }\n"))).not.toBe(a);
  });

  test("any file of the app counts, but its signature: debug builds keep the code outside the executable", async () => {
    const app = join(mkdtempSync(join(tmpdir(), "als-build-")), "Demo.app");
    const put = (path: string, text: string) => {
      mkdirSync(join(app, path, ".."), { recursive: true });
      writeFileSync(join(app, path), text);
    };
    put("Demo", "launcher");
    put("main.jsbundle", "one");
    put("_CodeSignature/CodeResources", "a");
    const before = await buildIdentity(app);
    put("_CodeSignature/CodeResources", "b");
    expect(await buildIdentity(app)).toBe(before);
    put("main.jsbundle", "two");
    const changed = await buildIdentity(app);
    expect(changed).not.toBe(before);
    put("assets/node_modules/lib/i.png", "x"); // where React Native puts a library's pictures
    expect(await buildIdentity(app)).not.toBe(changed);
    expect(await buildIdentity(undefined)).toBe("no-build");
  });

  test("a script given as the command, and the flows a Maestro flow runs, are part of the capture", async () => {
    const dir = mkdtempSync(join(tmpdir(), "als-args-"));
    writeFileSync(join(dir, "reset.sh"), "1");
    writeFileSync(join(dir, "main.yaml"), "- runFlow: login.yaml\n- runFlow:\n    file: deep.yaml\n");
    writeFileSync(join(dir, "login.yaml"), "- runFlow: main.yaml\n");
    writeFileSync(join(dir, "deep.yaml"), "x");
    const hashes = await argumentFileHashes({ command: ["./reset.sh", "main.yaml", "--flag"], cwd: dir, timeoutSeconds: 1, env: {} });
    expect(Object.keys(hashes).sort()).toEqual(["./reset.sh", "deep.yaml", "login.yaml", "main.yaml"]);
  });

  test("simulator defaults: unset is a value, any other failure throws", () => {
    expect(defaultsValue("AppleLocale", { code: 0, stdout: "es_CO\n", stderr: "" })).toBe("es_CO");
    expect(defaultsValue("AppleKeyboards", { code: 1, stdout: "", stderr: "The domain/default pair of (kCFPreferencesAnyApplication, AppleKeyboards) does not exist" })).toBe("unset");
    expect(() => defaultsValue("AppleLocale", { code: null, stdout: "", stderr: "", timedOut: true })).toThrow("timed out");
    expect(() => defaultsValue("AppleLocale", { code: 2, stdout: "", stderr: "Invalid device" })).toThrow("exit 2");
  });

  test("scene scenarios: the key follows the steps and the Maestro flows they run", async () => {
    const flow = join(work, "open.yaml");
    writeFileSync(flow, "appId: x\n---\n- tapOn: a\n");
    const config = parse(yaml("run"));
    const base = config.demo.scenarios[0];
    if (!base) throw new Error("no scenario");
    const { run: _run, ...rest } = base;
    const sceneOf = (text: string) => ({ ...rest, runner: "scene" as const, scene: { steps: [{ action: "maestro" as const, flow, optional: false }, { action: "type" as const, text, optional: false }], cwd: "/tmp", timeoutSeconds: 60, env: {} } });
    const keyOf = async (text: string) => {
      const scenario = sceneOf(text);
      return cacheKey({ scenario, config, build: "b", device, files: { scenario: await sceneFileHashes(scenario.scene, config.configDir) } });
    };
    const a = await keyOf("Taxi");
    expect(await keyOf("Taxi")).toBe(a);
    expect(await keyOf("Taxi al aeropuerto")).not.toBe(a);
    writeFileSync(flow, "appId: x\n---\n- tapOn: b\n");
    expect(await keyOf("Taxi")).not.toBe(a);
    expect(cacheKey({ scenario: sceneOf("Taxi"), config, build: "b", device })).not.toBe(cacheKey({ scenario: base, config, build: "b", device }));
  });

  test("scene file hashes cover replay scripts and files named by run steps", async () => {
    const dir = mkdtempSync(join(tmpdir(), "als-scene-files-"));
    writeFileSync(join(dir, "open.ad"), "open x\n");
    writeFileSync(join(dir, "e2e.sh"), "#!/bin/sh\n");
    writeFileSync(join(dir, "open.sh"), "#!/bin/sh\n");
    const scene = { steps: [{ action: "replay" as const, script: join(dir, "open.ad"), optional: false }, { action: "run" as const, argv: ["sh", "e2e.sh", "--flag"], optional: false }, { action: "run" as const, argv: ["./open.sh"], optional: false }], cwd: dir, timeoutSeconds: 60, env: {} };
    const a = await sceneFileHashes(scene, dir);
    expect(Object.keys(a).sort()).toEqual(["e2e.sh", "open.ad", "open.sh"]);
    writeFileSync(join(dir, "open.sh"), "#!/bin/sh\necho edited\n");
    expect((await sceneFileHashes(scene, dir))["open.sh"]).not.toBe(a["open.sh"]);
    writeFileSync(join(dir, "e2e.sh"), "#!/bin/sh\necho changed\n");
    expect((await sceneFileHashes(scene, dir))["e2e.sh"]).not.toBe(a["e2e.sh"]);
  });

  test("scene keys ignore timeouts and the optional flag, and use paths relative to app.yaml", () => {
    const steps = (timeoutMs: number, optional: boolean, flow: string) => [
      { action: "maestro" as const, flow, optional },
      { action: "wait" as const, selector: "x", timeoutMs, optional },
    ];
    const a = sceneKey({ steps: steps(1000, false, "/repo/.app-launch/flows/open.yaml"), cwd: "/repo", timeoutSeconds: 60, env: { B: "1", A: "2" } }, "/repo/.app-launch");
    const b = sceneKey({ steps: steps(9000, true, "/repo/.app-launch/flows/open.yaml"), cwd: "/repo", timeoutSeconds: 120, env: { A: "2", B: "1" } }, "/repo/.app-launch");
    expect(b).toEqual(a);
    const moved = sceneKey({ steps: steps(1000, false, "/elsewhere/.app-launch/flows/open.yaml"), cwd: "/elsewhere", timeoutSeconds: 60, env: { A: "2", B: "1" } }, "/elsewhere/.app-launch");
    expect(moved).toEqual(a);
    expect(a).toEqual({ steps: [{ action: "maestro", flow: "flows/open.yaml" }, { action: "wait", selector: "x" }], cwd: "..", env: { A: "2", B: "1" } });
  });

  test("a different simulator language or keyboard is a different capture", () => {
    const config = parse(yaml("run"));
    const scenario = config.demo.scenarios[0];
    if (!scenario) throw new Error("no scenario");
    const en = cacheKey({ scenario, config, build: "b", device, locale: "(en) | en_US | (en_US@sw=QWERTY)" });
    expect(cacheKey({ scenario, config, build: "b", device, locale: "(en) | en_US | (en_US@sw=QWERTY)" })).toBe(en);
    expect(cacheKey({ scenario, config, build: "b", device, locale: "(es-CO) | es_CO | (es_419@sw=QWERTY-Spanish)" })).not.toBe(en);
  });

  test("import scenarios depend only on the imported content and timing", () => {
    const a = key(yaml("run"), "1.0+1:abc", 1);
    expect(key(yaml("other"), "9.9+9:zzz", 1)).toBe(a);
    expect(key(yaml("run", "${X}", "  reset: { command: [r] }\n"), "1.0+1:abc", 1)).toBe(a);
  });
});

function fixtureOrTmp(): string {
  const p = join(work, "import-fixture.mp4");
  if (!existsSync(p)) writeFileSync(p, "x");
  return p;
}

describe("devices and lock", () => {
  const json = JSON.stringify({
    devices: {
      "iOS-26-0": [
        { udid: "A", name: "iPhone 17 Pro", state: "Shutdown", isAvailable: true },
        { udid: "B", name: "iPhone 17 Pro", state: "Booted", isAvailable: true },
      ],
      "iOS-27-0": [{ udid: "C", name: "iPhone 18", state: "Shutdown", isAvailable: false }],
    },
  });
  const devices = parseDevices(json);

  test("pickDevice prefers UDID, then a booted device by name, then the only booted one", () => {
    expect(devices.map((d) => d.udid)).toEqual(["A", "B"]);
    expect(pickDevice(devices, "A").udid).toBe("A");
    expect(pickDevice(devices, "iPhone 17 Pro").udid).toBe("B");
    expect(pickDevice(devices).udid).toBe("B");
    expect(() => pickDevice(devices, "iPhone 18")).toThrow('no simulator named or with UDID "iPhone 18"');
    expect(() => pickDevice([])).toThrow("there is no iPhone simulator");
    // None running: the newest iPhone, not a Max or an iPad.
    const off = (name: string, runtime: string) => ({ udid: name, name, state: "Shutdown", runtime: `com.apple.CoreSimulator.SimRuntime.${runtime}` });
    const all = [off("iPhone 17 Pro", "iOS-26-0"), off("iPhone 18", "iOS-27-1"), off("iPhone 18 Pro Max", "iOS-27-1"), off("iPhone 18 Pro", "iOS-27-1"), off("iPad Pro 13-inch", "iOS-27-1")];
    expect(pickDevice(all).name).toBe("iPhone 18 Pro");
  });

  test("an unreadable lock is held while fresh and replaced once old", () => {
    const dir = mkdtempSync(join(tmpdir(), "als-lock-empty-"));
    const path = join(dir, "app-launch-studio-Y.lock");
    writeFileSync(path, "");
    expect(() => lockDevice("Y", dir)).toThrow("is in use");
    const old = Date.now() / 1000 - 120;
    utimesSync(path, old, old);
    const release = lockDevice("Y", dir);
    release();
  });

  test("visibilityFrom tells 'not visible' from 'could not check'", () => {
    const r = (code: number | null, stderr = "", extra: object = {}) => ({ code, stdout: "", stderr, timedOut: false, ...extra });
    expect(visibilityFrom(r(0))).toBe(true);
    expect(visibilityFrom(r(1, 'Error (COMMAND_FAILED): Selector did not match: id="x".'))).toBe(false);
    expect(visibilityFrom(r(1, "Error (INVALID_ARGS): is requires a selector expression."))).toBeUndefined();
    expect(visibilityFrom(r(null, "", { error: "ENOENT" }))).toBeUndefined();
    expect(visibilityFrom(r(null, "", { timedOut: true }))).toBeUndefined();
    expect(visibilityFrom({ code: 1, stdout: "", stderr: "Error (AMBIGUOUS_MATCH): Selector matched 2 distinct actionable elements", timedOut: false })).toBe(true);
  });

  test("the lock refuses a second live owner and replaces a stale one", async () => {
    const dir = mkdtempSync(join(tmpdir(), "als-lock-"));
    const other = Bun.spawn(["sleep", "5"]);
    writeFileSync(join(dir, "app-launch-studio-X.lock"), String(other.pid));
    expect(() => lockDevice("X", dir)).toThrow(`in use by process ${other.pid}`);
    other.kill();
    await other.exited;
    const release = lockDevice("X", dir);
    expect(await Bun.file(join(dir, "app-launch-studio-X.lock")).text()).toBe(String(process.pid));
    release();
    expect(existsSync(join(dir, "app-launch-studio-X.lock"))).toBe(false);
  });
});

describe("media parsing", () => {
  test("parseProbe tells nominal from effective frame rate", () => {
    const streams = JSON.stringify({ streams: [{ codec_name: "hevc", width: 1206, height: 2622, r_frame_rate: "60/1" }], format: { duration: "10.0", size: "1000" } });
    const pts = ["0", "0.0167", "0.0333", "5.0", "10.0"].join("\n");
    const info = parseProbe(streams, pts);
    expect(info).toMatchObject({ codec: "hevc", nominalFps: 60, frames: 5, effectiveFps: 0.5, maxFrameGap: 5, variableFrameRate: true });
  });

  test("activeWindow pads and clamps", () => {
    expect(activeWindow([2, 5, 3], 6, 1, 1.5)).toEqual({ firstChange: 2, lastChange: 5, trimIn: 1, trimOut: 6 });
    expect(activeWindow([0.4], 10, 1, 1)).toMatchObject({ trimIn: 0, trimOut: 1.4 });
    expect(activeWindow([], 7.5, 1, 1)).toEqual({ firstChange: null, lastChange: null, trimIn: 0, trimOut: 7.5 });
  });

  test("parseShowinfoTimes", () => {
    expect(parseShowinfoTimes("[Parsed_showinfo_2] n:0 pts:5 pts_time:1.033 duration\n x pts_time:2.5")).toEqual([1.033, 2.5]);
  });
});

describe("failure messages", () => {
  test("meaningfulTail drops box drawing and leads with the failing line", async () => {
    const { meaningfulTail } = await import("../skills/app-launch-studio/scripts/lib/run.ts");
    const maestro = [
      'Assert that "Abrir ajustes" is visible... FAILED',
      "Possible causes:",
      "- Element may be temporarily unavailable",
      "==== Debug output (logs & screenshots) ====",
      "/Users/x/.maestro/tests/2026",
      "╭────────────────────────╮",
      "│                        │",
      "│  Run your flows on Maestro Cloud:  │",
      "│  maestro cloud app_file flows_folder/  │",
      "╰────────────────────────╯",
      "",
    ].join("\n");
    const out = meaningfulTail(maestro, 3);
    expect(out.startsWith('Assert that "Abrir ajustes" is visible... FAILED')).toBe(true);
    expect(out).not.toContain("╭");
    expect(out).not.toContain("│");
    // ANSI escapes and progress redraws are not lines; "0 failed" is not a failure; long lines are cut.
    expect(meaningfulTail("\x1b[2K\x1b[1A\nTests: 0 failed, 5 passed\nall good\x1b[0m\n", 1)).toBe("all good");
    expect(meaningfulTail(`Error: boom\n${"x".repeat(5000)}`, 1).length).toBeLessThan(400);
    expect(meaningfulTail("step\rError: late\rprogress 100%", 1)).toBe("Error: late | progress 100%");
  });

  test("a failing Maestro step in a scene reports Maestro's error, not its closing banner", async () => {
    const { runScene } = await import("../skills/app-launch-studio/scripts/lib/scene.ts");
    const banner = 'Assert that "Inicio" is visible... FAILED\nPossible causes:\n╭──────╮\n│  Run your flows on Maestro Cloud:  │\n╰──────╯\n';
    const exec = (async () => ({ code: 1, stdout: banner, stderr: "", timedOut: false })) as never;
    const r = await runScene({ steps: [{ action: "maestro", flow: "/f.yaml", optional: false }], cwd: "/tmp", timeoutSeconds: 30, env: {} }, { udid: "U", agentDevice: ["ad"], env: { PW: "hunter22" }, mark: () => {} }, exec);
    expect(r.stderr).toContain('Assert that "Inicio" is visible... FAILED');
    expect(r.stderr).not.toContain("Maestro Cloud");
  });
});
