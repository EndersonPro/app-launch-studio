#!/usr/bin/env bun
/**
 * capture: records each demo scenario on the iOS Simulator (or imports its recording).
 *
 *   bun scripts/capture.ts <app-root | app.yaml> [--scenario <id>]... [--force] [--install] [--build] [--repeat]
 *
 * --build runs demo.mode.build (the demo app into demo.ios.appPath) first, then installs it.
 * --repeat records a second take of each recorded scenario into `captures/<id>/repeat/` and
 * compares the two (`repeat.json`): the check that the demo is repeatable. Then `ok` still
 * speaks for the captures, `stable` for the comparison, and the exit code is 1 when either fails.
 *
 * For a `command` scenario: reset (off camera) → start recording → lead-in → run the
 * scenario command (argv, its cwd, its timeout) → hold → stop recording → verify → probe.
 * An `e2e` scenario runs an e2e.com test that films itself (lib/e2e.ts).
 * An `import` scenario copies the given file instead. Results go to
 * `<app.yaml folder>/captures/<scenario>/`: raw.mp4 (or raw.mov), start.png, end.png,
 * manifest.json and events.json. A scenario whose inputs have not changed is reused
 * (cache key in the manifest) unless --force.
 *
 * Prints one JSON summary. Exit 0 when every selected scenario is captured, 1 otherwise,
 * 2 on bad arguments or an unusable config.
 */
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { type AppConfig, type CommandSpec, configPathFor, expandEnv, loadConfig, type Scenario } from "./lib/config.ts";
import { agentDeviceRecorder, listDevices, lockDevice, pickDevice, type Recorder, type SimDevice, simctlRecorder } from "./lib/device.ts";
import { activeWindow, extractFrame, frameSimilarity, probe, sceneChanges, type VideoInfo } from "./lib/media.ts";
import { readRun, type E2eSpec, type E2eSteps } from "./lib/e2e.ts";
import { finish } from "./lib/output.ts";
import { compareTakes, type RepeatReport } from "./lib/repeat.ts";
import { meaningfulTail, redactValues, run } from "./lib/run.ts";
import { runScene, type SceneSpec } from "./lib/scene.ts";

/** Bump when the capture procedure changes in a way that should invalidate old captures. */
export const CAPTURE_VERSION = 2;

/** Files referenced by command arguments are hashed into the cache key up to this size. */
const HASHED_ARG_MAX_BYTES = 5 * 1024 * 1024;

export interface CaptureEvent {
  /** Seconds since the recording was requested (negative = before). */
  t: number;
  event: string;
  detail?: string;
}

export interface CaptureManifest {
  schemaVersion: 1;
  scenarioId: string;
  status: "ok" | "failed";
  error?: string;
  cacheKey: string;
  capturedAt: string;
  runner: Scenario["runner"];
  recorder?: Recorder["kind"];
  device?: { udid: string; name: string; runtime: string; locale?: string };
  file: string;
  video?: VideoInfo;
  /** First/last visual change and the suggested trim (seconds in the file). */
  window?: { firstChange: number | null; lastChange: number | null; trimIn: number; trimOut: number };
  command?: { exitCode: number | null; timedOut: boolean; durationSeconds: number };
  verify?: { selector: string; visible: boolean | null };
}

export interface ScenarioResult {
  id: string;
  status: "ok" | "failed" | "cached";
  dir: string;
  error?: string;
  /** --repeat: the second take against the first. */
  repeat?: { stable: boolean; reasons: string[] } | { error: string };
}

// ---------------------------------------------------------------- cache key

/** SHA-256 of a file, streamed. */
export async function hashFile(path: string): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(path).stream()) hasher.update(chunk);
  return hasher.digest("hex");
}

/** Identity of the app build: version strings plus a hash of the executable. */
export async function buildIdentity(appPath: string | undefined): Promise<string> {
  if (!appPath || !existsSync(appPath)) return "no-build";
  const plist = join(appPath, "Info.plist");
  const read = async (key: string) => (await run(["plutil", "-extract", key, "raw", plist], { timeoutMs: 5000 })).stdout.trim();
  const [exe, version, build] = await Promise.all([read("CFBundleExecutable"), read("CFBundleShortVersionString"), read("CFBundleVersion")]);
  // An unreadable plist names no executable: never hash the bundle folder itself.
  const exePath = exe ? join(appPath, exe) : "";
  return `${version}+${build}:${exePath && existsSync(exePath) && statSync(exePath).isFile() ? await hashFile(exePath) : "unknown"}`;
}

/**
 * Hashes of files a command names in its arguments (a Maestro flow, a script), so editing
 * them invalidates the capture. Only regular files under a size limit are read.
 */
