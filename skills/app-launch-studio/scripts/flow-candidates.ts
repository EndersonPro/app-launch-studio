#!/usr/bin/env bun
/**
 * flow-candidates: the tests the app already has, and the owner's choices as scenarios.
 *
 *   bun scripts/flow-candidates.ts list <app-root | app.yaml>
 *   bun scripts/flow-candidates.ts add <app-root | app.yaml> --choose <id>=<benefit>... [--run <id>=<JSON argv>]...
 *   bun scripts/flow-candidates.ts add <app-root | app.yaml> --import <recording>=<benefit>...
 *
 * `list` prints Maestro flows, e2e.com tests and integration tests. It runs none of them. `add`
 * writes the chosen ones (and recordings that exist already) at the end of demo.scenarios in app.yaml, and only if the result is
 * valid; `skipped` says what a choice still needs. Exit 0 when something was added, 1
 * otherwise, 2 on bad arguments.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { discover } from "./discover.ts";
import { configPathFor, loadConfig, parseConfig } from "./lib/config.ts";
import { candidatesFor, type FlowSelection, importScenario, type ScenarioDraft, scenarioFor, withScenarios } from "./lib/flow-candidates.ts";
import { finish } from "./lib/output.ts";

type Result = { code: number; output: Record<string, unknown> };
class UsageError extends Error {}

const USAGE = "usage: flow-candidates.ts list <app-root|app.yaml> | add <app-root|app.yaml> --choose <id>=<benefit>... [--run <id>=<JSON argv>]... [--import <recording>=<benefit>]...";

function assignment(value: string | undefined, flag: string): [string, string] {
  const at = value?.indexOf("=") ?? -1;
  if (!value || at < 1 || at === value.length - 1) throw new UsageError(`${flag} must be <candidate-id>=<value>`);
  return [value.slice(0, at), value.slice(at + 1)];
}

function parseSelections(args: string[]): { chosen: FlowSelection[]; imports: [string, string][] } {
  const imports: [string, string][] = [];
  const chosen = new Map<string, FlowSelection>();
  const commands = new Map<string, string[]>();
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i] as string;
    if (flag !== "--choose" && flag !== "--run" && flag !== "--import") throw new UsageError(`unknown option ${flag}`);
    const [id, value] = assignment(args[i + 1], flag);
    if (flag === "--import") {
      if (!existsSync(id) || !/\.(mp4|mov)$/i.test(id)) throw new UsageError(`--import needs an .mp4 or .mov that exists: ${id}`);
      imports.push([resolve(id), value]);
      continue;
    }
    if ((flag === "--choose" ? chosen : commands).has(id)) throw new UsageError(`${flag} names ${id} twice`);
    if (flag === "--choose") chosen.set(id, { id, benefit: value });
    else {
      let argv: unknown;
      try {
        argv = JSON.parse(value);
      } catch {
        argv = null;
      }
      if (!Array.isArray(argv) || argv.length === 0 || argv.some((a) => typeof a !== "string" || !a)) throw new UsageError(`--run for ${id} must be a JSON array of strings`);
      commands.set(id, argv as string[]);
    }
  }
  if (chosen.size + imports.length === 0) throw new UsageError("add needs at least one --choose <id>=<benefit> or --import <recording>=<benefit>");
  for (const [id, argv] of commands) {
    const selection = chosen.get(id);
    if (!selection) throw new UsageError(`--run needs a --choose for ${id}`);
    selection.argv = argv;
  }
  return { chosen: [...chosen.values()], imports };
}

/** The app a target names: its folder, or the app.yaml that points at it. */
async function locate(target: string): Promise<{ root: string; configPath: string }> {
  const path = resolve(target);
  if (!existsSync(path)) throw new UsageError(`not found: ${path}`);
  if (statSync(path).isDirectory()) return { root: path, configPath: configPathFor(path) };
  const { config, errors } = await loadConfig(path);
  if (!config) throw new Error(`app.yaml is not valid: ${errors.map((e) => `${e.path} ${e.message}`).join("; ")}`);
  return { root: config.app.root, configPath: path };
}

async function add(target: string, args: string[]): Promise<Result> {
  const { chosen, imports } = parseSelections(args);
  const { root, configPath } = await locate(target);
  if (!existsSync(configPath)) throw new Error(`no app.yaml at ${configPath}: run init.ts first`);
  const { config, errors } = await loadConfig(configPath);
  if (!config) throw new Error(`app.yaml is not valid: ${errors.map((e) => `${e.path} ${e.message}`).join("; ")}`);
  const candidates = new Map(candidatesFor((await discover(root)).files).map((c) => [c.id, c]));
  const before = config.demo.scenarios.map((s) => s.id);
  const added: ScenarioDraft[] = [];
  const skipped: { id: string; why: string }[] = [];
  const notes: string[] = [];
  for (const [file, benefit] of imports) added.push(importScenario(file, benefit, { configDir: dirname(configPath), taken: [...before, ...added.map((s) => s.id)] }));
  for (const selection of chosen) {
    const candidate = candidates.get(selection.id);
    if (!candidate) {
      skipped.push({ id: selection.id, why: "no such candidate: see list" });
      continue;
    }
    const made = scenarioFor(candidate, selection, { appRoot: root, configDir: dirname(configPath), iosBundleId: config.demo.ios.bundleId, taken: [...before, ...added.map((s) => s.id)] });
    if ("skipped" in made) {
      skipped.push({ id: selection.id, why: made.skipped });
      continue;
    }
    added.push(made.scenario);
    if (candidate.kind === "maestro" && /^\s*-\s*(launchApp|clearState)\b/m.test(readFileSync(join(root, candidate.source), "utf8"))) {
      notes.push(`${made.scenario.id}: the flow opens the app itself, on camera. For a clean start, move that part and the login to demo.reset (workflows/onboard.md)`);
    }
  }
  if (added.length > 0) {
    const text = withScenarios(readFileSync(configPath, "utf8"), added);
    const check = parseConfig(text, configPath);
    const ids = check.config?.demo.scenarios.map((s) => s.id).join() ?? "";
    if (ids !== [...before, ...added.map((s) => s.id)].join()) {
      throw new Error(`app.yaml was not changed: the result would not be valid${check.errors.length ? `: ${check.errors.map((e) => `${e.path} ${e.message}`).join("; ")}` : ""}`);
    }
    await Bun.write(configPath, text);
  }
  return { code: added.length > 0 ? 0 : 1, output: { ok: added.length > 0, config: configPath, added: added.map((s) => s.id), skipped, notes } };
}

export async function runFlowCandidates(args: string[]): Promise<Result> {
  try {
    const [command, target, ...rest] = args;
    if (command === "list" && target && rest.length === 0) {
      const { root } = await locate(target);
      return { code: 0, output: { ok: true, root, candidates: candidatesFor((await discover(root)).files) } };
    }
    if (command === "add" && target) return await add(target, rest);
    throw new UsageError(USAGE);
  } catch (error) {
    return { code: error instanceof UsageError ? 2 : 1, output: { ok: false, error: (error as Error).message } };
  }
}

if (import.meta.main) {
  const result = await runFlowCandidates(process.argv.slice(2));
  await finish(result.output, result.code);
}
