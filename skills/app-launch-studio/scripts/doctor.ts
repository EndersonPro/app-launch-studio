#!/usr/bin/env bun
/**
 * doctor: checks what App Launch Studio needs on this machine, and optionally on an app.
 *
 *   bun scripts/doctor.ts [--app <app-root>]
 *
 * Prints one JSON report on stdout. Exit code 0 when every required check passes, 1 when a
 * required check fails, 2 on bad arguments. It never installs or upgrades anything; hints
 * say what the developer can run.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { type AppConfig, loadConfig } from "./lib/config.ts";
import { isPaidProviderKey } from "./lib/env.ts";
import { finish } from "./lib/output.ts";
import { compareVersions, extractVersion, run } from "./lib/run.ts";
import { VERSIONS } from "./lib/versions.ts";

export type Status = "ok" | "warn" | "fail";

export interface Check {
  id: string;
  status: Status;
  /** A failed required check makes the report fail. */
  required: boolean;
  detail: string;
  version?: string;
  hint?: string;
}

export interface Report {
  schemaVersion: 1;
  ok: boolean;
  platform: "ios";
  durationMs: number;
  checks: Check[];
}

const PROBE_TIMEOUT_MS = 5000;
const DISK_WARN_BYTES = 10 * 1024 ** 3;
const DISK_FAIL_BYTES = 2 * 1024 ** 3;

// ---------------------------------------------------------------- pure helpers (tested)

export interface SimRuntime {
  version: string;
  available: boolean;
}

/** iOS runtimes from `xcrun simctl list runtimes -j`. */
export function parseIosRuntimes(json: string): SimRuntime[] {
  const data = JSON.parse(json) as { runtimes?: { platform?: string; version?: string; isAvailable?: boolean; name?: string }[] };
  return (data.runtimes ?? [])
    .filter((r) => r.platform === "iOS" || r.name?.startsWith("iOS"))
    .map((r) => ({ version: r.version ?? "", available: r.isAvailable === true }));
}

/** Names of booted devices from `xcrun simctl list devices booted -j`. */
export function parseBootedDevices(json: string): string[] {
  const data = JSON.parse(json) as { devices?: Record<string, { name: string; state: string }[]> };
  return Object.values(data.devices ?? {})
    .flat()
    .filter((d) => d.state === "Booted")
    .map((d) => d.name);
}

/** Paid-provider key names assigned in a dotenv file. Values are never returned. */
export function paidKeysInDotenv(text: string): string[] {
  const found = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const key = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*\S/.exec(line)?.[1];
    if (key && isPaidProviderKey(key)) found.add(key);
  }
  return [...found];
}

/** App bundle ids from an Xcode project.pbxproj, ignoring test targets and build variables. */
export function bundleIdsFromPbxproj(text: string): string[] {
  const ids = new Set<string>();
  for (const m of text.matchAll(/PRODUCT_BUNDLE_IDENTIFIER = "?([^";]+)"?;/g)) {
    const id = m[1]?.trim() ?? "";
    // Test targets end in a `Tests` segment (RunnerTests, MyAppUITests); "latest" is not one.
    if (id && !id.includes("$") && !/\.[A-Za-z0-9]*Tests$/.test(id)) ids.add(id);
  }
  return [...ids];
}

/**
 * Warning for a simulator build that has no arm64 slice. On Apple Silicon such an app runs
 * under Rosetta, and iOS 27 simulators refuse it ("must be updated"), seen in the spike.
 */
export function archWarning(archs: string[], runtimes: SimRuntime[], hostArch: string): string | null {
  // Unknown architecture is reported separately; do not guess Rosetta.
  if (hostArch !== "arm64" || archs.length === 0 || archs.includes("arm64")) return null;
  const modern = runtimes.filter((r) => r.available && compareVersions(r.version, "27") >= 0).map((r) => r.version);
  const legacy = runtimes.filter((r) => r.available && compareVersions(r.version, "27") < 0).map((r) => r.version);
  let message = `simulator build is ${archs.join("+")} only (no arm64): it runs under Rosetta`;
  if (modern.length > 0) message += `; iOS ${modern.join(", ")} simulators refuse it`;
  message += legacy.length > 0 ? `; use an iOS ${legacy.join(", ")} simulator` : "; no older iOS runtime is installed to run it";
  return message;
}

