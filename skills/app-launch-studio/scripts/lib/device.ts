/**
 * iOS Simulator selection, recording backends and a per-device lock.
 *
 * Two recorders, same output (simctl recordVideo underneath):
 * - `simctl`: runs `xcrun simctl io <udid> recordVideo` and stops it with SIGINT, which is
 *   how simctl finalizes the file.
 * - `agent-device`: `agent-device record start|stop --scope device`, for hosts where the
 *   simulator is driven through agent-device. Its iOS simulator recorder also runs simctl.
 */
import { closeSync, existsSync, linkSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { run, type Started, start } from "./run.ts";

export interface SimDevice {
  udid: string;
  name: string;
  state: string;
  runtime: string;
}

export function parseDevices(json: string): SimDevice[] {
  const data = JSON.parse(json) as { devices?: Record<string, { udid: string; name: string; state: string; isAvailable?: boolean }[]> };
  return Object.entries(data.devices ?? {}).flatMap(([runtime, list]) =>
    list.filter((d) => d.isAvailable !== false).map((d) => ({ udid: d.udid, name: d.name, state: d.state, runtime })),
  );
}

/**
 * Picks the simulator: `wanted` as a UDID or a name (booted ones first), else the only
 * booted simulator. Throws with a clear message otherwise.
 */
export function pickDevice(devices: SimDevice[], wanted?: string): SimDevice {
  if (wanted) {
    const byUdid = devices.find((d) => d.udid === wanted);
    if (byUdid) return byUdid;
    const byName = devices.filter((d) => d.name === wanted).sort((a, b) => Number(b.state === "Booted") - Number(a.state === "Booted"));
    if (byName[0]) return byName[0];
    throw new Error(`no simulator named or with UDID "${wanted}"`);
  }
  const booted = devices.filter((d) => d.state === "Booted");
  if (booted.length === 1 && booted[0]) return booted[0];
  throw new Error(booted.length === 0 ? "no simulator is booted; boot one or set demo.ios.device" : `${booted.length} simulators are booted; set demo.ios.device to pick one`);
}

export async function listDevices(): Promise<SimDevice[]> {
  const r = await run(["xcrun", "simctl", "list", "devices", "-j"], { timeoutMs: 15_000 });
  if (r.code !== 0) throw new Error(`simctl list failed: ${r.stderr.trim()}`);
  return parseDevices(r.stdout);
}

// ---------------------------------------------------------------- recorders

export interface Recorder {
  readonly kind: "simctl" | "agent-device";
  /** Starts recording to `out` and resolves once the recorder confirms it is capturing. */
  start(out: string): Promise<void>;
  /** Stops and finalizes the file. */
  stop(): Promise<void>;
  install?(appPath: string): Promise<void>;
  setAppearance?(mode: "light" | "dark"): Promise<void>;
  /** True when `selector` is visible now; undefined when this backend cannot check. */
  isVisible?(selector: string): Promise<boolean | undefined>;
}

const READY_TIMEOUT_MS = 15_000;
const STOP_GRACE_MS = 15_000;

export function simctlRecorder(udid: string, codec: "hevc" | "h264", xcrun: readonly string[] = ["xcrun"]): Recorder {
  let proc: Started | undefined;
  return {
    kind: "simctl",
    async start(out) {
      proc = start([...xcrun, "simctl", "io", udid, "recordVideo", `--codec=${codec}`, "--force", out]);
      // simctl prints "Recording started" once frames are flowing.
      const ready = await proc.waitFor(/Recording started/i, READY_TIMEOUT_MS);
      if (!ready) {
        const { stderr } = proc.output();
        await proc.stop("SIGINT", 2000);
        throw new Error(`simctl recordVideo did not start: ${stderr.trim().slice(-300) || "no output"}`);
      }
    },
    async stop() {
      if (!proc) return;
      const current = proc;
      proc = undefined;
      const early = current.exitCode();
      const code = await current.stop("SIGINT", STOP_GRACE_MS);
      const tail = current.output().stderr.trim().split("\n").slice(-3).join(" | ");
      if (early !== undefined) throw new Error(`simctl recordVideo ended on its own with exit ${early} before it was stopped: ${tail || "no output"}`);
      if (code === null) throw new Error("simctl recordVideo did not finish after SIGINT; the file may be incomplete");
      if (code !== 0) throw new Error(`simctl recordVideo exited with ${code}: ${tail || "no output"}`);
    },
    async install(appPath) {
      const r = await run([...xcrun, "simctl", "install", udid, appPath], { timeoutMs: 180_000 });
      if (r.code !== 0) throw new Error(`simctl install failed: ${r.stderr.trim()}`);
    },
    async setAppearance(mode) {
      const r = await run([...xcrun, "simctl", "ui", udid, "appearance", mode], { timeoutMs: 15_000 });
      if (r.code !== 0) throw new Error(`simctl ui appearance failed: ${r.stderr.trim()}`);
    },
  };
}

/**
 * `prefix` is the agent-device command with its target flags; `{udid}` is replaced, e.g.
 * ["agent-device", "--platform", "ios", "--udid", "{udid}"].
 */
export function agentDeviceRecorder(prefix: readonly string[], udid: string, bundleId: string): Recorder {
  const cmd = prefix.map((p) => p.replaceAll("{udid}", udid));
  let target: string | undefined;
  let before = new Set<string>();
  const ad = async (args: string[], cwd?: string, timeoutMs = 120_000) => {
    const r = await run([...cmd, ...args], { timeoutMs, ...(cwd ? { cwd } : {}) });
    if (r.code !== 0) throw new Error(`agent-device ${args[0]} ${args[1] ?? ""} failed: ${(r.stderr || r.stdout).trim().slice(-400)}`);
    return r;
  };
  return {
    kind: "agent-device",
    async start(out) {
      // Recording needs a session: open the app (no relaunch, so state from reset stays).
      await ad(["open", bundleId]);
      before = new Set(readdirSync(dirname(out)));
      target = out;
      try {
        await ad(["record", "start", out, "--scope", "device", "--hide-touches"]);
      } catch (error) {
        // The daemon may have started recording before the call failed: stop it, ignore errors.
        await run([...cmd, "record", "stop"], { cwd: dirname(out), timeoutMs: 60_000 });
        target = undefined;
        throw error;
      }
    },
    async stop() {
      if (!target) return;
      const out = target;
      target = undefined;
      // `record stop` saves into its cwd under the file name given at start.
      await ad(["record", "stop"], dirname(out), 300_000);
      // agent-device also leaves gesture telemetry next to the video; we keep our own events.
      for (const f of readdirSync(dirname(out))) {
        if (f.endsWith(".gesture-telemetry.json") && !before.has(f)) rmSync(join(dirname(out), f), { force: true });
      }
      if (!existsSync(out)) throw new Error(`agent-device did not write ${out}`);
    },
    async install(appPath) {
      await ad(["install", bundleId, appPath], undefined, 480_000);
    },
    async setAppearance(mode) {
      await ad(["open", bundleId]);
      await ad(["settings", "appearance", mode]);
    },
    async isVisible(selector) {
      const r = await run([...cmd, "is", "visible", selector], { timeoutMs: 60_000 });
      return visibilityFrom(r);
    },
  };
}

/**
 * agent-device `is visible`: exit 0 = visible; "Selector did not match" = not visible;
 * anything else (missing tool, timeout, bad arguments) = unknown, which must not fail a capture.
 */
export function visibilityFrom(r: { code: number | null; stdout: string; stderr: string; timedOut: boolean; error?: string }): boolean | undefined {
  if (r.code === 0) return true;
  if (r.error || r.timedOut || r.code === null) return undefined;
  return /Selector did not match|is not visible|not satisfied/i.test(`${r.stderr}\n${r.stdout}`) ? false : undefined;
}

// ---------------------------------------------------------------- lock

/**
 * One controller per simulator. The lock file holds our pid and appears atomically with its
 * content (written to a private file, then hard-linked into place), so nobody can read it
 * half-written. A lock whose pid is gone is stale and gets replaced; an unreadable one is
 * treated as held unless it is older than a minute. Returns a release function.
 */
export function lockDevice(udid: string, dir = tmpdir()): () => void {
  const path = join(dir, `app-launch-studio-${udid}.lock`);
  const mine = `${path}.${process.pid}`;
  const fd = openSync(mine, "w");
  writeSync(fd, String(process.pid));
  closeSync(fd);
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        linkSync(mine, path);
        const release = () => {
          try {
            if (readFileSync(path, "utf8") === String(process.pid)) rmSync(path);
          } catch {
            // Already gone.
          }
        };
        process.once("exit", release);
        return release;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      let owner = Number.NaN;
      let ageMs = 0;
      try {
        owner = Number.parseInt(readFileSync(path, "utf8"), 10);
        ageMs = Date.now() - statSync(path).mtimeMs;
      } catch {
        continue; // vanished between link and read: try again
      }
      const held = Number.isFinite(owner) ? owner !== process.pid && isAlive(owner) : ageMs < 60_000;
      if (held) throw new Error(`simulator ${udid} is in use${Number.isFinite(owner) ? ` by process ${owner}` : ""} (lock ${path})`);
      // Stale: move it aside atomically, then retry the link.
      const stale = `${path}.stale-${process.pid}`;
      try {
        renameSync(path, stale);
        rmSync(stale);
      } catch {
        // Someone else cleaned it first.
      }
    }
    throw new Error(`could not lock simulator ${udid}`);
  } finally {
    rmSync(mine, { force: true });
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function fileSize(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}
