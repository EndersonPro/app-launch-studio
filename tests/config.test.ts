import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { appConfigJsonSchema, expandEnv, looksSecret, parseConfig, redactEnv } from "../skills/app-launch-studio/scripts/lib/config.ts";
import { validate } from "../skills/app-launch-studio/scripts/lib/schema.ts";

const SCHEMA_FILE = join(import.meta.dir, "..", "skills", "app-launch-studio", "assets", "schemas", "app.schema.json");

/** An app repo in a temp dir with `.app-launch/`, returning the app.yaml path to parse against. */
function fixture(files: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), "als-cfg-"));
  mkdirSync(join(root, ".app-launch"));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(root, name, ".."), { recursive: true });
    writeFileSync(join(root, name), content);
  }
  return { root, configPath: join(root, ".app-launch", "app.yaml") };
}

const MINIMAL = `
schemaVersion: 1
app:
  name: Orbit
demo:
  ios:
    bundleId: dev.example.orbit
  scenarios:
    - id: home-ledger
      description: Home shows who owes what
      benefit: See every balance at a glance
      runner: command
      command: [maestro, test, flows/home.yaml]
`;

describe("valid configs", () => {
  test("minimal config gets defaults and absolute paths", () => {
    const { root, configPath } = fixture();
    const { config, errors, warnings } = parseConfig(MINIMAL, configPath);
    expect(errors).toEqual([]);
    // Saying how the demo is made repeatable is asked for, never required.
    expect(warnings.map((w) => w.path)).toEqual(["$.demo.mode"]);
    expect(config?.demo.mode).toBeUndefined();
    expect(config?.app).toEqual({ name: "Orbit", root, framework: "unknown" });
    expect(config?.product).toEqual({ language: "en", productDoc: join(root, ".app-launch", "PRODUCT.md"), designDoc: join(root, ".app-launch", "DESIGN.md") });
    expect(config?.capture).toEqual({ codec: "hevc", recorder: "simctl", agentDevice: ["agent-device", "--platform", "ios", "--udid", "{udid}", "--session", "app-launch-{udid}"] });
    expect(config?.demo.scenarios[0]).toEqual({
      id: "home-ledger",
      description: "Home shows who owes what",
      benefit: "See every balance at a glance",
      runner: "command",
      run: { command: ["maestro", "test", "flows/home.yaml"], cwd: root, timeoutSeconds: 60, env: {} },
      leadInSeconds: 1,
      holdSeconds: 1.5,
    });
  });

  test("a file written for the old flat films still loads, and says what to remove", () => {
    const { configPath } = fixture();
    const r = parseConfig(`${MINIMAL}production:\n  formats: [landscape]\n  sampleSeconds: 8\n`, configPath);
    expect(r.errors).toEqual([]);
    expect(r.warnings.map((w) => w.path)).toEqual(["$.production", "$.demo.mode"]);
  });

  test("relative paths resolve against app.yaml's folder, not the process cwd", () => {
    const { root, configPath } = fixture({ "tool/e2e/README.md": "", "captures/intro.mov": "" });
    const yaml = `
schemaVersion: 1
app: { name: Orbit, root: .. }
demo:
  ios: { bundleId: dev.example.orbit, appPath: ../build/Runner.app }
  mode: { kind: emulators }
  ready: { command: [curl, -sf, "http://127.0.0.1:4000"], cwd: ../tool/e2e, timeoutSeconds: 5 }
  scenarios:
    - { id: intro, description: d, benefit: b, runner: import, file: ../captures/intro.mov }
`;
    const { config, errors, warnings } = parseConfig(yaml, configPath);
    expect(errors).toEqual([]);
    expect(config?.demo.ready?.cwd).toBe(join(root, "tool", "e2e"));
    expect(config?.demo.scenarios[0]?.file).toBe(join(root, "captures", "intro.mov"));
    expect(config?.demo.ios.appPath).toBe(join(root, "build", "Runner.app"));
    // A missing build is a warning, not an error: it may be built later.
    expect(warnings).toEqual([{ path: "$.demo.ios.appPath", message: `not built yet: ${join(root, "build", "Runner.app")}` }]);
  });

  test("demo mode: kind, build and its checks", () => {
    const { root, configPath } = fixture({ "build/Runner.app/Info.plist": "" });
    const yaml = (mode: string, extra = "") => `
schemaVersion: 1
app: { name: Orbit, root: .. }
demo:
  ios: { bundleId: dev.example.orbit${extra} }
  mode: ${mode}
  scenarios:
    - { id: intro, description: d, benefit: b, runner: command, command: ["true"] }
`;
    const built = parseConfig(yaml("{ kind: demo-build, build: { command: [flutter, build, ios, --simulator, --dart-define=DEMO=true] }, notes: fixtures and canned AI }", ", appPath: ../build/Runner.app"), configPath);
    expect(built.errors).toEqual([]);
    expect(built.warnings).toEqual([]);
    expect(built.config?.demo.mode).toEqual({
      kind: "demo-build",
      build: { command: ["flutter", "build", "ios", "--simulator", "--dart-define=DEMO=true"], cwd: root, timeoutSeconds: 900, env: {} },
      notes: "fixtures and canned AI",
    });
    // The build must say where it writes, or capture has nothing to install.
    expect(parseConfig(yaml("{ kind: demo-build, build: { command: [make, demo] } }"), configPath).errors.map((e) => e.path)).toEqual(["$.demo.mode.build"]);
    // Emulators without a ready check: capture cannot tell they are down.
    expect(parseConfig(yaml("{ kind: emulators }"), configPath).warnings.map((w) => w.path)).toEqual(["$.demo.ready"]);
    expect(parseConfig(yaml("{ kind: live }"), configPath).errors[0]?.path).toBe("$.demo.mode.kind");
    // Secrets in the build env follow the same rule as every command.
    expect(parseConfig(yaml("{ kind: demo-build, build: { command: [make], env: { API_KEY: abc } } }", ", appPath: ../build/Runner.app"), configPath).errors[0]?.path).toBe("$.demo.mode.build.env.API_KEY");
  });

  test("absolute paths are kept", () => {
    const { root, configPath } = fixture();
    const { config } = parseConfig(MINIMAL.replace("name: Orbit", `name: Orbit\n  root: ${root}`), configPath);
    expect(config?.app.root).toBe(root);
  });

  test("secret env values are accepted only as ${NAME} references", () => {
    const { configPath } = fixture();
    const yaml = MINIMAL.replace("command: [maestro", 'env: { E2E_PASSWORD: "${E2E_PASSWORD}", E2E_EMAIL: ana@seed.test }\n      command: [maestro');
    const { config, errors } = parseConfig(yaml, configPath);
    expect(errors).toEqual([]);
    expect(config?.demo.scenarios[0]?.run?.env).toEqual({ E2E_PASSWORD: "${E2E_PASSWORD}", E2E_EMAIL: "ana@seed.test" });
  });
});

