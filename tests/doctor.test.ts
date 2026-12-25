import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AppConfig, loadConfig } from "../skills/app-launch-studio/scripts/lib/config.ts";
import {
  demoModeCheck,
  archWarning,
  bundleIdsFromPbxproj,
  type Check,
  detectFramework,
  doctor,
  installSteps,
  paidKeysInDotenv,
  parseArgs,
  parseBootedDevices,
  parseIosRuntimes,
} from "../skills/app-launch-studio/scripts/doctor.ts";

const runtimesJson = JSON.stringify({
  runtimes: [
    { name: "iOS 26.0", platform: "iOS", version: "26.0.1", isAvailable: true },
    { name: "iOS 27.0", platform: "iOS", version: "27.0", isAvailable: true },
    { name: "iOS 18.0", platform: "iOS", version: "18.0", isAvailable: false },
    { name: "watchOS 12.0", platform: "watchOS", version: "12.0", isAvailable: true },
  ],
});

describe("simctl parsing", () => {
  test("keeps iOS runtimes only, with availability", () => {
    expect(parseIosRuntimes(runtimesJson)).toEqual([
      { version: "26.0.1", available: true },
      { version: "27.0", available: true },
      { version: "18.0", available: false },
    ]);
  });

  test("lists booted device names", () => {
    const json = JSON.stringify({
      devices: { "com.apple.CoreSimulator.SimRuntime.iOS-26-0": [{ name: "iPhone 17 Pro", state: "Booted" }, { name: "iPad", state: "Shutdown" }] },
    });
    expect(parseBootedDevices(json)).toEqual(["iPhone 17 Pro"]);
    expect(parseBootedDevices("{}")).toEqual([]);
  });
});

describe("archWarning", () => {
  const runtimes = parseIosRuntimes(runtimesJson);

  test("is silent for arm64 builds and Intel hosts", () => {
    expect(archWarning(["arm64", "x86_64"], runtimes, "arm64")).toBeNull();
    expect(archWarning(["x86_64"], runtimes, "x64")).toBeNull();
  });

  test("explains the iOS 27 refusal and points at an older runtime", () => {
    const message = archWarning(["x86_64"], runtimes, "arm64");
    expect(message).toContain("x86_64 only");
    expect(message).toContain("iOS 27.0 simulators refuse it");
    expect(message).toContain("use an iOS 26.0.1 simulator");
  });

  test("does not guess Rosetta when the architecture is unknown", () => {
    expect(archWarning([], runtimes, "arm64")).toBeNull();
  });

  test("says when no older runtime is installed", () => {
    const onlyNew = [{ version: "27.0", available: true }];
    expect(archWarning(["x86_64"], onlyNew, "arm64")).toContain("no older iOS runtime");
  });
});

describe("paidKeysInDotenv", () => {
  test("finds assigned paid keys and never returns values", () => {
    const text = "HEYGEN_API_KEY=abc\nexport GEMINI_API_KEY = xyz\n# OPENAI_API_KEY=commented\nHEYGEN_ACCESS_TOKEN=\nFIREBASE_TOKEN=ok\nHEYGEN_NEW=1";
    expect(paidKeysInDotenv(text)).toEqual(["HEYGEN_API_KEY", "GEMINI_API_KEY", "HEYGEN_NEW"]);
  });
});

describe("bundleIdsFromPbxproj", () => {
  test("keeps app ids, drops test targets and variables", () => {
    const pbx = [
      "PRODUCT_BUNDLE_IDENTIFIER = dev.example.app;",
      "PRODUCT_BUNDLE_IDENTIFIER = dev.example.app;",
      "PRODUCT_BUNDLE_IDENTIFIER = dev.example.app.RunnerTests;",
      'PRODUCT_BUNDLE_IDENTIFIER = "$(BASE_ID).dev";',
      'PRODUCT_BUNDLE_IDENTIFIER = "dev.example.app.share";',
    ].join("\n");
    expect(bundleIdsFromPbxproj(pbx)).toEqual(["dev.example.app", "dev.example.app.share"]);
  });

  test("keeps ids that merely end in 'test' and drops UI test targets", () => {
    const pbx = "PRODUCT_BUNDLE_IDENTIFIER = com.acme.latest;\nPRODUCT_BUNDLE_IDENTIFIER = com.acme.contest;\nPRODUCT_BUNDLE_IDENTIFIER = com.acme.latest.AppUITests;";
    expect(bundleIdsFromPbxproj(pbx)).toEqual(["com.acme.latest", "com.acme.contest"]);
  });
});

