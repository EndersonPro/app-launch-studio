#!/usr/bin/env bun
/** List discovered demo-flow candidates and write a validated draft from explicit human choices. */
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync, constants } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { discover } from "./discover.ts";
import { candidatesFor, scenarioDraftFor, type FlowSelection } from "./lib/flow-candidates.ts";
import { configPathFor, loadConfig } from "./lib/config.ts";

type Result = { code: number; output: Record<string, unknown> };

function assignment(value: string, label: string): [string, string] {
  const at = value.indexOf("=");
  if (at < 1 || at === value.length - 1) throw new Error(`${label} must be <candidate-id>=<value>`);
  return [value.slice(0, at), value.slice(at + 1)];
}

function usage(): Result {
  return {
    code: 2,
    output: {
      error: "usage: flow-candidates.ts list <app-root> | draft <app-root> [--choose <id>=<benefit>]... [--run <id>=<JSON argv array>]... [--config <app.yaml>] [--output <file next to app.yaml>]",
    },
  };
}

function parseDraftArgs(args: string[]): { root: string; output?: string; config?: string; selections: FlowSelection[] } {
  const root = args[0];
  if (!root) throw new Error("draft needs an app root");
  const benefits = new Map<string, string>();
  const commands = new Map<string, string[]>();
  let output: string | undefined;
  let config: string | undefined;
  for (let i = 1; i < args.length; i++) {
    const flag = args[i];
    const value = args[++i];
    if (!value) throw new Error(`${flag} needs a value`);
    if (flag === "--choose") {
      const [id, benefit] = assignment(value, "--choose");
      if (benefits.has(id)) throw new Error(`candidate selected more than once: ${id}`);
      benefits.set(id, benefit);
    } else if (flag === "--run") {
      const [id, rawArgv] = assignment(value, "--run");
      if (commands.has(id)) throw new Error(`argv supplied more than once: ${id}`);
      let argv: unknown;
      try { argv = JSON.parse(rawArgv); } catch { throw new Error(`--run for ${id} must contain a JSON string array`); }
      if (!Array.isArray(argv) || argv.some((arg) => typeof arg !== "string" || !arg.trim())) {
        throw new Error(`--run for ${id} must contain a non-empty JSON string array`);
      }
      commands.set(id, argv as string[]);
    } else if (flag === "--output") {
      if (output) throw new Error("--output may be supplied only once");
      output = value;
    } else if (flag === "--config") {
      config = value;
    } else {
      throw new Error(`unknown option: ${flag}`);
    }
  }
  const selections = [...benefits].map(([id, benefit]) => {
    const argv = commands.get(id);
    return argv ? { id, benefit, argv } : { id, benefit };
  });
  for (const id of commands.keys()) if (!benefits.has(id)) throw new Error(`--run needs a matching --choose for ${id}`);
  return { root, ...(output ? { output } : {}), ...(config ? { config } : {}), selections };
}

async function list(root: string): Promise<Result> {
  const discovery = await discover(root);
  const candidates = candidatesFor(discovery.files);
  return {
    code: 0,
    output: {
      ok: true,
      root: discovery.root,
      candidates,
      note: "Choose candidates by id and write a visible benefit in your own words. Discovery does not execute project tests or decide which feature is valuable.",
    },
  };
}

async function draft(args: string[]): Promise<Result> {
  const parsed = parseDraftArgs(args);
  const discovery = await discover(parsed.root);
  const candidates = candidatesFor(discovery.files);
  const basePath = parsed.config ? resolve(parsed.config) : configPathFor(discovery.root);
  const base = await loadConfig(basePath);
  if (!base.config) throw new Error(`base app.yaml does not validate: ${base.errors.map((e) => `${e.path} ${e.message}`).join("; ")}`);
  const config = base.config;
  const outputPath = resolve(dirname(basePath), parsed.output ?? "flow-showcase.draft.yaml");
  // Every relative path in the file is read from its folder.
  if (dirname(outputPath) !== dirname(basePath)) throw new Error(`the draft must be next to ${basePath}: its paths are relative to that folder`);
  if (outputPath === resolve(basePath)) throw new Error("draft output must not replace the base app.yaml");
  if (existsSync(outputPath)) throw new Error(`refusing to overwrite existing draft: ${outputPath}`);

  const scenarios = scenarioDraftFor(candidates, parsed.selections, {
    appRoot: discovery.root,
    configDir: dirname(outputPath),
    iosBundleId: config.demo.ios.bundleId,
  });
  const raw = Bun.YAML.parse(readFileSync(basePath, "utf8")) as Record<string, unknown>;
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || !raw.demo || typeof raw.demo !== "object") {
    throw new Error("base app.yaml has no usable demo section");
  }
  (raw.demo as Record<string, unknown>).scenarios = scenarios;
  const contents = `${JSON.stringify(raw, null, 2)}\n`;
  const tempPath = join(dirname(outputPath), `.flow-showcase-${randomUUID()}.yaml`);
  writeFileSync(tempPath, contents, { flag: "wx" });
  try {
    const validated = await loadConfig(tempPath);
    if (!validated.config || validated.errors.length) {
      throw new Error(`generated draft did not validate: ${validated.errors.map((e) => `${e.path} ${e.message}`).join("; ")}`);
    }
    copyFileSync(tempPath, outputPath, constants.COPYFILE_EXCL);
    return {
      code: 0,
      output: { ok: true, draftPath: outputPath, scenarioIds: scenarios.map((scenario) => scenario.id), validation: { ok: true, warnings: validated.warnings } },
    };
  } finally {
    rmSync(tempPath, { force: true });
  }
}

export async function runFlowCandidates(args: string[]): Promise<Result> {
  try {
    const [command, ...rest] = args;
    if (command === "list" && rest.length === 1) return await list(rest[0]!);
    if (command === "draft") return await draft(rest);
    return usage();
  } catch (error) {
    return { code: 1, output: { ok: false, error: error instanceof Error ? error.message : String(error) } };
  }
}

if (import.meta.main) {
  const result = await runFlowCandidates(process.argv.slice(2));
  console.log(JSON.stringify(result.output, null, 2));
  process.exitCode = result.code;
}