describe("invalid configs", () => {
  function errorsFor(yaml: string, files: Record<string, string> = {}) {
    const { configPath } = fixture(files);
    return parseConfig(yaml, configPath).errors;
  }

  test("reports YAML syntax errors", () => {
    expect(errorsFor("app: [unclosed")[0]?.message).toStartWith("invalid YAML");
  });

  test("reports missing required fields with their paths", () => {
    const errors = errorsFor("schemaVersion: 1\napp: {}\n");
    expect(errors).toContainEqual({ path: "$.app.name", message: "is required" });
    expect(errors).toContainEqual({ path: "$.demo", message: "is required" });
  });

  test("rejects unknown keys, so typos are not ignored", () => {
    expect(errorsFor(MINIMAL.replace("bundleId:", "bundleID: x\n    bundleId:"))).toContainEqual({ path: "$.demo.ios.bundleID", message: "unknown key" });
  });

  test("rejects newer and older schema versions with a clear message", () => {
    expect(errorsFor(MINIMAL.replace("schemaVersion: 1", "schemaVersion: 2"))[0]?.message).toContain("newer than this skill understands");
    expect(errorsFor(MINIMAL.replace("schemaVersion: 1", "schemaVersion: 0"))).toContainEqual({ path: "$.schemaVersion", message: "must be >= 1" });
  });

  test("rejects bad values", () => {
    const errors = errorsFor(
      MINIMAL.replace("id: home-ledger", "id: Home Ledger")
        .replace("runner: command", "runner: maestro")
        .replace("bundleId: dev.example.orbit", "bundleId: orbit"),
    );
    expect(errors.map((e) => e.path)).toEqual(["$.demo.ios.bundleId", "$.demo.scenarios[0].id", "$.demo.scenarios[0].runner"]);
  });

  test("rejects duplicate scenario ids", () => {
    const yaml = `${MINIMAL}    - { id: home-ledger, description: d, benefit: b, runner: command, command: [x] }\n`;
    expect(errorsFor(yaml)).toContainEqual({ path: "$.demo.scenarios[1].id", message: 'duplicate id "home-ledger"' });
  });

  test("rejects an empty command and a shell string instead of argv", () => {
    expect(errorsFor(MINIMAL.replace("[maestro, test, flows/home.yaml]", "[]"))).toContainEqual({ path: "$.demo.scenarios[0].command", message: "needs at least 1 item(s)" });
    expect(errorsFor(MINIMAL.replace("[maestro, test, flows/home.yaml]", '"maestro test flows/home.yaml"'))[0]?.message).toBe("expected a list, got string");
  });

  test("checks runner-specific fields", () => {
    const noCommand = MINIMAL.replace("      command: [maestro, test, flows/home.yaml]\n", "");
    expect(errorsFor(noCommand)).toContainEqual({ path: "$.demo.scenarios[0].command", message: "is required when runner is command" });
    const importNoFile = noCommand.replace("runner: command", "runner: import");
    expect(errorsFor(importNoFile)).toContainEqual({ path: "$.demo.scenarios[0].file", message: "is required when runner is import" });
    const importMissing = importNoFile.replace("runner: import", "runner: import\n      file: ../nope.mp4");
    expect(errorsFor(importMissing)[0]?.message).toStartWith("not found:");
    const importGif = importNoFile.replace("runner: import", "runner: import\n      file: ../clip.gif");
    expect(errorsFor(importGif, { "clip.gif": "" })[0]?.message).toBe("must be an .mp4 or .mov file");
  });

  test("rejects directories that do not exist", () => {
    expect(errorsFor(MINIMAL.replace("name: Orbit", "name: Orbit\n  root: ../missing"))[0]?.path).toBe("$.app.root");
    expect(errorsFor(MINIMAL.replace("command: [maestro", "cwd: ../nope\n      command: [maestro"))[0]?.path).toBe("$.demo.scenarios[0].cwd");
  });

  test("refuses paid-provider keys smuggled through a reference under another name", () => {
    const smuggled = errorsFor(MINIMAL.replace("command: [maestro", 'env: { MY_VAR: "${GEMINI_API_KEY}" }\n      command: [maestro'));
    expect(smuggled).toContainEqual({ path: "$.demo.scenarios[0].env.MY_VAR", message: "paid-provider keys are not allowed" });
  });

  test("rejects prototype keys, null values and import scenarios with command fields", () => {
    expect(errorsFor(MINIMAL.replace("name: Orbit", "name: Orbit\n  constructor: 1"))).toContainEqual({ path: "$.app.constructor", message: "unknown key" });
    expect(errorsFor(MINIMAL.replace("name: Orbit", "name: Orbit\n  root:"))).toContainEqual({ path: "$.app.root", message: "expected a string, got null" });
    const importWithCwd = `${MINIMAL}    - { id: intro, description: d, benefit: b, runner: import, file: ../clip.mp4, cwd: /nope, env: { X_PASSWORD: lit } }\n`;
    const errors = errorsFor(importWithCwd, { "clip.mp4": "" });
    expect(errors).toContainEqual({ path: "$.demo.scenarios[1].cwd", message: "only applies to runner command" });
    expect(errors).toContainEqual({ path: "$.demo.scenarios[1].env", message: "only applies to runner command" });
  });

  test("accepts product docs next to app.yaml when app.yaml lives outside the app", () => {
    const { root } = fixture();
    const elsewhere = mkdtempSync(join(tmpdir(), "als-cfg-elsewhere-"));
    const yaml = MINIMAL.replace("name: Orbit", `name: Orbit\n  root: ${root}`);
    const { config, errors } = parseConfig(yaml, join(elsewhere, "app.yaml"));
    expect(errors).toEqual([]);
    expect(config?.product.productDoc).toBe(join(elsewhere, "PRODUCT.md"));
  });

  test("keeps product docs inside the app root", () => {
    const yaml = MINIMAL.replace("demo:", "product: { productDoc: ../../outside.md }\ndemo:");
    expect(errorsFor(yaml)[0]?.path).toBe("$.product.productDoc");
  });

  test("rejects literal secrets and paid-provider keys in env", () => {
    const literal = errorsFor(MINIMAL.replace("command: [maestro", "env: { E2E_PASSWORD: hunter2 }\n      command: [maestro"));
    expect(literal[0]?.path).toBe("$.demo.scenarios[0].env.E2E_PASSWORD");
    expect(literal[0]?.message).toContain("looks like a secret");
    const paid = errorsFor(MINIMAL.replace("command: [maestro", 'env: { GEMINI_API_KEY: "${GEMINI_API_KEY}" }\n      command: [maestro'));
    expect(paid).toContainEqual({ path: "$.demo.scenarios[0].env.GEMINI_API_KEY", message: "paid-provider keys are not allowed" });
  });
});