describe("detectFramework", () => {
  function app(files: Record<string, string>) {
    const dir = mkdtempSync(join(tmpdir(), "als-app-"));
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(join(dir, name, ".."), { recursive: true });
      writeFileSync(join(dir, name), content);
    }
    return dir;
  }

  test("recognizes Flutter, Expo, React Native and native iOS", () => {
    expect(detectFramework(app({ "pubspec.yaml": "name: x" }))).toBe("flutter");
    expect(detectFramework(app({ "package.json": '{"dependencies":{"expo":"1","react-native":"1"}}' }))).toBe("expo");
    expect(detectFramework(app({ "package.json": '{"dependencies":{"react-native":"1"}}' }))).toBe("react-native");
    expect(detectFramework(app({ "Demo.xcodeproj/project.pbxproj": "" }))).toBe("ios-native");
    expect(detectFramework(app({ "README.md": "" }))).toBe("unknown");
  });
});

describe("parseArgs", () => {
  test("accepts --app and rejects anything else", () => {
    expect(parseArgs([])).toEqual({});
    expect(parseArgs(["--app", "/tmp/x"])).toEqual({ appRoot: "/tmp/x" });
    expect(() => parseArgs(["--app"])).toThrow("--app needs a path");
    expect(() => parseArgs(["--android"])).toThrow("unknown argument");
  });
});

describe("doctor", () => {
  test("fails the report when the app root does not exist", async () => {
    const report = await doctor({ appRoot: "/definitely/not/here" });
    expect(report.ok).toBe(false);
    expect(report.checks.find((c) => c.id === "app")).toMatchObject({ status: "fail", required: true });
  });

  test("validates an existing app.yaml instead of only checking it exists", async () => {
    const dir = mkdtempSync(join(tmpdir(), "als-cfgchk-"));
    mkdirSync(join(dir, ".app-launch"));
    writeFileSync(join(dir, ".app-launch", "app.yaml"), "schemaVersion: 1\napp: {}\n");
    const report = await doctor({ appRoot: dir, cwd: dir });
    const check = report.checks.find((c) => c.id === "app-config");
    expect(check?.status).toBe("warn");
    expect(check?.detail).toContain("$.app.name: is required");
  });

  test("a native app at the repo root has its bundle id found", async () => {
    const dir = mkdtempSync(join(tmpdir(), "als-native-"));
    mkdirSync(join(dir, "MyApp.xcodeproj"));
    writeFileSync(join(dir, "MyApp.xcodeproj", "project.pbxproj"), "PRODUCT_BUNDLE_IDENTIFIER = dev.example.native;\n");
    const report = await doctor({ appRoot: dir, cwd: dir });
    expect(report.checks.find((c) => c.id === "app-bundle-id")?.detail).toContain("dev.example.native");
  });

  test("what to install comes as one brew command and the rest", () => {
    const failing = (id: string, over: Partial<Check>): Check => ({ id, status: "fail", required: true, detail: "", ...over });
    expect(installSteps([failing("ffmpeg", { brew: ["ffmpeg"] }), failing("ffprobe", { brew: ["ffmpeg"] }), failing("film-libraries", { brew: ["pkg-config", "x264"] }), failing("rust", { hint: "install rust" }), failing("node", { required: false, hint: "no" })])).toEqual(["brew install ffmpeg pkg-config x264", "install rust"]);
    expect(installSteps([])).toEqual([]);
  });

  test("the CLI exits 0 on a healthy machine and answers in under 2 s", async () => {
    const script = join(import.meta.dir, "..", "skills", "app-launch-studio", "scripts", "doctor.ts");
    const started = performance.now();
    const proc = Bun.spawn(["bun", script], { stdout: "pipe", stderr: "pipe" });
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    const elapsed = performance.now() - started;
    const report = JSON.parse(out);
    // Machines without Xcode (CI) fail required checks; the contract is then exit 1 with ok=false.
    expect(code).toBe(report.ok ? 0 : 1);
    if (process.platform === "darwin") expect(elapsed).toBeLessThan(2000);
  });

  test("warns about paid keys in a dotenv file next to the app", async () => {
    const dir = mkdtempSync(join(tmpdir(), "als-env-"));
    writeFileSync(join(dir, ".env.local"), "HEYGEN_API_KEY=abc\n");
    const report = await doctor({ appRoot: dir, cwd: dir });
    const check = report.checks.find((c) => c.id === "paid-provider-keys");
    expect(check?.status).toBe("warn");
    expect(check?.detail).toContain("HEYGEN_API_KEY");
    expect(check?.detail).not.toContain("abc");
  });
});