export async function argumentFileHashes(spec: CommandSpec | undefined): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const arg of spec?.command.slice(1) ?? []) {
    const path = isAbsolute(arg) ? arg : resolve(spec?.cwd ?? ".", arg);
    try {
      const st = statSync(path);
      if (st.isFile() && st.size <= HASHED_ARG_MAX_BYTES) out[arg] = await hashFile(path);
    } catch {
      // Not a file: a flag or a word.
    }
  }
  return out;
}

/**
 * What of a scene changes the footage: the steps as written (without timeouts and the
 * optional flag, which only matter when a step fails), the cwd and env names. Paths are
 * relative to app.yaml's folder, so a moved or cloned repo keeps its captures.
 */
export function sceneKey(scene: SceneSpec, configDir: string) {
  const rel = (p: string) => relative(configDir, p) || ".";
  return {
    // Marks only name moments of the footage: renaming one never recaptures.
    steps: scene.steps.map(({ optional: _o, mark: _m, ...step }) => {
      if (step.action === "maestro") return { ...step, flow: rel(step.flow) };
      if (step.action === "replay") return { ...step, script: rel(step.script) };
      if (step.action === "wait" || step.action === "waitText") {
        const { timeoutMs: _t, ...rest } = step;
        return rest;
      }
      return step;
    }),
    cwd: rel(scene.cwd),
    env: Object.keys(scene.env).sort(),
  };
}

/**
 * Content hashes of the files a scene runs (keyed relative to app.yaml), so editing one
 * recaptures: Maestro flows, replay scripts, and files named in a run step's arguments.
 */
export async function sceneFileHashes(scene: SceneSpec, configDir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const add = async (path: string) => {
    const name = relative(configDir, path);
    try {
      out[name] = await hashFile(path);
    } catch {
      out[name] = "missing";
    }
  };
  for (const step of scene.steps) {
    if (step.action === "maestro") await add(step.flow);
    else if (step.action === "replay") await add(step.script);
    else if (step.action === "run") {
      // argv[0] counts too: `./scripts/e2e.sh` is the script itself.
      const files = await argumentFileHashes({ command: ["", ...step.argv], cwd: scene.cwd, timeoutSeconds: 0, env: {} });
      for (const [arg, hash] of Object.entries(files)) out[relative(configDir, isAbsolute(arg) ? arg : resolve(scene.cwd, arg))] = hash;
    }
  }
  return out;
}

/**
 * Hashes of what an e2e test is made of: everything in its project but installed packages, dot
 * folders (results) and other tests. A file it imports from outside is not seen: --force then.
 */
export async function e2eFileHashes(spec: E2eSpec): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for await (const file of new Bun.Glob("**/*").scan({ cwd: spec.cwd, onlyFiles: true })) {
    if (/(^|\/)node_modules\//.test(file) || (/\.e2e\.[a-z]+$/.test(file) && file !== spec.test)) continue;
    out[file] = await hashFile(join(spec.cwd, file));
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
}

export interface KeyInputs {
  scenario: Scenario;
  config: AppConfig;
  /** Command scenarios only. */
  device?: SimDevice;
  build?: string;
  /** Hashes of files named by reset, setup and the scenario command. */
  files?: Record<string, Record<string, string>>;
  /** Import scenarios only: hash of the imported file. */
  importHash?: string;
  /** Simulator language, region and keyboards (simulatorLocale). */
  locale?: string;
}

/**
 * Hash of everything that changes what a capture shows. Env values are left out (names and
 * references count), and so are copy, music and CTA, which live elsewhere: editing them
 * never forces a recapture.
 */
export function cacheKey(k: KeyInputs): string {
  const cmd = (c?: CommandSpec) => (c ? { command: c.command, cwd: c.cwd, env: Object.keys(c.env).sort() } : null);
  const { scenario, config } = k;
  const material =
    scenario.runner === "import"
      ? { v: CAPTURE_VERSION, id: scenario.id, runner: "import", importHash: k.importHash ?? null, leadIn: scenario.leadInSeconds, hold: scenario.holdSeconds }
      : {
          v: CAPTURE_VERSION,
          id: scenario.id,
          runner: scenario.runner,
          // A scene's steps are hashed as written; a command's argv and its env names.
          ...(scenario.scene
            ? { scene: sceneKey(scenario.scene, config.configDir) }
            : scenario.e2e
              ? { e2e: { cwd: relative(config.configDir, scenario.e2e.cwd) || ".", test: scenario.e2e.test, target: scenario.e2e.target, env: Object.keys(scenario.e2e.env).sort() } }
              : { run: cmd(scenario.run) }),
          leadIn: scenario.leadInSeconds,
          hold: scenario.holdSeconds,
          verify: scenario.verifySelector ?? null,
          reset: cmd(config.demo.reset),
          setup: cmd(config.demo.setup),
          files: k.files ?? {},
          bundleId: config.demo.ios.bundleId,
          appearance: config.demo.ios.appearance ?? null,
          recorder: config.capture.recorder,
          codec: config.capture.recorder === "simctl" ? config.capture.codec : null,
          device: k.device ? { udid: k.device.udid, runtime: k.device.runtime } : null,
          build: k.build ?? "no-build",
          ...(k.locale ? { locale: k.locale } : {}),
        };
  return new Bun.CryptoHasher("sha256").update(JSON.stringify(material)).digest("hex");
}

// ---------------------------------------------------------------- helpers

async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  const tmp = `${path}.tmp-${process.pid}`;
  await Bun.write(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, path);
}