describe("expandEnv", () => {
  test("fills ${NAME} references anywhere in a value and lists missing ones", () => {
    const result = expandEnv({ A: "${HOME_X}", B: "plain", C: "${MISSING_Y}", AUTH_HEADER: "Bearer ${TOK}" }, { HOME_X: "1", TOK: "t" });
    expect(result).toEqual({ env: { A: "1", B: "plain", AUTH_HEADER: "Bearer t" }, missing: ["MISSING_Y"], refused: [] });
  });

  test("refuses paid-provider keys as names or references", () => {
    const result = expandEnv({ MY_VAR: "${GEMINI_API_KEY}", OPENAI_API_KEY: "x" }, { GEMINI_API_KEY: "secret" });
    expect(result.env).toEqual({});
    expect(result.refused.sort()).toEqual(["GEMINI_API_KEY", "OPENAI_API_KEY"]);
  });
});

describe("secret handling", () => {
  test("looksSecret matches name segments, not substrings", () => {
    for (const name of ["API_KEY", "E2E_PASSWORD", "AUTH_HEADER", "SENTRY_DSN", "SESSION_COOKIE", "PRIVATE_PEM"]) expect(looksSecret(name)).toBe(true);
    for (const name of ["KEYBOARD_LAYOUT", "E2E_EMAIL", "MONKEY", "TOKENIZER_MODE"]) expect(looksSecret(name)).toBe(false);
  });

  test("a secret may wrap a reference in a scheme word, but not carry a literal", () => {
    const { configPath } = fixture();
    const ok = parseConfig(MINIMAL.replace("command: [maestro", 'env: { AUTH_HEADER: "Bearer ${TOK}" }\n      command: [maestro'), configPath);
    expect(ok.errors).toEqual([]);
    const literal = parseConfig(MINIMAL.replace("command: [maestro", 'env: { AUTH_HEADER: "Bearer abc123-${TOK}" }\n      command: [maestro'), configPath);
    expect(literal.errors[0]?.path).toBe("$.demo.scenarios[0].env.AUTH_HEADER");
  });

  test("redactEnv hides literal values and keeps references", () => {
    expect(redactEnv({ A: "${X}", B: "plain", C: "Bearer ${T}" })).toEqual({ A: "${X}", B: "<redacted>", C: "Bearer ${T}" });
  });
});