export type Framework = "flutter" | "expo" | "react-native" | "ios-native" | "unknown";

export function detectFramework(appRoot: string): Framework {
  if (existsSync(join(appRoot, "pubspec.yaml"))) return "flutter";
  const pkgPath = join(appRoot, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { dependencies?: Record<string, string> };
      if (pkg.dependencies?.expo) return "expo";
      if (pkg.dependencies?.["react-native"]) return "react-native";
    } catch {
      // Unreadable package.json: fall through.
    }
  }
  if (safeReaddir(appRoot).some((f) => f.endsWith(".xcodeproj") || f.endsWith(".xcworkspace"))) return "ios-native";
  return "unknown";
}

// ---------------------------------------------------------------- probes

function safeReaddir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

async function versionCheck(
  id: string,
  argv: string[],
  opts: { required: boolean; min?: string; hint: string },
): Promise<Check> {
  const r = await run(argv, { timeoutMs: PROBE_TIMEOUT_MS });
  if (r.code !== 0) {
    const detail = r.timedOut ? `${argv[0]} did not answer within ${PROBE_TIMEOUT_MS / 1000} s` : `${argv[0]} not found or not working`;
    return { id, status: opts.required ? "fail" : "warn", required: opts.required, detail, hint: opts.hint };
  }
  const version = extractVersion(r.stdout || r.stderr) ?? "unknown";
  if (opts.min && version !== "unknown" && compareVersions(version, opts.min) < 0) {
    return { id, status: opts.required ? "fail" : "warn", required: opts.required, version, detail: `${version} is older than ${opts.min}`, hint: opts.hint };
  }
  return { id, status: "ok", required: opts.required, version, detail: `${argv[0]} ${version}` };
}

function bunCheck(): Check {
  const version = Bun.version;
  const ok = compareVersions(version, VERSIONS.bunMin) >= 0;
  return {
    id: "bun",
    status: ok ? "ok" : "fail",
    required: true,
    version,
    detail: ok ? `bun ${version}` : `${version} is older than ${VERSIONS.bunMin}`,
    ...(ok ? {} : { hint: "bun upgrade" }),
  };
}

function hyperframesCheck(): Check {
  const npxRoot = join(homedir(), ".npm", "_npx");
  for (const dir of safeReaddir(npxRoot)) {
    const pkgPath = join(npxRoot, dir, "node_modules", "hyperframes", "package.json");
    if (!existsSync(pkgPath)) continue;
    try {
      const { version } = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: string };
      if (version === VERSIONS.hyperframes) {
        return { id: "hyperframes", status: "ok", required: false, version, detail: `hyperframes@${version} is in the npx cache` };
      }
    } catch {
      // Ignore broken cache entries.
    }
  }
  return {
    id: "hyperframes",
    status: "warn",
    required: false,
    detail: `hyperframes@${VERSIONS.hyperframes} is not cached yet; npx downloads it on first use`,
    hint: `npx -y hyperframes@${VERSIONS.hyperframes} --version`,
  };
}

function chromeCheck(): Check {
  const dir = join(homedir(), ".cache", "hyperframes", "chrome");
  const ok = safeReaddir(dir).length > 0;
  return ok
    ? { id: "chrome", status: "ok", required: false, detail: `HyperFrames Chrome found in ${dir}` }
    : { id: "chrome", status: "warn", required: false, detail: "HyperFrames downloads chrome-headless-shell on the first render", hint: `npx -y hyperframes@${VERSIONS.hyperframes} browser --help` };
}

function hyperframesSkillsCheck(): Check {
  const places = [join(homedir(), ".agents", "skills", "hyperframes"), join(homedir(), ".claude", "skills", "hyperframes")];
  const found = places.find((p) => existsSync(join(p, "SKILL.md")));
  return found
    ? { id: "hyperframes-skills", status: "ok", required: false, detail: `found in ${found}` }
    : {
        id: "hyperframes-skills",
        status: "warn",
        required: false,
        detail: "HyperFrames authoring skills are not installed; compositions still render without them",
        hint: `npx -y hyperframes@${VERSIONS.hyperframes} skills update (the developer runs it; it writes to their skills folders)`,
      };
}