async function readManifest(dir: string): Promise<CaptureManifest | null> {
  try {
    return (await Bun.file(join(dir, "manifest.json")).json()) as CaptureManifest;
  } catch {
    return null;
  }
}

/** Runs a configured command with its env references filled in. */
async function runCommand(spec: CommandSpec, udid?: string) {
  const { env, missing, refused } = expandEnv(spec.env);
  if (refused.length > 0) throw new Error(`refused paid-provider keys: ${refused.join(", ")}`);
  if (missing.length > 0) throw new Error(`missing environment variables: ${missing.join(", ")} (set them before capturing)`);
  // Like scene steps, commands that drive the simulator learn which one it is.
  return run(spec.command, { cwd: spec.cwd, timeoutMs: spec.timeoutSeconds * 1000, env: udid ? { ...env, SIMULATOR_UDID: udid } : env });
}

function describeFailure(label: string, r: Awaited<ReturnType<typeof run>>, env: Record<string, string> = {}): string {
  if (r.error) return `${label} could not start: ${r.error}`;
  // Env values are redacted before anything is trimmed, so a secret is matched whole.
  // Tools close with banners and boxes (Maestro's "Run your flows on Maestro Cloud"): keep
  // the last lines that say something, not the decoration.
  const tail = meaningfulTail(redactValues(`${r.stdout}\n${r.stderr}`, env), 6);
  if (r.timedOut) return `${label} timed out${tail ? `: ${tail}` : ""}`;
  return `${label} exited with ${r.code}${tail ? `: ${tail}` : ""}`;
}

async function finishCapture(dir: string, file: string, scenario: Scenario, manifest: CaptureManifest): Promise<CaptureManifest> {
  const video = await probe(file);
  const changes = await sceneChanges(file);
  // The last frame, not the container end, bounds the cut: seeking past it shows nothing.
  const window = activeWindow(changes, Math.min(video.duration, video.lastFrameTime + 1 / Math.max(video.nominalFps, 1)), scenario.leadInSeconds, scenario.holdSeconds);
  await extractFrame(file, window.trimIn, join(dir, "start.png"));
  await extractFrame(file, Math.min(Math.max(window.trimIn, window.trimOut - 0.05), video.lastFrameTime), join(dir, "end.png"));
  return { ...manifest, video, window };
}

/** Removes what a previous attempt left, so a failure can never look like a valid cached capture. */
function clearScenarioDir(dir: string): void {
  for (const f of ["manifest.json", "events.json", "e2e.json", "start.png", "end.png", "raw.mp4", "raw.mov", "raw.partial.mp4", "raw.partial.mov"]) rmSync(join(dir, f), { force: true });
  // A repeat report compares against the take it was made with: a new take makes it stale.
  rmSync(join(dir, "repeat.json"), { force: true });
  rmSync(join(dir, "repeat"), { recursive: true, force: true });
}

// ---------------------------------------------------------------- one scenario