describe("language", () => {
  test("accepts common BCP 47 tags", () => {
    const { configPath } = fixture();
    for (const lang of ["es", "es-CO", "es-419", "zh-Hans", "pt-BR"]) {
      expect(parseConfig(MINIMAL.replace("demo:", `product: { language: ${lang} }\ndemo:`), configPath).errors).toEqual([]);
    }
  });
});

describe("home paths", () => {
  test("~/ expands to the home directory", () => {
    const { configPath } = fixture();
    const yaml = MINIMAL.replace("name: Orbit", "name: Orbit\n  root: ~/").replace("demo:", "product: { productDoc: ~/PRODUCT.md, designDoc: ~/DESIGN.md }\ndemo:");
    const { config, errors } = parseConfig(yaml, configPath);
    expect(errors).toEqual([]);
    expect(config?.app.root).toBe(homedir());
    expect(config?.product.productDoc).toBe(join(homedir(), "PRODUCT.md"));
  });
});

describe("JSON Schema", () => {
  test("the published schema file matches the spec", async () => {
    const published = JSON.parse(await Bun.file(SCHEMA_FILE).text());
    // Regenerate with: bun skills/app-launch-studio/scripts/config.ts schema > skills/app-launch-studio/assets/schemas/app.schema.json
    expect(published).toEqual(appConfigJsonSchema());
  });
});