/** Rust and the libraries FFrames links, for 3D films only (workflows/film.md). */
async function filmChecks(): Promise<Check[]> {
  const [rust, libs] = await Promise.all([
    versionCheck("rust", ["cargo", "--version"], { required: false, min: VERSIONS.rustMin, hint: "Only for 3D films: https://rustup.rs (the developer installs it)" }),
    run(["pkg-config", "--exists", "x264"], { timeoutMs: PROBE_TIMEOUT_MS }),
  ]);
  return [
    rust,
    libs.code === 0
      ? { id: "film-libraries", status: "ok", required: false, detail: "pkg-config finds x264" }
      : { id: "film-libraries", status: "warn", required: false, detail: "pkg-config or x264 is missing; only 3D films need them", hint: "brew install pkg-config x264 x265 opus nasm ninja" },
  ];
}

async function xcodeCheck(): Promise<Check> {
  const r = await run(["xcodebuild", "-version"], { timeoutMs: PROBE_TIMEOUT_MS });
  if (r.code !== 0) {
    return { id: "xcode", status: "fail", required: true, detail: "xcodebuild is not available", hint: "Install Xcode, then: sudo xcode-select -s /Applications/Xcode.app" };
  }
  const version = extractVersion(r.stdout) ?? "unknown";
  return { id: "xcode", status: "ok", required: true, version, detail: r.stdout.split("\n")[0] ?? "" };
}

async function simRuntimesCheck(): Promise<{ check: Check; runtimes: SimRuntime[] }> {
  const r = await run(["xcrun", "simctl", "list", "runtimes", "-j"], { timeoutMs: PROBE_TIMEOUT_MS });
  if (r.code !== 0) {
    return { runtimes: [], check: { id: "ios-simulator", status: "fail", required: true, detail: "xcrun simctl is not available", hint: "Install Xcode and an iOS Simulator runtime" } };
  }
  const runtimes = parseIosRuntimes(r.stdout);
  const available = runtimes.filter((rt) => rt.available).map((rt) => rt.version);
  return {
    runtimes,
    check:
      available.length > 0
        ? { id: "ios-simulator", status: "ok", required: true, detail: `iOS runtimes: ${available.join(", ")}` }
        : { id: "ios-simulator", status: "fail", required: true, detail: "no available iOS Simulator runtime", hint: "xcodebuild -downloadPlatform iOS" },
  };
}

async function bootedCheck(): Promise<Check> {
  const r = await run(["xcrun", "simctl", "list", "devices", "booted", "-j"], { timeoutMs: PROBE_TIMEOUT_MS });
  if (r.code !== 0) return { id: "booted-simulator", status: "warn", required: false, detail: "could not list booted simulators" };
  const names = parseBootedDevices(r.stdout);
  return { id: "booted-simulator", status: "ok", required: false, detail: names.length > 0 ? `booted: ${names.join(", ")}` : "no simulator booted; capture boots one" };
}

async function diskCheck(path: string): Promise<Check> {
  const r = await run(["df", "-k", path], { timeoutMs: PROBE_TIMEOUT_MS });
  const fields = r.stdout.trim().split("\n").at(-1)?.split(/\s+/) ?? [];
  const availKb = Number(fields[3]);
  if (r.code !== 0 || !Number.isFinite(availKb)) return { id: "disk", status: "warn", required: false, detail: "could not read free disk space" };
  const bytes = availKb * 1024;
  const gb = (bytes / 1024 ** 3).toFixed(1);
  if (bytes < DISK_FAIL_BYTES) return { id: "disk", status: "fail", required: true, detail: `${gb} GB free; renders need room for frame caches`, hint: "Free disk space" };
  if (bytes < DISK_WARN_BYTES) return { id: "disk", status: "warn", required: true, detail: `${gb} GB free; HyperFrames' frame cache alone used ~230 MB for an 8 s clip` };
  return { id: "disk", status: "ok", required: true, detail: `${gb} GB free` };
}

