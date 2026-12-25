import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runFlowCandidates } from "../skills/app-launch-studio/scripts/flow-candidates.ts";
import { init } from "../skills/app-launch-studio/scripts/init.ts";
import { loadConfig } from "../skills/app-launch-studio/scripts/lib/config.ts";
import { candidatesFor, type ScenarioDraft, withScenarios } from "../skills/app-launch-studio/scripts/lib/flow-candidates.ts";

/** A PNG header: enough to know its width. */
const png = (width: number) => {
  const b = Buffer.alloc(24);
  b.write("\x89PNG\r\n", 0, "latin1");
  b.writeUInt32BE(width, 16);
  return b;
};

function app() {
  const root = mkdtempSync(join(tmpdir(), "als-flow-"));
  const put = (path: string, text: string | Buffer) => {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  put("package.json", '{ "name": "tasks", "dependencies": { "expo": "1" } }');
  put("app.json", '{ "expo": { "name": "Orbit Tasks", "version": "2.1.0", "ios": { "bundleIdentifier": "org.example.tasks" } } }');
  put("ios/Tasks/Images.xcassets/AppIcon.appiconset/small.png", png(60));
  put("ios/Tasks/Images.xcassets/AppIcon-Dev.appiconset/store.png", png(1024));
  put("ios/Tasks Watch App/Assets.xcassets/AppIcon.appiconset/a.png", png(1024));
  put("ios/build/Build/Products/Debug-iphonesimulator/TasksUITests-Runner.app/x", "");
  put("ios/build/Build/Products/Debug-iphonesimulator/Tasks.app/x", "");
  put("ios/Tasks/Images.xcassets/AppIcon.appiconset/store.png", png(1024));
  put(".maestro/flows/add-task.yaml", "appId: org.example.tasks\nname: Add a task\n---\n- launchApp\n");
  put(".maestro/flows/android.yaml", "appId: org.example.android\n---\n- tapOn: x\n");
  put("integration_test/task_test.dart", "void main() {}");
  put("tool/e2e/e2e.config.ts", "");
  put("tool/e2e/package.json", "{}");
  put("tool/e2e/tests/01_login.e2e.ts", "test('01_login', { tags: ['base'] }, async () => {});");
  put("other/loose.e2e.ts", "no project around it");
  return { root, put, config: join(root, ".app-launch", "app.yaml") };
}
type Listed = { id: string; kind: string; source: string; name: string; films?: boolean }[];
const list = async (root: string) => (await runFlowCandidates(["list", root])).output.candidates as Listed;

describe("from an app to its first scenarios", () => {
  test("init writes a valid app.yaml with what the repo says, once", async () => {
    const { root, config } = app();
    const made = await init(root);
    expect(made).toMatchObject({ ok: true, config });
    expect(made.confirm?.join()).toContain("demo.mode");
    const loaded = await loadConfig(config);
    expect(loaded.errors).toEqual([]);
    expect(loaded.warnings.map((w) => w.path)).toEqual(["$.demo.scenarios", "$.demo.mode"]);
    expect(loaded.config).toMatchObject({ app: { name: "Orbit Tasks", root, framework: "expo", icon: join(root, "ios/Tasks/Images.xcassets/AppIcon.appiconset/store.png") }, demo: { ios: { bundleId: "org.example.tasks", appPath: join(root, "ios/build/Build/Products/Debug-iphonesimulator/Tasks.app") }, scenarios: [] } });
    expect(readFileSync(join(root, ".app-launch", ".gitignore"), "utf8")).toContain("captures/");
    writeFileSync(config, "mine");
    expect((await init(root)).ok).toBe(false);
    expect(readFileSync(config, "utf8")).toBe("mine");
  });

  test("init can live outside the app, and asks for a bundle id it cannot find", async () => {
    const { root } = app();
    const dir = join(mkdtempSync(join(tmpdir(), "als-out-")), "launch");
    const made = await init(root, { dir });
    expect((await loadConfig(made.config as string)).config?.app.root).toBe(root);
    expect((await runFlowCandidates(["list", made.config as string])).output.root).toBe(root);
    const bare = mkdtempSync(join(tmpdir(), "als-bare-"));
    expect((await init(bare)).error).toContain("--bundle-id");
    expect((await init(bare, { bundleId: "org.example.bare" })).ok).toBe(true);
  });

  test("lists every kind of test, with stable ids, and not a test project's own files", async () => {
    const { root } = app();
    const candidates = await list(root);
    expect(candidates.map((c) => [c.kind, c.source, c.name])).toEqual([
      ["maestro", ".maestro/flows/add-task.yaml", "Add a task"],
      ["maestro", ".maestro/flows/android.yaml", "android"],
      ["integration", "integration_test/task_test.dart", "task test"],
      ["e2e", "tool/e2e/tests/01_login.e2e.ts", "01_login"],
    ]);
    expect(await list(root)).toEqual(candidates);
  });

  test("adds the choices that can film and says what the others need", async () => {
    const { root, put, config } = app();
    await init(root);
    put(".app-launch/e2e/e2e.config.ts", "");
    put(".app-launch/e2e/tests/share.e2e.ts", "test('share a list', async ({ app }) => { const film = filming({ app }); });");
    const id = Object.fromEntries((await list(root)).map((c) => [c.source.split("/").at(-1), c.id]));
    const choose = (name: string, benefit = "Faster: it's \"done\"") => ["--choose", `${id[name]}=${benefit}`];
    const r = await runFlowCandidates(["add", root, ...choose("add-task.yaml"), ...choose("share.e2e.ts"), ...choose("01_login.e2e.ts"), ...choose("android.yaml"), ...choose("task_test.dart")]);
    expect(r).toMatchObject({ code: 0, output: { added: ["add-task", "share"] } });
    const why = Object.fromEntries((r.output.skipped as { id: string; why: string }[]).map((s) => [s.id, s.why]));
    expect(why[id["01_login.e2e.ts"] as string]).toContain("does not film itself");
    expect(why[id["android.yaml"] as string]).toContain("org.example.android");
    expect(why[id["task_test.dart"] as string]).toContain("--run");
    expect((r.output.notes as string[]).join()).toContain("on camera");
    const again = await runFlowCandidates(["add", root, ...choose("add-task.yaml"), ...choose("task_test.dart"), "--run", `${id["task_test.dart"]}=["flutter","test","integration_test/task_test.dart"]`]);
    expect(again).toMatchObject({ code: 0, output: { added: ["add-task-2", "task-test"] } });
    put("my take.mov", "video");
    expect(await runFlowCandidates(["add", root, "--import", `${join(root, "my take.mov")}=Seen`])).toMatchObject({ code: 0, output: { added: ["my-take"] } });
    expect((await runFlowCandidates(["add", root, ...choose("01_login.e2e.ts")])).code).toBe(1);
    const { config: loaded, errors } = await loadConfig(config);
    expect(errors).toEqual([]);
    expect(loaded?.demo.scenarios).toMatchObject([
      { id: "add-task", benefit: "Faster: it's \"done\"", scene: { steps: [{ action: "maestro", flow: join(root, ".maestro/flows/add-task.yaml") }] } },
      { id: "share", e2e: { cwd: join(root, ".app-launch/e2e"), test: "tests/share.e2e.ts" } },
      { id: "add-task-2" },
      { id: "task-test", run: { command: ["flutter", "test", "integration_test/task_test.dart"], cwd: root } },
      { id: "my-take", file: join(root, "my take.mov") },
    ]);
  });

  test("bad arguments exit 2, a missing app.yaml says to run init", async () => {
    const { root } = app();
    for (const args of [[], ["list"], ["list", "/nope"], ["add", root], ["add", root, "--choose", "x"], ["add", root, "--import", "/nope.mp4=b"], ["add", root, "--choose", "a=b", "--run", "a=nope"], ["add", root, "--choose", "a=b", "--run", 'c=["x"]']]) {
      expect([args, (await runFlowCandidates(args)).code]).toEqual([args, 2]);
    }
    expect((await runFlowCandidates(["add", root, "--choose", "a=b"])).output.error).toContain("init.ts");
  });
});

describe("withScenarios", () => {
  const one: ScenarioDraft[] = [{ id: "new", description: "d", benefit: "b", runner: "scene", steps: [{ maestro: "f.yaml" }] }];
  const ids = (text: string) => (Bun.YAML.parse(text) as { demo: { scenarios: { id: string }[] } }).demo.scenarios.map((s) => s.id);

  test("goes after the last scenario and leaves the rest of the file as written", () => {
    const deep = "demo:\n  scenarios: # chosen\n    - id: a\n      steps:\n        - pause: 1\n\n    # about b\n    - id: b\ncapture: { codec: h264 } # keep\n";
    expect(ids(withScenarios(deep, one))).toEqual(["a", "b", "new"]);
    expect(withScenarios(deep, one)).toContain("\ncapture: { codec: h264 } # keep\n");
    expect(withScenarios(deep, one)).toContain("    # about b\n");
    expect(ids(withScenarios("demo:\n  scenarios:\n  - id: a\n  ios: { bundleId: x.y }\n", one))).toEqual(["a", "new"]);
    expect(ids(withScenarios("demo:\n  scenarios: []\n  ios: { bundleId: x.y }\n", one))).toEqual(["new"]);
    expect(() => withScenarios("demo: { scenarios: [] }\n", one)).toThrow("by hand");
  });
});

test("candidate ids do not depend on the order of the files", () => {
  const files = { e2eFlows: [{ path: "b.yaml" }, { path: "a.yaml" }], e2eTests: [], integrationTests: ["c.dart"] };
  expect(candidatesFor(files)).toEqual(candidatesFor({ ...files, e2eFlows: [...files.e2eFlows].reverse() }));
});