describe("schema validate()", () => {
  test("does not mutate input and fills nested defaults", () => {
    const input = { a: {} };
    const spec = { kind: "object", properties: { a: { kind: "object", properties: { n: { kind: "number", default: 3 } } } } } as const;
    const { value, issues } = validate(spec, input);
    expect(issues).toEqual([]);
    expect(value).toEqual({ a: { n: 3 } });
    expect(input).toEqual({ a: {} });
  });

  test("names the wrong type", () => {
    const { issues } = validate({ kind: "number" }, "5");
    expect(issues).toEqual([{ path: "$", message: "expected a number, got string" }]);
  });
});

describe("scene scenarios", () => {
  const scene = (steps: string, extra = "") => `
schemaVersion: 1
app:
  name: Orbit
demo:
  ios:
    bundleId: dev.example.orbit
  scenarios:
    - id: capture
      description: d
      benefit: b
      runner: scene
${extra}      steps:
${steps}`;

  test("steps become a scene with one action each, relative to app.yaml's folder", () => {
    const { root, configPath } = fixture({ ".app-launch/flows/open.yaml": "appId: x\n---\n", ".app-launch/flows/open.ad": "open x\n" });
    const { config, errors } = parseConfig(
      scene(`        - maestro: flows/open.yaml
        - replay: flows/open.ad
        - run: [npm, run, e2e:open, --, --device, sim]
        - type: "Taxi al aeropuerto 45 mil"
        - tap: 'id="send"'
        - wait: 'id="draft"'
          timeoutMs: 20000
        - pause: 800
        - tapAt: [201, 310]
        - scroll: down
          until: 'id="seal"'
        - waitText: Gasto creado
          optional: true
`),
      configPath,
    );
    expect(errors).toEqual([]);
    const s = config?.demo.scenarios[0];
    expect(s?.runner).toBe("scene");
    expect(s?.scene?.cwd).toBe(root); // like commands: the app root
    expect(s?.scene?.steps).toEqual([
      { action: "maestro", flow: join(root, ".app-launch", "flows", "open.yaml"), optional: false },
      { action: "replay", script: join(root, ".app-launch", "flows", "open.ad"), optional: false },
      { action: "run", argv: ["npm", "run", "e2e:open", "--", "--device", "sim"], optional: false },
      { action: "type", text: "Taxi al aeropuerto 45 mil", optional: false },
      { action: "tap", selector: 'id="send"', optional: false },
      { action: "wait", selector: 'id="draft"', timeoutMs: 20000, optional: false },
      { action: "pause", ms: 800, optional: false },
      { action: "tapAt", x: 201, y: 310, optional: false },
      { action: "scroll", direction: "down", until: 'id="seal"', optional: false },
      { action: "waitText", text: "Gasto creado", timeoutMs: 10000, optional: true },
    ]);
  });

  test("rejects steps with no action, two actions, misplaced options, secrets in typed text and missing flows", () => {
    const { configPath } = fixture();
    const errs = (steps: string, extra = "") => parseConfig(scene(steps, extra), configPath).errors.map((e) => `${e.path}: ${e.message}`).join("\n");
    expect(errs("        - optional: true\n")).toContain("needs one action");
    expect(errs("        - { tap: a, type: b }\n")).toContain("has 2 actions (tap, type)");
    expect(errs("        - { tap: a, until: b }\n")).toContain("until: only applies to scroll");
    expect(errs("        - { tap: a, timeoutMs: 500 }\n")).toContain("timeoutMs: only applies to wait or waitText");
    expect(errs('        - type: "${CF_SEED_PASSWORD}"\n')).toContain("never type secrets");
    expect(errs("        - maestro: flows/nope.yaml\n")).toContain("not a flow file");
    expect(errs("        - maestro: .\n")).toContain("not a flow file");
    expect(errs('        - type: "-5 dólares"\n')).toContain("cannot start with -");
    expect(errs('        - run: [./e2e.sh, "${TOKEN}"]\n')).toContain("pass secrets through the scenario env");
    expect(errs("        - replay: flows/nope.ad\n")).toContain("not a script file");
    expect(errs("        - { tap: a }\n", "      command: [x]\n")).toContain("runner scene uses steps, not command");
  });

  test("a scene needs steps, and steps belong to scenes only", () => {
    const { configPath } = fixture();
    const noSteps = MINIMAL.replace("runner: command\n      command: [maestro, test, flows/home.yaml]", "runner: scene");
    expect(parseConfig(noSteps, configPath).errors.map((e) => e.message).join()).toContain("is required when runner is scene");
    const stray = MINIMAL.replace("command: [maestro, test, flows/home.yaml]", "command: [maestro, test, flows/home.yaml]\n      steps: [{ tap: a }]");
    expect(parseConfig(stray, configPath).errors.map((e) => e.message).join()).toContain("only applies to runner scene");
  });
});

describe("redactConfig", () => {
  test("hides literal env values of command and scene scenarios", async () => {
    const { redactConfig } = await import("../skills/app-launch-studio/scripts/config.ts");
    const { configPath } = fixture();
    const yaml = MINIMAL.replace("      command: [maestro, test, flows/home.yaml]", "      command: [maestro, test, flows/home.yaml]\n      env: { MAESTRO_SEED_EMAIL: ana@seed.test }") + "    - { id: scene, description: d, benefit: b, runner: scene, env: { MAESTRO_SEED_EMAIL: ana@seed.test, MAESTRO_PASSWORD: \"${PW}\" }, steps: [{ tap: a }] }\n";
    const { config, errors } = parseConfig(yaml, configPath);
    expect(errors).toEqual([]);
    if (!config) throw new Error("no config");
    const text = JSON.stringify(redactConfig(config));
    expect(text).not.toContain("ana@seed.test");
    expect(text).toContain("${PW}");
  });
});