function paidKeysCheck(dirs: string[]): Check {
  const inProcess = Object.keys(process.env).filter((k) => process.env[k] && isPaidProviderKey(k));
  const fromFiles: string[] = [];
  for (const dir of new Set(dirs)) {
    for (const file of safeReaddir(dir).filter((f) => f === ".env" || f.startsWith(".env."))) {
      const path = join(dir, file);
      try {
        if (!statSync(path).isFile()) continue;
        const keys = paidKeysInDotenv(readFileSync(path, "utf8"));
        if (keys.length > 0) fromFiles.push(`${path} (${keys.join(", ")})`);
      } catch {
        // Unreadable file: skip.
      }
    }
  }
  if (fromFiles.length > 0) {
    return {
      id: "paid-provider-keys",
      status: "warn",
      required: false,
      detail: `paid-provider keys in dotenv files that tools may load on their own: ${fromFiles.join("; ")}`,
      hint: "Keep productions out of these directories, or move the keys out of the dotenv files",
    };
  }
  const note = inProcess.length > 0 ? `; ${inProcess.join(", ")} set in the shell and stripped before every tool call` : "";
  return { id: "paid-provider-keys", status: "ok", required: false, detail: `no paid-provider keys in dotenv files${note}` };
}

// ---------------------------------------------------------------- app checks

function findSimulatorApps(appRoot: string, framework: Framework): string[] {
  const dirs =
    framework === "flutter"
      ? [join(appRoot, "build", "ios", "iphonesimulator")]
      : safeReaddir(join(appRoot, "ios", "build", "Build", "Products"))
          .filter((d) => d.endsWith("-iphonesimulator"))
          .map((d) => join(appRoot, "ios", "build", "Build", "Products", d));
  return dirs.flatMap((dir) => safeReaddir(dir).filter((f) => f.endsWith(".app")).map((f) => join(dir, f)));
}

function iosBundleIds(appRoot: string, framework: Framework): string[] {
  if (framework === "expo") {
    try {
      const app = JSON.parse(readFileSync(join(appRoot, "app.json"), "utf8")) as { expo?: { ios?: { bundleIdentifier?: string } } };
      const id = app.expo?.ios?.bundleIdentifier;
      if (id) return [id];
    } catch {
      // Fall back to the native project.
    }
  }
  const iosDir = join(appRoot, "ios");
  return safeReaddir(iosDir)
    .filter((f) => f.endsWith(".xcodeproj"))
    .flatMap((proj) => {
      try {
        return bundleIdsFromPbxproj(readFileSync(join(iosDir, proj, "project.pbxproj"), "utf8"));
      } catch {
        return [];
      }
    });
}

async function appChecks(appRoot: string, runtimes: Promise<SimRuntime[]>): Promise<Check[]> {
  if (!existsSync(appRoot) || !statSync(appRoot).isDirectory()) {
    return [{ id: "app", status: "fail", required: true, detail: `app root not found: ${appRoot}` }];
  }
  const framework = detectFramework(appRoot);
  const checks: Check[] = [{ id: "app", status: "ok", required: true, detail: `${appRoot} (framework: ${framework})` }];

  const ids = [...new Set(iosBundleIds(appRoot, framework))];
  checks.push(
    ids.length > 0
      ? { id: "app-bundle-id", status: "ok", required: false, detail: `iOS bundle id: ${ids.join(", ")}`, hint: "Android ids (Maestro appId) can differ; use the iOS one for simulator capture" }
      : { id: "app-bundle-id", status: "warn", required: false, detail: "could not find the iOS bundle id; set it in app.yaml" },
  );

  const apps = findSimulatorApps(appRoot, framework);
  if (apps.length === 0) {
    checks.push({ id: "app-simulator-build", status: "warn", required: false, detail: "no simulator build found; build one before capture" });
  } else {
    const [rts, archsPerApp] = await Promise.all([runtimes, Promise.all(apps.map(executableArchs))]);
    apps.forEach((app, i) => {
      const archs = archsPerApp[i] ?? [];
      const warning = archWarning(archs, rts, process.arch);
      if (archs.length === 0) {
        checks.push({ id: "app-simulator-build", status: "warn", required: false, detail: `${app}: could not read its architecture` });
      } else if (warning) {
        checks.push({ id: "app-simulator-build", status: "warn", required: false, detail: `${app}: ${warning}` });
      } else {
        checks.push({ id: "app-simulator-build", status: "ok", required: false, detail: `${app} (${archs.join("+")})` });
      }
    });
  }

  checks.push(...(await configCheck(join(appRoot, ".app-launch", "app.yaml"))));
  return checks;
}

