import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { candidatesFor, scenarioDraftFor } from "../skills/app-launch-studio/scripts/lib/flow-candidates.ts";
import { runFlowCandidates } from "../skills/app-launch-studio/scripts/flow-candidates.ts";
import { loadConfig, parseConfig } from "../skills/app-launch-studio/scripts/lib/config.ts";

const files = {
  e2eFlows: [
    { path: ".maestro/flows/02_settings.yaml", appId: "com.example.notes", name: "Settings" },
    { path: ".maestro/flows/01_create_note.yaml", appId: "com.example.notes", name: "Create a note" },
  ],
  e2eTests: [],
  integrationTests: ["integration_test/note_flow_test.dart"],
};

describe("flow candidates", () => {
  test("returns stable candidates with source and visible-benefit guidance", () => {
    const first = candidatesFor(files);
    expect(candidatesFor(files)).toEqual(first);
    expect(first.map((candidate) => candidate.source)).toEqual([
      ".maestro/flows/01_create_note.yaml",
      ".maestro/flows/02_settings.yaml",
      "integration_test/note_flow_test.dart",
    ]);
    expect(first.every((candidate) => candidate.id && candidate.benefitPrompt.includes("visible"))).toBe(true);
    expect(first[0]).toMatchObject({ kind: "maestro", name: "Create a note", appId: "com.example.notes" });
    expect(first[2]).toMatchObject({ kind: "integration", name: "note flow test" });
  });

  test("creates scenarios only for the human selections and keeps source paths", () => {
    const candidates = candidatesFor(files);
    const selected = scenarioDraftFor(candidates, [{ id: candidates[0]!.id, benefit: "Save a note in one place." }], {
      appRoot: "/apps/notes",
      configDir: "/apps/notes/.app-launch",
      iosBundleId: "com.example.notes",
    });
    expect(selected).toEqual([{
      id: candidates[0]!.id,
      description: "Create a note",
      benefit: "Save a note in one place.",
      runner: "scene",
      steps: [{ maestro: "../.maestro/flows/01_create_note.yaml" }],
    }]);
  });

  test("requires explicit benefit and command argv for integration tests", () => {
    const candidates = candidatesFor(files);
    expect(() => scenarioDraftFor(candidates, [{ id: candidates[0]!.id, benefit: "  " }], {
      appRoot: "/apps/notes", configDir: "/apps/notes/.app-launch", iosBundleId: "com.example.notes",
    })).toThrow("visible user benefit");
    expect(() => scenarioDraftFor(candidates, [{ id: candidates[2]!.id, benefit: "Create a note." }], {
      appRoot: "/apps/notes", configDir: "/apps/notes/.app-launch", iosBundleId: "com.example.notes",
    })).toThrow("exact argv");
  });

  test("uses only the exact argv supplied by the human for an integration candidate", () => {
    const candidates = candidatesFor(files);
    const selected = scenarioDraftFor(candidates, [{
      id: candidates[2]!.id,
      benefit: "Track a task from the app.",
      argv: ["bun", "test", "integration_test/note_flow_test.dart"],
    }], { appRoot: "/apps/notes", configDir: "/apps/notes/.app-launch", iosBundleId: "com.example.notes" });
    expect(selected[0]).toMatchObject({ runner: "scene", steps: [{ run: ["bun", "test", "integration_test/note_flow_test.dart"] }] });
  });

  test("does not draft a flow for a different iOS app id", () => {
    const candidates = candidatesFor(files);
    expect(() => scenarioDraftFor(candidates, [{ id: candidates[0]!.id, benefit: "Save a note." }], {
      appRoot: "/apps/notes", configDir: "/apps/notes/.app-launch", iosBundleId: "com.other.app",
    })).toThrow("does not match the configured iOS app");
  });

  test("scenario drafts pass the existing config validator for any app", () => {
    const root = mkdtempSync(join(tmpdir(), "als-flow-candidate-"));
    const configDir = join(root, ".app-launch");
    mkdirSync(join(root, ".maestro", "flows"), { recursive: true });
    mkdirSync(configDir);
    writeFileSync(join(root, ".maestro", "flows", "create.yaml"), "appId: com.example.notes\n---\n- launchApp\n");
    const candidates = candidatesFor({ e2eFlows: [{ path: ".maestro/flows/create.yaml", appId: "com.example.notes", name: "Create a note" }], e2eTests: [], integrationTests: [] });
    const scenarios = scenarioDraftFor(candidates, [{ id: candidates[0]!.id, benefit: "Save a note for later." }], {
      appRoot: root, configDir, iosBundleId: "com.example.notes",
    });
    const configPath = join(configDir, "app.yaml");
    const source = `schemaVersion: 1\napp:\n  name: Orbit Notes\ndemo:\n  ios:\n    bundleId: com.example.notes\n  scenarios:\n${scenarios.map((scenario) => `    - id: ${scenario.id}\n      description: ${scenario.description}\n      benefit: ${scenario.benefit}\n      runner: scene\n      steps:\n        - maestro: ../.maestro/flows/create.yaml\n`).join("")}`;
    const validated = parseConfig(source, configPath);
    expect(validated.errors).toEqual([]);
    expect(validated.config?.demo.scenarios).toHaveLength(1);
  });

  test("CLI lists candidates and writes a validated sidecar without changing app.yaml", async () => {
    const root = mkdtempSync(join(tmpdir(), "als-flow-cli-"));
    const configDir = join(root, ".app-launch");
    mkdirSync(join(root, ".maestro", "flows"), { recursive: true });
    mkdirSync(join(root, "integration_test"));
    mkdirSync(configDir);
    writeFileSync(join(root, ".maestro", "flows", "add-task.yaml"), "appId: org.example.tasks\nname: Add a task\n---\n- launchApp\n");
    writeFileSync(join(root, "integration_test", "task_test.dart"), "void main() {}\n");
    const basePath = join(configDir, "app.yaml");
    const base = "schemaVersion: 1\napp: { name: Orbit Tasks }\ndemo:\n  ios: { bundleId: org.example.tasks }\n  scenarios:\n    - { id: old, description: Old, benefit: Old flow, runner: command, command: [echo, old] }\n";
    writeFileSync(basePath, base);
    const listed = await runFlowCandidates(["list", root]);
    const candidates = listed.output.candidates as { id: string; kind: string }[];
    const candidate = candidates.find((item) => item.kind === "maestro");
    expect(listed.code).toBe(0);
    expect(candidate?.id).toBeTruthy();
    const drafted = await runFlowCandidates(["draft", root, "--choose", `${candidate!.id}=Create a task quickly`]);
    expect(drafted.code).toBe(0);
    const draftPath = join(configDir, "flow-showcase.draft.yaml");
    expect((await loadConfig(draftPath)).errors).toEqual([]);
    expect((await loadConfig(draftPath)).config?.demo.scenarios.map((scenario) => scenario.id)).toEqual([candidate!.id]);
    expect(await Bun.file(basePath).text()).toBe(base);
    expect((await runFlowCandidates(["draft", root, "--choose", `${candidate!.id}=Create a task quickly`])).code).toBe(1);
    const integration = candidates.find((item) => item.kind === "integration")!;
    const argv = ["bun", "test", "integration_test/task_test.dart"];
    const integrationPath = join(configDir, "integration.draft.yaml");
    const runDraft = await runFlowCandidates(["draft", root, "--choose", `${integration.id}=Track a task`, "--run", `${integration.id}=${JSON.stringify(argv)}`, "--output", integrationPath]);
    expect(runDraft.code).toBe(0);
    const written = Bun.YAML.parse(await Bun.file(integrationPath).text()) as { demo: { scenarios: { steps: { run: string[] }[] }[] } };
    expect(written.demo.scenarios[0]?.steps[0]?.run).toEqual(argv);
  });

  test("finds e2e.com tests; drafts one that films itself and explains one that does not", async () => {
    const root = mkdtempSync(join(tmpdir(), "als-flow-e2e-"));
    const configDir = join(root, ".app-launch");
    const put = (path: string, text: string) => {
      mkdirSync(join(root, path, ".."), { recursive: true });
      writeFileSync(join(root, path), text);
    };
    put(".app-launch/app.yaml", "schemaVersion: 1\napp: { name: Orbit Tasks }\ndemo:\n  ios: { bundleId: org.example.tasks }\n  scenarios:\n    - { id: old, description: Old, benefit: Old flow, runner: command, command: [echo, old] }\n");
    put(".app-launch/e2e/e2e.config.ts", "");
    put(".app-launch/e2e/tests/share.e2e.ts", "test('share a list', async ({ app }) => { const film = filming({ app }); });");
    put("tool/e2e/e2e.config.ts", "");
    put("e2e/e2e.config.ts", "");
    put("e2e/package.json", "{}");
    put("e2e/film.ts", "");
    put("tool/e2e/tests/01_login.e2e.ts", "test('01_login', { tags: ['base'] }, async () => {});");
    put("other/loose.e2e.ts", "no project around it");
    const candidates = (await runFlowCandidates(["list", root])).output.candidates as { id: string; kind: string; source: string; name: string; films?: boolean }[];
    expect(candidates.map((c) => [c.kind, c.source, c.name, c.films])).toEqual([
      ["e2e", ".app-launch/e2e/tests/share.e2e.ts", "share a list", true],
      ["e2e", "tool/e2e/tests/01_login.e2e.ts", "01_login", false],
    ]);
    const [films, plain] = candidates;
    const refused = await runFlowCandidates(["draft", root, "--choose", `${plain!.id}=Get in`]);
    expect(refused).toMatchObject({ code: 1 });
    expect(refused.output.error).toContain("does not film itself");
    expect((await runFlowCandidates(["draft", root, "--choose", `${films!.id}=Share in a tap`])).code).toBe(0);
    expect((await runFlowCandidates(["draft", root, "--choose", `${films!.id}=Share`, "--output", join(root, "d.yaml")])).output.error).toContain("next to");
    const drafted = await loadConfig(join(configDir, "flow-showcase.draft.yaml"));
    expect(drafted.config?.demo.scenarios[0]).toMatchObject({ runner: "e2e", benefit: "Share in a tap", e2e: { cwd: join(configDir, "e2e"), test: "tests/share.e2e.ts" } });
  });
});
