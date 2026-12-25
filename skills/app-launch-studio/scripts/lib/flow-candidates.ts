import { createHash } from "node:crypto";
import { basename, extname, isAbsolute, relative, resolve } from "node:path";
import type { Discovery } from "../discover.ts";

export type FlowCandidate = {
  id: string;
  kind: "maestro" | "e2e" | "integration";
  source: string;
  name: string;
  benefitPrompt: string;
  appId?: string;
  tags?: string[];
  /** e2e only: the folder of its e2e.config, and whether the test records its own film. */
  project?: string;
  films?: boolean;
};

export type FlowSelection = { id: string; benefit: string; argv?: string[] };
export type ScenarioDraft = {
  id: string;
  description: string;
  benefit: string;
} & ({ runner: "scene"; steps: ({ maestro: string } | { run: string[] })[] } | { runner: "e2e"; cwd: string; test: string });

const BENEFIT_PROMPT = "Name the visible user outcome this flow demonstrates; avoid claims the app cannot show.";

function titleFrom(path: string): string {
  return basename(path, extname(path)).replace(/\.e2e$/, "").replace(/[-_]+/g, " ");
}

function candidateId(kind: FlowCandidate["kind"], source: string): string {
  const stem = basename(source, extname(source)).replace(/\.e2e$/, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32) || "flow";
  const hash = createHash("sha256").update(`${kind}:${source}`).digest("hex").slice(0, 8);
  return `${kind}-${stem}-${hash}`;
}

/** Stable, read-only candidate inventory from discovery output. It never executes project files. */
export function candidatesFor(files: Pick<Discovery["files"], "e2eFlows" | "e2eTests" | "integrationTests">): FlowCandidate[] {
  const candidates: FlowCandidate[] = [
    ...files.e2eFlows.map((flow): FlowCandidate => ({
      id: candidateId("maestro", flow.path),
      kind: "maestro",
      source: flow.path,
      name: flow.name?.trim() || titleFrom(flow.path),
      benefitPrompt: BENEFIT_PROMPT,
      ...(flow.appId ? { appId: flow.appId } : {}),
      ...(flow.tags?.length ? { tags: [...flow.tags] } : {}),
    })),
    ...files.e2eTests.map((test): FlowCandidate => ({
      id: candidateId("e2e", test.path),
      kind: "e2e",
      source: test.path,
      name: test.name?.trim() || titleFrom(test.path),
      benefitPrompt: BENEFIT_PROMPT,
      project: test.project,
      films: test.films === true,
    })),
    ...files.integrationTests.map((source): FlowCandidate => ({
      id: candidateId("integration", source),
      kind: "integration",
      source,
      name: titleFrom(source),
      benefitPrompt: BENEFIT_PROMPT,
    })),
  ];
  return candidates.sort((a, b) => {
    const sourceOrder = a.source < b.source ? -1 : a.source > b.source ? 1 : 0;
    return sourceOrder || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0);
  });
}

/** Convert explicit human choices to app.yaml scenarios. */
export function scenarioDraftFor(
  candidates: FlowCandidate[],
  selections: FlowSelection[],
  options: { appRoot: string; configDir: string; iosBundleId: string },
): ScenarioDraft[] {
  if (selections.length === 0) throw new Error("choose at least one flow candidate");
  const byId = new Map(candidates.map((candidate) => [candidate.id, candidate]));
  const seen = new Set<string>();
  const appRoot = resolve(options.appRoot);
  const configDir = resolve(options.configDir);

  return selections.map((selection) => {
    if (seen.has(selection.id)) throw new Error(`candidate selected more than once: ${selection.id}`);
    seen.add(selection.id);
    const candidate = byId.get(selection.id);
    if (!candidate) throw new Error(`unknown flow candidate: ${selection.id}`);
    if (!selection.benefit.trim()) throw new Error(`candidate ${selection.id} needs a visible user benefit`);
    if (candidate.appId && options.iosBundleId && candidate.appId !== options.iosBundleId) {
      throw new Error(`candidate ${selection.id} targets ${candidate.appId}, which does not match the configured iOS app ${options.iosBundleId}`);
    }
    const sourcePath = resolve(appRoot, candidate.source);
    const withinApp = relative(appRoot, sourcePath);
    if (isAbsolute(candidate.source) || withinApp === ".." || withinApp.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`)) {
      throw new Error(`candidate source must stay inside the app: ${candidate.source}`);
    }

    const base = { id: candidate.id, description: candidate.name, benefit: selection.benefit.trim() };
    if (candidate.kind === "e2e") {
      if (selection.argv) throw new Error(`e2e candidate ${selection.id} runs through runner e2e; do not add argv`);
      if (!candidate.films) throw new Error(`e2e test ${candidate.source} does not film itself: write a demo test from it (workflows/e2e.md) and add that one to app.yaml`);
      const project = resolve(appRoot, candidate.project ?? ".");
      return { ...base, runner: "e2e", cwd: relative(configDir, project) || ".", test: relative(project, sourcePath) };
    }
    let step: { maestro: string } | { run: string[] };
    if (candidate.kind === "maestro") {
      if (selection.argv) throw new Error(`Maestro candidate ${selection.id} already supplies its flow; do not add argv`);
      step = { maestro: relative(configDir, sourcePath) };
    } else {
      if (!selection.argv?.length || selection.argv.some((arg) => !arg.trim())) {
        throw new Error(`integration candidate ${selection.id} needs an exact argv array; no command is inferred`);
      }
      step = { run: [...selection.argv] };
    }
    return { ...base, runner: "scene", steps: [step] };
  });
}