async function captureImport(scenario: Scenario, dir: string, key: string): Promise<CaptureManifest> {
  const source = scenario.file as string;
  const ext = extname(source).toLowerCase() || ".mp4";
  const file = join(dir, `raw${ext}`);
  const tmp = join(dir, `raw.partial${ext}`);
  copyFileSync(source, tmp); // the original quality is kept: no re-encode
  const base: CaptureManifest = { schemaVersion: 1, scenarioId: scenario.id, status: "ok", cacheKey: key, capturedAt: new Date().toISOString(), runner: "import", file: `raw${ext}` };
  try {
    const manifest = await finishCapture(dir, tmp, scenario, base);
    renameSync(tmp, file);
    return manifest;
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** Where e2e's own agent-device process keeps its state: other test runs on this machine keep theirs. */
const E2E_DRIVER_STATE = join(homedir(), ".cache", "app-launch-studio", "agent-device-e2e");

/** Runs a scenario's e2e.com test and takes the recording and the step times from its report. */
async function captureE2e(
  scenario: Scenario,
  dir: string,
  key: string,
  ctx: Pick<TakeContext, "config" | "device" | "locale" | "session">,
): Promise<{ manifest: CaptureManifest; events: CaptureEvent[]; steps?: E2eSteps }> {
  const spec = scenario.e2e as E2eSpec;
  const base: CaptureManifest = {
    schemaVersion: 1,
    scenarioId: scenario.id,
    status: "ok",
    cacheKey: key,
    capturedAt: new Date().toISOString(),
    runner: "e2e",
    recorder: "agent-device",
    device: { udid: ctx.device.udid, name: ctx.device.name, runtime: ctx.device.runtime, ...(ctx.locale ? { locale: ctx.locale } : {}) },
    file: "raw.mp4",
  };
  const failed = (error: string) => ({ manifest: { ...base, status: "failed" as const, error }, events: [] });
  if (ctx.config.demo.reset) {
    const r = await runCommand(ctx.config.demo.reset, ctx.device.udid);
    if (r.code !== 0) return failed(describeFailure("reset", r, expandEnv(ctx.config.demo.reset.env).env));
  }
  // e2e drives the simulator through a session of its own, and a device has one session at a
  // time: let go of the one this capture opened. Never one it did not open.
  if (ctx.session.open) {
    const [tool, ...flags] = ctx.config.capture.agentDevice.map((p) => p.replaceAll("{udid}", ctx.device.udid)) as [string, ...string[]];
    await run([tool, ...flags, "close"], { timeoutMs: 30_000 });
    ctx.session.open = false;
  }
  // A folder of its own: the project's last report stays as the developer left it.
  const output = join(".e2e", "app-launch");
  const reportPath = join(spec.cwd, output, "report.json");
  rmSync(reportPath, { force: true });
  const started = performance.now();
  const r = await runCommand(
    {
      command: [join(spec.cwd, "node_modules", ".bin", "e2e"), "run", "--target", spec.target, "--device", ctx.device.udid, "--output", output, spec.test],
      cwd: spec.cwd,
      timeoutSeconds: spec.timeoutSeconds,
      env: {
        ...spec.env,
        APP_BUNDLE_ID: ctx.config.demo.ios.bundleId,
        E2E_TELEMETRY_DISABLED: "1",
        E2E_UPDATE_CHECK_DISABLED: "1",
        AGENT_DEVICE_STATE_DIR: E2E_DRIVER_STATE,
      },
    },
    ctx.device.udid,
  );
  const command = { exitCode: r.code, timedOut: r.timedOut, durationSeconds: round2((performance.now() - started) / 1000) };
  const values = expandEnv(spec.env).env;
  if (r.timedOut) {
    // Stopped mid-test, it may still hold the simulator: end its session (e2e names it so).
    await run([join(spec.cwd, "node_modules", ".bin", "agent-device"), "close", "--session", `e2e-${spec.target}-0`], { timeoutMs: 30_000, env: { AGENT_DEVICE_STATE_DIR: E2E_DRIVER_STATE } });
  }
  if (r.error || r.timedOut || !existsSync(reportPath)) return failed(describeFailure("e2e test", r, values));
  const tmp = join(dir, "raw.partial.mp4");
  try {
    const report = await Bun.file(reportPath).json();
    const recorded = readRun(report).recording;
    const results = join(spec.cwd, output, "results");
    const gestures = join(results, dirname(dirname(recorded)), "video", "video.gesture-telemetry.json");
    const run = readRun(report, existsSync(gestures) ? await Bun.file(gestures).json() : undefined);
    copyFileSync(join(results, run.recording), tmp);
    const manifest = await finishCapture(dir, tmp, scenario, { ...base, command });
    renameSync(tmp, join(dir, "raw.mp4"));
    return { manifest, events: run.events, steps: run.steps };
  } catch (e) {
    rmSync(tmp, { force: true });
    return failed(redactValues((e as Error).message, values));
  }
}

type TakeContext = {
  config: AppConfig;
  device: SimDevice;
  recorder: Recorder;
  verifier?: Recorder;
  locale?: string;
  /** Whether this run has an agent-device session open on the simulator. */
  session: { open: boolean };
};

/** Records one take of a scenario and writes its events, step names and manifest into `dir`. */
async function recordTake(scenario: Scenario, dir: string, key: string, ctx: TakeContext): Promise<{ manifest: CaptureManifest; events: CaptureEvent[] }> {
  if (scenario.runner !== "e2e") ctx.session.open = true;
  const take = scenario.runner === "e2e" ? await captureE2e(scenario, dir, key, ctx) : await captureCommand(scenario, dir, key, ctx);
  await writeJsonAtomic(join(dir, "events.json"), take.events);
  if ("steps" in take && take.steps) await writeJsonAtomic(join(dir, "e2e.json"), take.steps);
  await writeJsonAtomic(join(dir, "manifest.json"), take.manifest);
  return take;
}

async function captureCommand(
  scenario: Scenario,
  dir: string,
  key: string,
  ctx: { config: AppConfig; device: SimDevice; recorder: Recorder; verifier?: Recorder; locale?: string },
): Promise<{ manifest: CaptureManifest; events: CaptureEvent[] }> {
  const events: CaptureEvent[] = [];
  let t0 = performance.now();
  const mark = (event: string, detail?: string) => events.push({ t: Math.round((performance.now() - t0) / 10) / 100, event, ...(detail ? { detail } : {}) });
  const file = join(dir, "raw.mp4");
  const tmp = join(dir, "raw.partial.mp4");
  rmSync(tmp, { force: true });
  const base: CaptureManifest = {
    schemaVersion: 1,
    scenarioId: scenario.id,
    status: "ok",
    cacheKey: key,
    capturedAt: "", // set when the recording is requested
    runner: scenario.runner,
    recorder: ctx.recorder.kind,
    device: { udid: ctx.device.udid, name: ctx.device.name, runtime: ctx.device.runtime, ...(ctx.locale ? { locale: ctx.locale } : {}) },
    file: "raw.mp4",
  };

  if (ctx.config.demo.reset) {
    mark("reset.start");
    const r = await runCommand(ctx.config.demo.reset, ctx.device.udid);
    mark("reset.end", `exit ${r.code}`);
    if (r.code !== 0) return { manifest: { ...base, status: "failed", error: describeFailure("reset", r, expandEnv(ctx.config.demo.reset.env).env) }, events };
  }

  const spec = (scenario.scene ?? scenario.run) as CommandSpec | SceneSpec;
  // Check env before recording, so a missing variable does not leave a half capture.
  const envCheck = expandEnv(spec.env);
  if (envCheck.missing.length > 0 || envCheck.refused.length > 0) {
    return { manifest: { ...base, status: "failed", error: `scenario env: missing ${envCheck.missing.join(", ") || "none"}, refused ${envCheck.refused.join(", ") || "none"}` }, events };
  }

  // From here on, times are relative to the recording request; reset events become negative.
  const now = performance.now();
  for (const e of events) e.t = round2(e.t - (now - t0) / 1000);
  t0 = now;
  base.capturedAt = new Date().toISOString();
  mark("record.requested");
  let recording = false;
  let result: Awaited<ReturnType<typeof runCommand>> | undefined;
  let error: string | undefined;
  try {
    await ctx.recorder.start(tmp);
    recording = true;
    mark("record.ready");
    await Bun.sleep(scenario.leadInSeconds * 1000);
    if (scenario.scene) {
      mark("command.start", `scene, ${scenario.scene.steps.length} steps`);
      result = await runScene(scenario.scene, { udid: ctx.device.udid, agentDevice: ctx.config.capture.agentDevice, env: envCheck.env, mark });
    } else {
      mark("command.start", (spec as CommandSpec).command.join(" "));
      result = await runCommand(spec as CommandSpec, ctx.device.udid);
    }
    mark("command.end", `exit ${result.code}${result.timedOut ? " (timed out)" : ""}`);
    // A scene's stdout is its own step log; its stderr already names the failing step.
    if (result.code !== 0) error = describeFailure(scenario.scene ? "scene" : "scenario command", scenario.scene ? { ...result, stdout: "" } : result, envCheck.env);
    else await Bun.sleep(scenario.holdSeconds * 1000);
  } catch (e) {
    error = (e as Error).message;
  } finally {
    if (recording) {
      mark("record.stop_requested");
      try {
        await ctx.recorder.stop();
        mark("record.stopped");
      } catch (e) {
        error ??= (e as Error).message;
      }
    }
  }

  const command = result ? { exitCode: result.code, timedOut: result.timedOut, durationSeconds: round2(eventTime(events, "command.end") - eventTime(events, "command.start")) } : undefined;
  if (error || !existsSync(tmp)) {
    rmSync(tmp, { force: true });
    return { manifest: { ...base, status: "failed", error: error ?? "the recorder wrote no file", ...(command ? { command } : {}) }, events };
  }

  let verify: CaptureManifest["verify"];
  if (scenario.verifySelector) {
    const visible = ctx.verifier?.isVisible ? await ctx.verifier.isVisible(scenario.verifySelector) : undefined;
    verify = { selector: scenario.verifySelector, visible: visible ?? null };
    mark("verify", visible === undefined ? "unknown: no verifier or it could not answer" : String(visible));
  }
  // Probe the partial file first; only a fully checked capture takes the final name.
  let manifest: CaptureManifest;
  try {
    manifest = await finishCapture(dir, tmp, scenario, { ...base, ...(command ? { command } : {}), ...(verify ? { verify } : {}) });
  } catch (e) {
    rmSync(tmp, { force: true });
    return { manifest: { ...base, status: "failed", error: `the recording is not usable: ${(e as Error).message}`, ...(command ? { command } : {}) }, events };
  }
  renameSync(tmp, file);
  if (verify?.visible === false) return { manifest: { ...manifest, status: "failed", error: `end state not reached: ${verify.selector} is not visible` }, events };
  return { manifest, events };
}

function eventTime(events: CaptureEvent[], name: string): number {
  return events.find((e) => e.event === name)?.t ?? 0;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

// ---------------------------------------------------------------- main

/** Seams for tests: the device list and the recorders. */
export interface CaptureDeps {
  listDevices: () => Promise<SimDevice[]>;
  recorder: (config: AppConfig, device: SimDevice) => Recorder;
  verifier: (config: AppConfig, device: SimDevice) => Recorder | undefined;
  /** Language, region and keyboards of the simulator: they change what the footage shows. */
  deviceLocale?: (device: SimDevice) => Promise<string>;
}

/**
 * AppleLanguages, AppleLocale and AppleKeyboards of a simulator, read with simctl (no UI).
 * A key that was never set reads as "unset"; any other failure throws, so a flaky read never
 * turns into a different cache key.
 */
export async function simulatorLocale(udid: string): Promise<string> {
  const parts = await Promise.all(
    ["AppleLanguages", "AppleLocale", "AppleKeyboards"].map(async (key) => {
      const r = await run(["xcrun", "simctl", "spawn", udid, "defaults", "read", "-g", key], { timeoutMs: 15_000 });
      return defaultsValue(key, r);
    }),
  );
  return parts.join(" | ");
}

export function defaultsValue(key: string, r: { code: number | null; stdout: string; stderr: string; timedOut?: boolean }): string {
  if (r.code === 0) return r.stdout.replace(/\s+/g, " ").trim();
  if (!r.timedOut && /does not exist/.test(r.stderr)) return "unset";
  throw new Error(`could not read the simulator's ${key} (${r.timedOut ? "timed out" : `exit ${r.code}`}): ${r.stderr.trim().slice(-200)}`);
}

const defaultDeps: CaptureDeps = {
  deviceLocale: (device) => simulatorLocale(device.udid),
  listDevices,
  recorder: (config, device) =>
    config.capture.recorder === "agent-device"
      ? agentDeviceRecorder(config.capture.agentDevice, device.udid, config.demo.ios.bundleId)
      : simctlRecorder(device.udid, config.capture.codec),
  // Verifying needs agent-device; without it the end state is reported as unknown.
  verifier: (config, device) =>
    config.capture.recorder === "agent-device" || Bun.which(config.capture.agentDevice[0] ?? "") !== null
      ? agentDeviceRecorder(config.capture.agentDevice, device.udid, config.demo.ios.bundleId)
      : undefined,
};

export async function capture(
  options: { configPath: string; only?: string[]; force?: boolean; install?: boolean; build?: boolean; repeat?: boolean },
  deps: CaptureDeps = defaultDeps,
): Promise<{ ok: boolean; results: ScenarioResult[]; error?: string; stable?: boolean; note?: string }> {
  const loaded = await loadConfig(options.configPath);
  if (!loaded.config) return { ok: false, results: [], error: `invalid config: ${loaded.errors.map((e) => `${e.path} ${e.message}`).join("; ")}` };
  const config = loaded.config;
  const unknown = (options.only ?? []).filter((id) => !config.demo.scenarios.some((s) => s.id === id));
  if (unknown.length > 0) return { ok: false, results: [], error: `unknown scenario(s): ${unknown.join(", ")}` };
  const scenarios = config.demo.scenarios.filter((s) => !options.only?.length || options.only.includes(s.id));
  const results: ScenarioResult[] = [];
  const capturesDir = join(config.configDir, "captures");

  if (options.build && !config.demo.mode?.build) return { ok: false, results, error: "--build needs demo.mode.build in app.yaml (the command that builds the demo app)" };
  /** Builds the demo app; called once the cheap checks (tools, ready, device) have passed. */
  const buildDemo = async (): Promise<string | undefined> => {
    const build = config.demo.mode?.build as CommandSpec;
    const r = await runCommand(build);
    if (r.code !== 0) return describeFailure("demo build", r, expandEnv(build.env).env);
    if (!config.demo.ios.appPath || !existsSync(config.demo.ios.appPath)) return `the demo build finished but wrote no app at ${config.demo.ios.appPath}`;
    return undefined;
  };
  const install = options.install || options.build;

  const needsDevice = scenarios.some((s) => s.runner !== "import");
  let device: SimDevice | undefined;
  let recorder: Recorder | undefined;
  let verifier: Recorder | undefined;
  let release: (() => void) | undefined;
  let build = "no-build";
  let locale: string | undefined;
  const session = { open: false };

  try {
    if (needsDevice) {
      const tool = config.capture.agentDevice[0] ?? "";
      if (scenarios.some((s) => s.runner === "scene") && !(isAbsolute(tool) ? existsSync(tool) : Bun.which(tool))) {
        return { ok: false, results, error: `scene scenarios run through agent-device, and "${tool}" was not found; set capture.agentDevice in app.yaml` };
      }
      const notInstalled = scenarios.find((s) => s.e2e && !existsSync(join(s.e2e.cwd, "node_modules", ".bin", "e2e")));
      if (notInstalled) return { ok: false, results, error: `scenario "${notInstalled.id}" runs an e2e.com test, and e2e is not installed in ${notInstalled.e2e?.cwd}: run npm install there` };
      if (scenarios.some((s) => s.scene?.steps.some((st) => st.action === "maestro")) && !Bun.which("maestro")) {
        return { ok: false, results, error: "a scene runs a Maestro flow, and maestro is not on PATH" };
      }
      for (const s of scenarios) {
        for (const st of s.scene?.steps ?? []) {
          if (st.action !== "run") continue;
          const exe = st.argv[0] ?? "";
          const found = exe.includes("/") ? existsSync(isAbsolute(exe) ? exe : resolve(s.scene?.cwd ?? ".", exe)) : Bun.which(exe) !== null;
          if (!found) return { ok: false, results, error: `scene "${s.id}" runs "${exe}", which was not found` };
        }
      }
      if (config.demo.ready) {
        const r = await runCommand(config.demo.ready);
        if (r.code !== 0) return { ok: false, results, error: `demo environment is not ready (${describeFailure("ready check", r, expandEnv(config.demo.ready.env).env)}); see ONBOARDING notes` };
      }
      device = pickDevice(await deps.listDevices(), config.demo.ios.device);
      if (device.state !== "Booted") return { ok: false, results, error: `simulator ${device.name} (${device.udid}) is not booted` };
      release = lockDevice(device.udid);
      if (options.build) {
        const failed = await buildDemo();
        if (failed) return { ok: false, results, error: failed };
      }
      recorder = deps.recorder(config, device);
      verifier = deps.verifier(config, device);
      build = await buildIdentity(config.demo.ios.appPath);
      session.open = Boolean((install && config.demo.ios.appPath) || config.demo.ios.appearance);
      if (install && config.demo.ios.appPath) await recorder.install?.(config.demo.ios.appPath);
      if (config.demo.ios.appearance) await recorder.setAppearance?.(config.demo.ios.appearance);
      if (config.demo.setup) {
        const r = await runCommand(config.demo.setup, device.udid);
        if (r.code !== 0) return { ok: false, results, error: describeFailure("setup", r, expandEnv(config.demo.setup.env).env) };
      }
      // After setup, which may set the language; reset and scenarios must not change it.
      try {
        locale = await deps.deviceLocale?.(device);
      } catch (e) {
        return { ok: false, results, error: (e as Error).message };
      }
    }

    if (options.build && !needsDevice) {
      // Only imports: the build still runs, but there is no simulator to install it on.
      const failed = await buildDemo();
      if (failed) return { ok: false, results, error: failed };
    }
    const sharedFiles = needsDevice ? { reset: await argumentFileHashes(config.demo.reset), setup: await argumentFileHashes(config.demo.setup) } : {};
    for (const scenario of scenarios) {
      const dir = join(capturesDir, scenario.id);
      mkdirSync(dir, { recursive: true });
      let key: string;
      try {
        key =
          scenario.runner === "import"
            ? cacheKey({ scenario, config, importHash: existsSync(scenario.file as string) ? await hashFile(scenario.file as string) : "missing" })
            : cacheKey({ scenario, config, build, ...(device ? { device } : {}), ...(locale ? { locale } : {}), files: { ...sharedFiles, scenario: scenario.scene ? await sceneFileHashes(scenario.scene, config.configDir) : scenario.e2e ? await e2eFileHashes(scenario.e2e) : await argumentFileHashes(scenario.run) } });
      } catch (e) {
        results.push({ id: scenario.id, status: "failed", dir, error: `could not compute the cache key: ${(e as Error).message}` });
        continue;
      }
      const previous = await readManifest(dir);
      if (!options.force && previous?.status === "ok" && previous.cacheKey === key && existsSync(join(dir, previous.file)) && existsSync(join(dir, "end.png"))) {
        results.push({ id: scenario.id, status: "cached", dir });
        continue;
      }
      clearScenarioDir(dir);
      try {
        if (scenario.runner === "import") {
          const manifest = await captureImport(scenario, dir, key);
          await writeJsonAtomic(join(dir, "manifest.json"), manifest);
          results.push({ id: scenario.id, status: "ok", dir });
        } else {
          const { manifest } = await recordTake(scenario, dir, key, {
            config,
            device: device as SimDevice,
            recorder: recorder as Recorder,
            session,
            ...(verifier ? { verifier } : {}),
            ...(locale ? { locale } : {}),
          });
          results.push({ id: scenario.id, status: manifest.status, dir, ...(manifest.error ? { error: manifest.error } : {}) });
        }
      } catch (e) {
        results.push({ id: scenario.id, status: "failed", dir, error: (e as Error).message });
      }
    }
    if (options.repeat) {
      for (const result of results) {
        const scenario = scenarios.find((s) => s.id === result.id) as Scenario;
        if (scenario.runner === "import" || result.status === "failed") continue;
        try {
          const report = await repeatTake(scenario, result.dir, { config, device: device as SimDevice, recorder: recorder as Recorder, session, ...(verifier ? { verifier } : {}), ...(locale ? { locale } : {}) });
          result.repeat = { stable: report.stable, reasons: report.reasons };
        } catch (e) {
          result.repeat = { error: (e as Error).message };
        }
      }
    }
  } catch (e) {
    return { ok: false, results, error: (e as Error).message };
  } finally {
    release?.();
  }
  const ok = results.length > 0 && results.every((r) => r.status !== "failed");
  if (!options.repeat) return { ok, results };
  const checked = results.filter((r) => r.repeat);
  if (checked.length === 0) return { ok, results, note: "--repeat: no recorded scenario to repeat (imports and failed captures are skipped)" };
  return { ok, results, stable: checked.every((r) => r.repeat && "stable" in r.repeat && r.repeat.stable) };
}

/**
 * Records the scenario again into `<dir>/repeat/` and compares that take with the kept one.
 * The kept capture is never touched; the report lands in `<dir>/repeat.json`.
 */
async function repeatTake(
  scenario: Scenario,
  dir: string,
  ctx: TakeContext,
): Promise<RepeatReport> {
  const second = join(dir, "repeat");
  const reportPath = join(dir, "repeat.json");
  rmSync(second, { recursive: true, force: true });
  rmSync(reportPath, { force: true });
  mkdirSync(second, { recursive: true });
  const { manifest, events } = await recordTake(scenario, second, "repeat", ctx);
  if (manifest.status !== "ok") {
    // A take that fails is itself a difference: doctor must not read an older, stable report.
    const error = `the second take failed: ${manifest.error}`;
    await writeJsonAtomic(reportPath, { checkedAt: new Date().toISOString(), stable: false, reasons: [error] });
    throw new Error(error);
  }
  const first = (await readManifest(dir)) as CaptureManifest;
  const firstEvents = (await Bun.file(join(dir, "events.json")).json()) as CaptureEvent[];
  const active = (m: CaptureManifest) => (m.window && m.window.firstChange !== null && m.window.lastChange !== null ? m.window.lastChange - m.window.firstChange : null);
  const [start, end] = await Promise.all([frameSimilarity(join(dir, "start.png"), join(second, "start.png")), frameSimilarity(join(dir, "end.png"), join(second, "end.png"))]);
  const report = compareTakes(
    { events: firstEvents, activeSeconds: active(first), commandSeconds: first.command?.durationSeconds ?? null },
    { events, activeSeconds: active(manifest), commandSeconds: manifest.command?.durationSeconds ?? null },
    { start, end },
  );
  await writeJsonAtomic(reportPath, { checkedAt: new Date().toISOString(), firstCapturedAt: first.capturedAt, ...report });
  return report;
}

export function parseArgs(argv: string[]): { target: string; only: string[]; force: boolean; install: boolean; build: boolean; repeat: boolean } {
  const out = { target: "", only: [] as string[], force: false, install: false, build: false, repeat: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === "--scenario") {
      const v = argv[++i];
      if (!v) throw new Error("--scenario needs an id");
      out.only.push(v);
    } else if (a === "--force") out.force = true;
    else if (a === "--install") out.install = true;
    else if (a === "--build") out.build = true;
    else if (a === "--repeat") out.repeat = true;
    else if (a.startsWith("--")) throw new Error(`unknown option ${a}`);
    else if (!out.target) out.target = a;
    else throw new Error(`unexpected argument ${a}`);
  }
  if (!out.target) throw new Error("give the app root or the app.yaml path");
  return out;
}

if (import.meta.main) {
  let args: ReturnType<typeof parseArgs>;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(JSON.stringify({ error: (e as Error).message, usage: "capture.ts <app-root|app.yaml> [--scenario <id>]... [--force] [--install] [--build] [--repeat]" }));
    process.exit(2);
  }
  const target = resolve(args.target);
  const configPath = existsSync(target) && statSync(target).isDirectory() ? configPathFor(target) : target;
  const summary = await capture({ configPath, only: args.only, force: args.force, install: args.install, build: args.build, repeat: args.repeat });
  // With --repeat, a take that does not repeat fails the run too: that is the check.
  const code = summary.error && summary.results.length === 0 ? (summary.error.startsWith("invalid config") || summary.error.startsWith("unknown scenario") ? 2 : 1) : summary.ok && summary.stable !== false ? 0 : 1;
  await finish(summary, code);
}