export async function configCheck(path: string): Promise<Check[]> {
  if (!existsSync(path)) return [{ id: "app-config", status: "warn", required: false, detail: "no .app-launch/app.yaml yet", hint: "Run the onboard workflow" }];
  const { config, errors, warnings } = await loadConfig(path);
  if (errors.length > 0 || !config) {
    const first = errors.slice(0, 3).map((e) => `${e.path}: ${e.message}`).join("; ");
    return [{ id: "app-config", status: "warn", required: false, detail: `${path} has ${errors.length} error(s): ${first}`, hint: `bun scripts/config.ts validate ${path}` }];
  }
  const note = warnings.length > 0 ? `; ${warnings.length} warning(s): ${warnings.map((w) => w.message).join("; ")}` : "";
  const out: Check[] = [{ id: "app-config", status: "ok", required: false, detail: `${path} is valid${note}` }];
  out.push(await appAgentDeviceCheck(config.capture.agentDevice, config.capture.recorder === "agent-device" || config.demo.scenarios.some((s) => s.runner === "scene")));
  out.push(demoModeCheck(config));
  return out;
}

/**
 * How the demo is made repeatable (demo.mode) and what the last repeat checks said
 * (`captures/<id>/repeat.json`, written by capture --repeat). Reads only.
 */
export function demoModeCheck(config: AppConfig): Check {
  const mode = config.demo.mode;
  if (!mode) {
    return {
      id: "app-demo-mode",
      status: "warn",
      required: false,
      detail: "app.yaml does not say how the demo is made repeatable (demo.mode); takes may differ",
      hint: "Ask the developer for their demo build or emulator command (onboard.md, \"Make the demo repeatable\")",
    };
  }
  const repeats = config.demo.scenarios.flatMap((s) => {
    try {
      const r = JSON.parse(readFileSync(join(config.configDir, "captures", s.id, "repeat.json"), "utf8")) as { stable?: boolean };
      return [{ id: s.id, stable: r.stable === true }];
    } catch {
      return [];
    }
  });
  const unstable = repeats.filter((r) => !r.stable).map((r) => r.id);
  const checked = repeats.length > 0 ? `; repeat check: ${repeats.length - unstable.length}/${repeats.length} stable${unstable.length > 0 ? ` (unstable: ${unstable.join(", ")})` : ""}` : "; no repeat check yet";
  const built = mode.build && config.demo.ios.appPath && !existsSync(config.demo.ios.appPath) ? "; the demo app is not built yet" : "";
  // Seed is a warning until a repeat check shows it holds still anyway.
  const proven = repeats.length > 0 && unstable.length === 0;
  const warn = (mode.kind === "seed" && !proven) || unstable.length > 0 || built !== "";
  return {
    id: "app-demo-mode",
    status: warn ? "warn" : "ok",
    required: false,
    detail: `demo.mode: ${mode.kind}${mode.kind === "seed" ? " (live services: the least repeatable)" : ""}${built}${checked}`,
    ...(built ? { hint: "bun scripts/capture.ts <app> --build" } : repeats.length === 0 || unstable.length > 0 ? { hint: "bun scripts/capture.ts <app> --repeat (records each scenario twice and compares)" } : {}),
  };
}

/**
 * The agent-device capture will run, as app.yaml spells it: a bundled binary off PATH, or a
 * launcher (`npx agent-device`). Everything before the first flag is the command. Required
 * when scenes or the agent-device recorder use it.
 */
