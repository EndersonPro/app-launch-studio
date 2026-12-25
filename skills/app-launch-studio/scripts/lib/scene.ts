/**
 * Scene runner: a scenario written as steps in app.yaml (`runner: scene`), run by capture
 * while it records. It exists for what reads badly on camera with test runners alone:
 * Maestro types ~30 keys/s and pays ~2 s per step on iOS, so typing looks robotic and
 * steps leave dead time. Here agent-device types at a human pace (~13 keys/s, XCTest's own
 * rate) and taps without a test-runner startup between steps; a Maestro flow can still do
 * the setup part of the scene (opening a screen).
 *
 * Steps (one action each, plus `optional: true` to carry on when it fails):
 *   - maestro: flows/open-composer.yaml     # Maestro flow on this simulator
 *   - run: [npm, run, e2e:open-composer]    # any argv: an e2e test, a custom script
 *   - replay: flows/open-composer.ad        # an agent-device session saved with --save-script
 *   - tap: 'id="send"'                      # agent-device selector
 *   - tapAt: [201, 310]                     # points; last resort when no selector is unique
 *   - type: "Taxi al aeropuerto 45 mil"     # into the focused field; delayMs slows it down
 *   - wait: 'id="draft"'                    # selector appears (timeoutMs, default 10000)
 *   - waitText: "Gasto creado"              # text appears (timeoutMs)
 *   - pause: 800                            # milliseconds, for the viewer to read
 *   - scroll: down                          # up | down, optional until: <selector>
 *
 * Maestro and run steps get the scenario env (secrets as ${NAME} references) plus
 * SIMULATOR_UDID; run argv may say {udid}. Replay and agent-device steps get no env. Native .ad replay needs agent-device's replay plugin
 * (`agent-device plugins add @agent-device/replay`); replay also takes Maestro YAML with
 * the maestro plugin, but a `maestro` step runs Maestro itself.
 *
 * No shell: each step is one argv. Every step is marked in the capture's events.json with
 * its wall-clock time from the recording request. That gives the order and rough length of
 * each step, not video times: the simulator recorder's timestamps drift from the wall clock
 * by seconds (measured 2–3.7 s within one take), so zoom and sound cue times come from frames.
 */
import { basename } from "node:path";
import { meaningfulTail, redactValues, run, stopIfInterrupted } from "./run.ts";

export { redactValues };

export const STEP_ACTIONS = ["maestro", "run", "replay", "tap", "tapAt", "type", "wait", "waitText", "pause", "scroll"] as const;
export type StepAction = (typeof STEP_ACTIONS)[number];

export type SceneStep = (
  | { action: "maestro"; flow: string }
  | { action: "run"; argv: string[] }
  | { action: "replay"; script: string }
  | { action: "tap"; selector: string }
  | { action: "tapAt"; x: number; y: number }
  | { action: "type"; text: string; delayMs?: number }
  | { action: "wait"; selector: string; timeoutMs: number }
  | { action: "waitText"; text: string; timeoutMs: number }
  | { action: "pause"; ms: number }
  | { action: "scroll"; direction: "up" | "down"; until?: string }
) & { optional: boolean; mark?: string };

export interface SceneSpec {
  steps: SceneStep[];
  /** Absolute; Maestro runs here. */
  cwd: string;
  timeoutSeconds: number;
  env: Record<string, string>;
}

export interface SceneContext {
  udid: string;
  /** agent-device command and target flags, `{udid}` already replaced or not. */
  agentDevice: readonly string[];
  /** Expanded scenario env, for Maestro steps. */
  env: Record<string, string>;
  mark: (event: string, detail?: string) => void;
}

export interface SceneResult {
  code: number | null;
  /** Always false: a scene reports its timeouts in stderr, naming the step. */
  timedOut: boolean;
  stdout: string;
  stderr: string;
}

const WITHOUT_AGENT_DEVICE = new Set<StepAction>(["maestro", "run", "pause"]);

/** True when a step of the scene goes through agent-device. */
export function needsAgentDevice(scene: SceneSpec | undefined): boolean {
  return scene?.steps.some((s) => !WITHOUT_AGENT_DEVICE.has(s.action)) ?? false;
}

/** Headroom over a step's own work: agent-device round trips, Maestro's driver start-up. */
const STEP_SLACK_MS = 30_000;
/** agent-device's client waits this long beyond a replay's work budget. */
const REPLAY_MARGIN_MS = 30_000;

/**
 * The most a step may take before it is stopped (the scene deadline caps it further). A
 * Maestro flow gets the whole scene; typing scales with the text and any per-key delay.
 */
export function stepBudgetMs(step: SceneStep): number {
  switch (step.action) {
    case "maestro":
    case "run":
    case "replay":
      return Number.POSITIVE_INFINITY;
    case "wait":
    case "waitText":
      return step.timeoutMs + STEP_SLACK_MS;
    case "type":
      return step.text.length * ((step.delayMs ?? 0) + 350) + STEP_SLACK_MS;
    default:
      return STEP_SLACK_MS;
  }
}

/**
 * The argv of a step, or null for a local pause. `budgetMs` is the time the step may take;
 * replay gets it as its own work budget, so agent-device stops cleanly before capture does.
 */