describe("app agent-device check", () => {
  test("runs the command app.yaml names (launchers included), with the minimum version, required only when needed", async () => {
    const { appAgentDeviceCheck } = await import("../skills/app-launch-studio/scripts/doctor.ts");
    const dir = (await import("node:fs")).mkdtempSync(join((await import("node:os")).tmpdir(), "als-ad-"));
    const fake = join(dir, "agent-device");
    const fs = await import("node:fs");
    fs.writeFileSync(fake, '#!/bin/sh\n[ "$1" = "--version" ] && echo 0.22.4 && exit 0\nexit 3\n');
    fs.chmodSync(fake, 0o755);
    const old = join(dir, "old-ad");
    fs.writeFileSync(old, "#!/bin/sh\necho 0.10.0\n");
    fs.chmodSync(old, 0o755);
    expect(await appAgentDeviceCheck([fake, "--platform", "ios", "--udid", "{udid}"], true)).toMatchObject({ id: "app-agent-device", status: "ok", version: "0.22.4" });
    expect(await appAgentDeviceCheck(["sh", fake, "--udid", "{udid}"], true)).toMatchObject({ status: "ok", version: "0.22.4" });
    expect(await appAgentDeviceCheck([old], true)).toMatchObject({ status: "fail", required: true });
    expect(await appAgentDeviceCheck([join(dir, "missing")], false)).toMatchObject({ status: "warn", required: false });
  });
});


describe("demo mode check", () => {
  const app = (mode: string, extra = "") => {
    const root = mkdtempSync(join(tmpdir(), "als-doc-mode-"));
    mkdirSync(join(root, ".app-launch"));
    const configPath = join(root, ".app-launch", "app.yaml");
    writeFileSync(
      configPath,
      `schemaVersion: 1\napp: { name: T }\ndemo:\n  ios: { bundleId: dev.t.app${extra} }\n${mode}  scenarios:\n    - { id: a, description: d, benefit: b, runner: command, command: ["true"] }\n    - { id: b, description: d, benefit: b, runner: command, command: ["true"] }\n`,
    );
    return { root, configPath, captures: join(root, ".app-launch", "captures") };
  };
  const check = async (configPath: string) => {
    const { config } = await loadConfig(configPath);
    return demoModeCheck(config as AppConfig);
  };

  test("no mode: a warning that says what to ask", async () => {
    const c = await check(app("").configPath);
    expect(c).toMatchObject({ id: "app-demo-mode", status: "warn", required: false });
    expect(c.hint).toContain("Make the demo repeatable");
  });

  test("reports the last repeat checks", async () => {
    const p = app("  mode: { kind: demo-build }\n");
    expect(await check(p.configPath)).toMatchObject({ status: "ok", detail: "demo.mode: demo-build; no repeat check yet" });
    for (const [id, stable] of [["a", true], ["b", false]] as const) {
      mkdirSync(join(p.captures, id), { recursive: true });
      writeFileSync(join(p.captures, id, "repeat.json"), JSON.stringify({ stable }));
    }
    expect(await check(p.configPath)).toMatchObject({ status: "warn", detail: "demo.mode: demo-build; repeat check: 1/2 stable (unstable: b)" });
  });

  test("seed is a warning until a repeat check holds; a missing demo build points at --build", async () => {
    const seed = app("  mode: { kind: seed }\n");
    expect((await check(seed.configPath)).status).toBe("warn");
    mkdirSync(join(seed.captures, "a"), { recursive: true });
    writeFileSync(join(seed.captures, "a", "repeat.json"), JSON.stringify({ stable: true }));
    expect((await check(seed.configPath)).status).toBe("ok");
    const c = await check(app('  mode: { kind: demo-build, build: { command: [make, demo] } }\n', ", appPath: ../build/Demo.app").configPath);
    expect(c.detail).toContain("the demo app is not built yet");
    expect(c.hint).toContain("--build");
  });
});