export async function appAgentDeviceCheck(prefix: string[], needed: boolean): Promise<Check> {
  const firstFlag = prefix.findIndex((p) => p.startsWith("-"));
  const command = firstFlag === -1 ? prefix : prefix.slice(0, firstFlag);
  return versionCheck("app-agent-device", [...command, "--version"], {
    required: needed,
    min: VERSIONS.agentDeviceMin,
    hint: needed ? "Scenes (runner: scene) and the agent-device recorder need it: fix capture.agentDevice in app.yaml, or install agent-device" : "Only needed for scenes, the agent-device recorder and end-state checks",
  });
}

async function executableArchs(appPath: string): Promise<string[]> {
  const plist = await run(["plutil", "-extract", "CFBundleExecutable", "raw", join(appPath, "Info.plist")], { timeoutMs: PROBE_TIMEOUT_MS });
  if (plist.code !== 0) return [];
  const lipo = await run(["lipo", "-archs", join(appPath, plist.stdout.trim())], { timeoutMs: PROBE_TIMEOUT_MS });
  return lipo.code === 0 ? lipo.stdout.trim().split(/\s+/).filter(Boolean) : [];
}

// ---------------------------------------------------------------- main

export async function doctor(options: { appRoot?: string; cwd?: string } = {}): Promise<Report> {
  const started = performance.now();
  const cwd = options.cwd ?? process.cwd();
  const runtimes = simRuntimesCheck();
  const pending: Promise<Check | Check[]>[] = [
    Promise.resolve(bunCheck()),
    versionCheck("node", ["node", "--version"], { required: true, min: VERSIONS.nodeMin, hint: `Install Node >= ${VERSIONS.nodeMin} (HyperFrames needs it)` }),
    versionCheck("npx", ["npx", "--version"], { required: true, hint: "npx ships with Node; HyperFrames runs through it" }),
    versionCheck("ffmpeg", ["ffmpeg", "-version"], { required: true, hint: "brew install ffmpeg" }),
    versionCheck("ffprobe", ["ffprobe", "-version"], { required: true, hint: "brew install ffmpeg" }),
    Promise.resolve(hyperframesCheck()),
    Promise.resolve(chromeCheck()),
    Promise.resolve(hyperframesSkillsCheck()),
    xcodeCheck(),
    runtimes.then((r) => r.check),
    bootedCheck(),
    versionCheck("agent-device", ["agent-device", "--version"], {
      required: false,
      min: VERSIONS.agentDeviceMin,
      hint: "npm i -g agent-device@latest (needed for runner: scene and the agent-device recorder; also verifies scenario end states)",
    }),
    filmChecks(),
    diskCheck(options.appRoot ?? cwd),
    Promise.resolve(paidKeysCheck(options.appRoot ? [cwd, options.appRoot, join(options.appRoot, ".app-launch")] : [cwd])),
  ];
  if (options.appRoot) pending.push(appChecks(options.appRoot, runtimes.then((r) => r.runtimes)));

  let checks = (await Promise.all(pending)).flat();
  // One tool, one verdict: when app.yaml says which agent-device to use, that check stands for it.
  if (checks.some((c) => c.id === "app-agent-device")) checks = checks.filter((c) => c.id !== "agent-device");
  return {
    schemaVersion: 1,
    ok: checks.every((c) => !(c.required && c.status === "fail")),
    platform: "ios",
    durationMs: Math.round(performance.now() - started),
    checks,
  };
}

export function parseArgs(argv: string[]): { appRoot?: string } {
  const out: { appRoot?: string } = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--app") {
      const value = argv[++i];
      if (!value) throw new Error("--app needs a path");
      out.appRoot = resolve(value);
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return out;
}

if (import.meta.main) {
  let args: { appRoot?: string };
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(JSON.stringify({ error: (error as Error).message, usage: "bun scripts/doctor.ts [--app <app-root>]" }));
    process.exit(2);
  }
  const report = await doctor(args);
  await finish(report, report.ok ? 0 : 1);
}