export function stepArgv(step: SceneStep, ctx: Pick<SceneContext, "udid" | "agentDevice">, budgetMs = 60_000): string[] | null {
  const ad = ctx.agentDevice.map((p) => p.replaceAll("{udid}", ctx.udid));
  switch (step.action) {
    case "maestro":
      return ["maestro", "test", "--platform", "ios", "--udid", ctx.udid, step.flow];
    case "run":
      // {udid} names the simulator being recorded, for tools that take a device argument.
      return step.argv.map((a) => a.replaceAll("{udid}", ctx.udid));
    case "replay":
      // --keep-session: a script that ends with close must not end the session the recorder and later steps use.
      return [...ad, "replay", step.script, "--keep-session", "--timeout", String(Math.max(1000, Math.round(budgetMs - Math.min(REPLAY_MARGIN_MS, budgetMs / 2))))];
    case "tap":
      return [...ad, "press", step.selector];
    case "tapAt":
      return [...ad, "press", String(step.x), String(step.y)];
    case "type":
      return [...ad, "type", step.text, ...(step.delayMs !== undefined ? ["--delay-ms", String(step.delayMs)] : [])];
    case "wait":
      return [...ad, "wait", step.selector, String(step.timeoutMs)];
    case "waitText":
      return [...ad, "wait", "text", step.text, String(step.timeoutMs)];
    case "scroll":
      return [...ad, "scroll", step.direction, ...(step.until ? ["--until", step.until] : [])];
    case "pause":
      return null;
  }
}

/** One line for events.json. Typed text is summarized by length, never logged. */
export function describeStep(step: SceneStep): string {
  switch (step.action) {
    case "maestro":
      return `maestro ${step.flow}`;
    case "run":
      // Arguments are not logged: they are the author's, and may name private paths.
      return `run ${basename(step.argv[0] ?? "")} (${step.argv.length - 1} args)`;
    case "replay":
      return `replay ${step.script}`;
    case "type":
      return `type ${step.text.length} chars${step.delayMs !== undefined ? ` (delay ${step.delayMs} ms)` : ""}`;
    case "pause":
      return `pause ${step.ms} ms`;
    case "tap":
    case "wait":
      return `${step.action} ${step.selector}`;
    case "tapAt":
      return `tapAt ${step.x},${step.y}`;
    case "waitText":
      return `waitText "${step.text}"`;
    case "scroll":
      return `scroll ${step.direction}${step.until ? ` until ${step.until}` : ""}`;
  }
}

/** The point agent-device reports for a tap, in device points: "Tapped @e12 (201, 310)" (the pair closing the line). */
export function tapPoint(stdout: string): { x: number; y: number } | null {
  const m = /^Tapped\b.*\((-?\d+(?:\.\d+)?), (-?\d+(?:\.\d+)?)\)\s*$/m.exec(stdout);
  return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
}

/**
 * Runs the steps in order within the scene's total timeout. A failing step stops the
 * scene unless it is optional. Shaped like a command result, so capture treats both alike.
 */
export async function runScene(spec: SceneSpec, ctx: SceneContext, exec: typeof run = run, sleep: (ms: number) => Promise<void> = Bun.sleep): Promise<SceneResult> {
  const deadline = performance.now() + spec.timeoutSeconds * 1000;
  const log: string[] = [];
  for (const [i, step] of spec.steps.entries()) {
    await stopIfInterrupted();
    const left = deadline - performance.now();
    if (left <= 0) return { code: null, timedOut: false, stdout: log.join("\n"), stderr: `scene ran out of its ${spec.timeoutSeconds}s before step ${i + 1} (${describeStep(step)}); raise timeoutSeconds` };
    ctx.mark("step.start", `${i + 1} ${describeStep(step)}`);
    const argv = stepArgv(step, ctx);
    if (!argv) {
      const ms = step.action === "pause" ? step.ms : 0;
      await sleep(Math.min(ms, left));
      ctx.mark("step.end", `${i + 1} ok`);
      continue;
    }
    const limit = Math.min(left, stepBudgetMs(step));
    const args = step.action === "replay" ? (stepArgv(step, ctx, limit) as string[]) : argv;
    // The scenario env goes to the author's tools (Maestro, run); agent-device needs none.
    const env = step.action === "maestro" || step.action === "run" ? { ...ctx.env, SIMULATOR_UDID: ctx.udid } : {};
    const r = await exec(args, { cwd: spec.cwd, timeoutMs: limit, env });
    const ok = r.code === 0;
    const why = r.error ? `could not start: ${r.error}` : r.timedOut ? `timed out after ${Math.round(limit / 100) / 10}s` : `exit ${r.code}`;
    ctx.mark("step.end", `${i + 1} ${ok ? "ok" : `failed (${why})${step.optional ? ", optional" : ""}`}`);
    // Where the touch landed, for the touch indicator: tapAt knows it; agent-device reports a
    // selector tap's point ("Tapped @e12 (201, 310)").
    const point = ok ? (step.action === "tapAt" ? { x: step.x, y: step.y } : step.action === "tap" ? tapPoint(r.stdout) : null) : null;
    if (point) ctx.mark("step.point", `${i + 1} ${point.x},${point.y}`);
    log.push(`[${i + 1}] ${describeStep(step)}: ${ok ? "ok" : "failed"}`);
    if (!ok && !step.optional) {
      const tail = meaningfulTail(redactValues(`${r.stdout}\n${r.stderr}`, ctx.env), 4);
      // Its own limit or the scene's deadline: a timeout either way, said with the step that hit it.
      return { code: r.code ?? 1, timedOut: false, stdout: log.join("\n"), stderr: `step ${i + 1} (${describeStep(step)}) failed, ${why}${tail ? `: ${tail}` : ""}` };
    }
  }
  return { code: 0, timedOut: false, stdout: log.join("\n"), stderr: "" };
}
