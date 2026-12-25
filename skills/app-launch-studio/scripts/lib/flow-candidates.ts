/** The app's own tests as candidate flows, and the owner's choices as app.yaml scenarios. */
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { basename, extname, join, relative } from "node:path";
import type { Discovery } from "../discover.ts";

export type FlowCandidate = {
  id: string;
  kind: "maestro" | "e2e" | "integration";
  source: string;
  name: string;
  appId?: string;
  tags?: string[];
  /** e2e only: the folder of its e2e.config, and whether the test records its own film. */
  project?: string;
  films?: boolean;
};

export type FlowSelection = { id: string; benefit: string; argv?: string[] };

export type ScenarioDraft = { id: string; description: string; benefit: string } & (
  | { runner: "scene"; steps: { maestro: string }[] }
  | { runner: "command"; command: string[]; timeoutSeconds: number }
  | { runner: "e2e"; cwd: string; test: string }
  | { runner: "import"; file: string }
);

function stem(path: string): string {
  return basename(path, extname(path)).replace(/\.e2e$/, "");
}

function slug(path: string): string {
  return stem(path).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32) || "flow";
}

function candidateId(kind: FlowCandidate["kind"], source: string): string {
  return `${kind}-${slug(source)}-${createHash("sha256").update(`${kind}:${source}`).digest("hex").slice(0, 8)}`;
}

/** Stable, read-only candidate inventory from discovery output. It never executes project files. */
export function candidatesFor(files: Pick<Discovery["files"], "e2eFlows" | "e2eTests" | "integrationTests">): FlowCandidate[] {
  const title = (path: string) => stem(path).replace(/[-_]+/g, " ");
  const candidates: FlowCandidate[] = [
    ...files.e2eFlows.map((flow): FlowCandidate => ({
      id: candidateId("maestro", flow.path),
      kind: "maestro",
      source: flow.path,
      name: flow.name?.trim() || title(flow.path),
      ...(flow.appId ? { appId: flow.appId } : {}),
      ...(flow.tags?.length ? { tags: [...flow.tags] } : {}),
    })),
    ...files.e2eTests.map((test): FlowCandidate => ({
      id: candidateId("e2e", test.path),
      kind: "e2e",
      source: test.path,
      name: test.name?.trim() || title(test.path),
      project: test.project,
      films: test.films === true,
    })),
    ...files.integrationTests.map((source): FlowCandidate => ({ id: candidateId("integration", source), kind: "integration", source, name: title(source) })),
  ];
  return candidates.sort((a, b) => (a.source < b.source ? -1 : a.source > b.source ? 1 : 0));
}

/** A scenario id from a file name, numbered when it is taken. */
function freeId(path: string, taken: string[]): string {
  let id = slug(path);
  for (let n = 2; taken.includes(id); n++) id = `${slug(path)}-${n}`;
  return id;
}

/** A recording that exists already, as a scenario. */
export function importScenario(file: string, benefit: string, options: { configDir: string; taken: string[] }): ScenarioDraft {
  return { id: freeId(file, options.taken), description: stem(file).replace(/[-_]+/g, " "), benefit: benefit.trim(), runner: "import", file: relative(realpathSync(options.configDir), realpathSync(file)) };
}

/** One choice as a scenario, or why it cannot be one yet. */
export function scenarioFor(candidate: FlowCandidate, selection: FlowSelection, options: { appRoot: string; configDir: string; iosBundleId: string; taken: string[] }): { scenario: ScenarioDraft } | { skipped: string } {
  if (!selection.benefit.trim()) return { skipped: "it needs a benefit: what the user gets, in the owner's words" };
  if (selection.argv && candidate.kind !== "integration") return { skipped: "--run is only for integration tests" };
  const base = { id: freeId(candidate.source, options.taken), description: candidate.name, benefit: selection.benefit.trim() };
  const from = (path: string) => relative(options.configDir, join(options.appRoot, path)) || ".";
  if (candidate.kind === "e2e") {
    if (!candidate.films) return { skipped: "this test checks the app and does not film itself: write a demo test from it (workflows/e2e.md)" };
    const project = candidate.project ?? ".";
    return { scenario: { ...base, runner: "e2e", cwd: from(project), test: relative(project, candidate.source) } };
  }
  if (candidate.kind === "integration") {
    if (!selection.argv?.length) return { skipped: `it needs the exact command that runs it: --run ${candidate.id}='["cmd","arg"]'` };
    return { scenario: { ...base, runner: "command", command: [...selection.argv], timeoutSeconds: 300 } };
  }
  if (candidate.appId && candidate.appId !== options.iosBundleId) {
    return { skipped: `the flow opens ${candidate.appId}, and the iOS app is ${options.iosBundleId}: copy it into .app-launch/flows/ with the iOS id` };
  }
  return { scenario: { ...base, runner: "scene", steps: [{ maestro: from(candidate.source) }] } };
}

/** `text` (app.yaml) with these scenarios at the end of demo.scenarios; the rest stays as written. */
export function withScenarios(text: string, scenarios: ScenarioDraft[]): string {
  const lines = text.split("\n");
  const at = lines.findIndex((l) => /^\s+scenarios:\s*(\[\s*\])?\s*(#.*)?$/.test(l));
  if (at < 0) throw new Error("app.yaml writes demo.scenarios in a form this script does not edit: add the scenario by hand");
  const indent = /^\s*/.exec(lines[at] as string)?.[0].length ?? 0;
  const depth = (l: string) => /^\s*/.exec(l)?.[0].length ?? 0;
  const blank = (l: string) => /^\s*(#.*)?$/.test(l);
  // The list ends at the first line that is not deeper (list items may sit at the key's own depth).
  let end = at + 1;
  let item = indent + 2;
  let first = true;
  for (let i = at + 1; i < lines.length; i++) {
    const l = lines[i] as string;
    if (blank(l)) continue;
    const dash = l.trimStart().startsWith("-");
    if (depth(l) < indent || (depth(l) === indent && !dash)) break;
    if (first) item = depth(l);
    first = false;
    end = i + 1;
  }
  lines[at] = (lines[at] as string).replace(/scenarios:\s*\[\s*\]/, "scenarios:");
  // JSON is YAML: every value is quoted, whatever it holds.
  const pad = " ".repeat(item);
  const written = scenarios.flatMap((s) => Object.entries(s).map(([key, value], i) => `${pad}${i === 0 ? "- " : "  "}${key}: ${JSON.stringify(value)}`));
  lines.splice(end, 0, ...written);
  return lines.join("\n");
}
