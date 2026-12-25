/**
 * `.app-launch/app.yaml`: the per-app configuration written by onboard.
 *
 * Path rules: every path *field* (app.root, cwd, appPath, file, productDoc, designDoc)
 * resolves against the directory that holds app.yaml (normally `<app>/.app-launch/`), never
 * against the process cwd; a leading `~/` means the home directory. Commands are argv arrays
 * run without a shell, and their arguments are passed as written, so a relative argument
 * (`flows/home.yaml`, `./x.sh`) resolves against the command's own `cwd`, which defaults to
 * the app root. A `cwd` may point outside the app (a sibling backend repo, for example) but
 * must exist; productDoc and designDoc must stay inside the app root or app.yaml's folder.
 *
 * Secrets never live in the file: an env var whose name looks like a secret must get its
 * value from `${NAME}` references, filled from the developer's environment at run time.
 * References to paid-provider keys are refused, whatever the variable is called.
 */
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { E2eSpec } from "./e2e.ts";
import { isPaidProviderKey } from "./env.ts";
import { MARK_NAME } from "./marks.ts";
import { type SceneSpec, type SceneStep, STEP_ACTIONS, type StepAction } from "./scene.ts";
import { type Issue, type Spec, toJsonSchema, validate } from "./schema.ts";

export const SCHEMA_VERSION = 1;
export const FRAMEWORKS = ["flutter", "expo", "react-native", "ios-native", "unknown"] as const;

const ENV_KEY = "^[A-Za-z_][A-Za-z0-9_]*$";
/** Name segments (split on `_`) that mark a variable as secret. */
const SECRET_SEGMENTS = new Set(["KEY", "APIKEY", "TOKEN", "SECRET", "PASSWORD", "PASSWD", "PASS", "PWD", "CREDENTIAL", "CREDENTIALS", "AUTH", "COOKIE", "DSN", "PRIVATE", "SESSION"]);
const ENV_REF = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

export function looksSecret(name: string): boolean {
  return name.toUpperCase().split("_").some((segment) => SECRET_SEGMENTS.has(segment));
}

const commandFields: Record<string, Spec> = {
  command: { kind: "array", items: { kind: "string", minLength: 1 }, minItems: 1, description: "argv array, run without a shell" },
  cwd: { kind: "string", minLength: 1, description: "Working directory, relative to app.yaml's folder. Defaults to app.root." },
  timeoutSeconds: { kind: "number", min: 1, max: 3600, default: 60, description: "The command is stopped (with everything it started) after this." },
  env: {
    kind: "record",
    keyPattern: ENV_KEY,
    values: { kind: "string" },
    description: "Extra environment. Secret-looking names must use ${NAME} references.",
  },
};

const commandSpec = (description: string): Spec => ({ kind: "object", description, properties: commandFields, required: ["command"] });

/** How the app is made to show the same thing on every take (onboard.md, "Make the demo repeatable"). */
export const DEMO_MODES = ["demo-build", "emulators", "seed"] as const;

export const APP_CONFIG_SPEC: Spec = {
  kind: "object",
  description: "App Launch Studio per-app configuration (.app-launch/app.yaml).",
  required: ["schemaVersion", "app", "demo"],
  properties: {
    schemaVersion: { kind: "number", integer: true, min: SCHEMA_VERSION, max: SCHEMA_VERSION, description: "Config format version." },
    app: {
      kind: "object",
      required: ["name"],
      properties: {
        name: { kind: "string", minLength: 1, description: "Name as users see it on the device." },
        root: { kind: "string", minLength: 1, default: "..", description: "App repository root, relative to app.yaml's folder." },
        framework: { kind: "string", enum: FRAMEWORKS, default: "unknown", description: "Detected at onboard; informational only." },
        icon: { kind: "string", minLength: 1, description: "App icon (PNG), shown on the closing card. Relative to app.yaml's folder." },
      },
    },
    product: {
      kind: "object",
      properties: {
        language: { kind: "string", pattern: "^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$", default: "en", description: "Language of the commercial copy (BCP 47, e.g. es, es-CO, es-419)." },
        productDoc: { kind: "string", minLength: 1, default: "PRODUCT.md" },
        designDoc: { kind: "string", minLength: 1, default: "DESIGN.md" },
      },
    },
    demo: {
      kind: "object",
      required: ["ios", "scenarios"],
      properties: {
        ios: {
          kind: "object",
          required: ["bundleId"],
          properties: {
            bundleId: { kind: "string", pattern: "^[A-Za-z0-9-]+(\\.[A-Za-z0-9-]+)+$", description: "iOS bundle id (can differ from the Android id)." },
            device: { kind: "string", minLength: 1, description: "Simulator name or UDID. Default: the booted simulator." },
            appPath: { kind: "string", minLength: 1, description: "Simulator .app to install before capture (optional)." },
            appearance: { kind: "string", enum: ["light", "dark"], description: "Appearance forced before capture (optional)." },
          },
        },
        mode: {
          kind: "object",
          required: ["kind"],
          description: "How the app is made repeatable, so two takes of a scenario show the same thing.",
          properties: {
            kind: {
              kind: "string",
              enum: DEMO_MODES,
              description:
                "demo-build: the app's own demo mode (fixtures, fixed clock, canned AI and network, no ads or prompts) with the real UI. emulators: local backend emulators with a seed. seed: the real services with a synthetic account (least repeatable).",
            },
            build: {
              kind: "object",
              required: ["command"],
              description: "Builds the demo app into demo.ios.appPath (for example flutter build ios --simulator --dart-define=DEMO=true). Run by capture --build, never on its own.",
              properties: { ...commandFields, timeoutSeconds: { kind: "number", min: 1, max: 3600, default: 900, description: "The build is stopped after this." } },
            },
            notes: { kind: "string", minLength: 1, description: "What the mode fixes and what it leaves live, in a sentence or two." },
          },
        },
        ready: commandSpec("Exits 0 when the demo environment is up (for example, local emulators). Checked before capture."),
        setup: commandSpec("Runs once before a capture session. Must exit."),
        reset: commandSpec("Runs before each scenario to restore its initial state."),
        scenarios: {
          kind: "array",
          uniqueBy: "id",
          description: "Scenario ids must be unique. Empty until the owner chooses the flows.",
          items: {
            kind: "object",
            required: ["id", "description", "benefit", "runner"],
            jsonSchemaExtra: {
              allOf: [
                {
                  if: { properties: { runner: { const: "command" } }, required: ["runner"] },
                  then: { required: ["command"], not: { anyOf: [{ required: ["file"] }, { required: ["steps"] }] } },
                },
                {
                  if: { properties: { runner: { const: "scene" } }, required: ["runner"] },
                  then: { required: ["steps"], not: { anyOf: [{ required: ["command"] }, { required: ["file"] }] } },
                },
                {
                  if: { properties: { runner: { const: "import" } }, required: ["runner"] },
                  then: { required: ["file"], not: { anyOf: [{ required: ["command"] }, { required: ["cwd"] }, { required: ["env"] }, { required: ["steps"] }] } },
                },
                {
                  if: { properties: { runner: { const: "e2e" } }, required: ["runner"] },
                  then: { required: ["test"], not: { anyOf: [{ required: ["command"] }, { required: ["file"] }, { required: ["steps"] }, { required: ["verify"] }] } },
                },
              ],
            },
            properties: {
              id: { kind: "string", pattern: "^[a-z0-9][a-z0-9-]{0,62}$" },
              description: { kind: "string", minLength: 1 },
              benefit: { kind: "string", minLength: 1, description: "What the user gets, in plain words." },
              runner: {
                kind: "string",
                enum: ["command", "import", "scene", "e2e"],
                description: "command: run `command` while recording. scene: run `steps` (agent-device and Maestro) while recording, typing at a human pace. import: use an existing recording (`file`). e2e: run an e2e.com test (`test`) that records its own film.",
              },
              ...commandFields,
              timeoutSeconds: { kind: "number", min: 1, max: 3600, description: "The scenario is stopped (with everything it started) after this. Default 60; 300 for runner e2e, whose test also does the off-camera part." },
              steps: {
                kind: "array",
                minItems: 1,
                description: "runner: scene — on-camera steps, one action each (scripts/lib/scene.ts).",
                items: {
                  kind: "object",
                  // Exactly one action per step; the validator also checks options against the action.
                  jsonSchemaExtra: { oneOf: STEP_ACTIONS.map((a) => ({ required: [a] })) },
                  properties: {
                    maestro: { kind: "string", minLength: 1, description: "Maestro flow to run on this simulator (path relative to app.yaml's folder)." },
                    run: { kind: "array", minItems: 1, items: { kind: "string", minLength: 1 }, description: "Any argv, run in the scenario cwd with its env: an e2e test or a custom script that drives this simulator. No shell." },
                    replay: { kind: "string", minLength: 1, description: "agent-device script (.ad, saved with --save-script) to replay on this simulator (path relative to app.yaml's folder)." },
                    tap: { kind: "string", minLength: 1, description: "agent-device selector to tap, e.g. id=\"send\"." },
                    tapAt: { kind: "array", minItems: 2, maxItems: 2, items: { kind: "number", integer: true, min: 0, max: 5000 }, description: "Tap at [x, y] in points (the device's coordinate space). Last resort, when no selector is unique: it depends on the device and the layout." },
                    type: { kind: "string", minLength: 1, description: "Text to type into the focused field, at XCTest's pace (~13 keys/s). On camera: never a secret." },
                    wait: { kind: "string", minLength: 1, description: "agent-device selector to wait for." },
                    waitText: { kind: "string", minLength: 1, description: "Text to wait for." },
                    pause: { kind: "number", integer: true, min: 0, max: 30000, description: "Milliseconds to hold still, so the viewer can read." },
                    scroll: { kind: "string", enum: ["up", "down"] },
                    until: { kind: "string", minLength: 1, description: "scroll: selector to scroll to." },
                    delayMs: { kind: "number", integer: true, min: 0, max: 1000, description: "type: delay between keys (each key then costs a round trip, ~0.3 s)." },
                    timeoutMs: { kind: "number", integer: true, min: 100, max: 120000, description: "wait / waitText: how long to wait. Default 10000." },
                    optional: { kind: "boolean", default: false, description: "Carry on when this step fails." },
                    mark: {
                      kind: "string",
                      pattern: MARK_NAME,
                      description: "Names this step's moment in the recording (where the screen answers a tap, where a wait's target appears), so a film can say send+0.4 instead of seconds. Found from the picture after each capture.",
                    },
                  },
                },
              },
              test: { kind: "string", minLength: 1, description: "runner: e2e — test file inside the e2e.com project (`cwd`, by default the e2e folder next to app.yaml). It films one part with film.record." },
              target: { kind: "string", minLength: 1, description: "runner: e2e — target name in e2e.config.ts. Default ios." },
              file: { kind: "string", minLength: 1, description: "runner: import — MP4/MOV to use as the capture." },
              expected: { kind: "string", minLength: 1, description: "Visible end state, for review." },
              verify: {
                kind: "object",
                required: ["selector"],
                properties: { selector: { kind: "string", minLength: 1, description: "agent-device selector that must be visible at the end." } },
              },
              leadInSeconds: { kind: "number", min: 0, max: 10, default: 1, description: "Recorded before the flow starts; trimmed to taste later." },
              holdSeconds: { kind: "number", min: 0, max: 10, default: 1.5, description: "Recorded after the flow ends." },
            },
          },
        },
      },
    },
    capture: {
      kind: "object",
      properties: {
        codec: { kind: "string", enum: ["hevc", "h264"], default: "hevc", description: "simctl recordVideo codec." },
        recorder: { kind: "string", enum: ["simctl", "agent-device"], default: "simctl", description: "simctl runs xcrun simctl io recordVideo; agent-device records through agent-device (which also uses simctl on simulators)." },
        agentDevice: {
          kind: "array",
          items: { kind: "string", minLength: 1 },
          minItems: 1,
          default: ["agent-device", "--platform", "ios", "--udid", "{udid}"],
          description: "agent-device command and target flags; {udid} is replaced. Used to record (recorder: agent-device), and to verify scenario end states when a scenario has verify.selector.",
        },
      },
    },
  },
};

export function appConfigJsonSchema(): Record<string, unknown> {
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "urn:app-launch-studio:app-config:1",
    title: "App Launch Studio app.yaml",
    ...toJsonSchema(APP_CONFIG_SPEC),
  };
}

/** Step objects from YAML to SceneSteps: exactly one action each, options only where they apply. */
function sceneSteps(raw: Raw[], path: string, at: (p: string) => string, errors: Issue[]): SceneStep[] {
  const out: SceneStep[] = [];
  const marks = new Set<string>();
  raw.forEach((r, i) => {
    const p = `${path}[${i}]`;
    const actions = STEP_ACTIONS.filter((a) => r[a] !== undefined);
    if (actions.length !== 1) {
      errors.push({ path: p, message: actions.length === 0 ? `needs one action: ${STEP_ACTIONS.join(", ")}` : `has ${actions.length} actions (${actions.join(", ")}); give one per step` });
      return;
    }
    const action = actions[0] as StepAction;
    const allowed: Record<string, StepAction[]> = { until: ["scroll"], delayMs: ["type"], timeoutMs: ["wait", "waitText"] };
    for (const [opt, owners] of Object.entries(allowed)) {
      if (r[opt] !== undefined && !owners.includes(action)) errors.push({ path: `${p}.${opt}`, message: `only applies to ${owners.join(" or ")}` });
    }
    const optional = r.optional === true;
    const timeoutMs = (r.timeoutMs as number | undefined) ?? 10_000;
    const pushed = out.length;
    switch (action) {
      case "maestro": {
        const flow = at(r.maestro);
        if (!existsSync(flow) || !statSync(flow).isFile()) errors.push({ path: `${p}.maestro`, message: `not a flow file: ${flow}` });
        out.push({ action, flow, optional });
        break;
      }
      case "run": {
        const argv = r.run as string[];
        if (argv.some((a) => a.includes("${"))) errors.push({ path: `${p}.run`, message: "no ${NAME} in argv: pass secrets through the scenario env" });
        out.push({ action, argv: [...argv], optional });
        break;
      }
      case "replay": {
        const script = at(r.replay);
        if (!existsSync(script) || !statSync(script).isFile()) errors.push({ path: `${p}.replay`, message: `not a script file: ${script}` });
        out.push({ action, script, optional });
        break;
      }
      case "tap":
        out.push({ action, selector: r.tap, optional });
        break;
      case "tapAt":
        out.push({ action, x: (r.tapAt as number[])[0] as number, y: (r.tapAt as number[])[1] as number, optional });
        break;
      case "type":
        if (r.type.startsWith("-")) errors.push({ path: `${p}.type`, message: "cannot start with - (agent-device would read it as an option)" });
        if (/\$\{/.test(r.type)) errors.push({ path: `${p}.type`, message: "typed text is on camera: no ${NAME} references (never type secrets in a scene)" });
        out.push({ action, text: r.type, ...(r.delayMs !== undefined ? { delayMs: r.delayMs } : {}), optional });
        break;
      case "wait":
        out.push({ action, selector: r.wait, timeoutMs, optional });
        break;
      case "waitText":
        if (r.waitText.startsWith("-")) errors.push({ path: `${p}.waitText`, message: "cannot start with - (agent-device would read it as an option)" });
        out.push({ action, text: r.waitText, timeoutMs, optional });
        break;
      case "pause":
        out.push({ action, ms: r.pause, optional });
        break;
      case "scroll":
        out.push({ action, direction: r.scroll, ...(r.until ? { until: r.until } : {}), optional });
        break;
    }
    if (r.mark !== undefined) {
      if (marks.has(r.mark)) errors.push({ path: `${p}.mark`, message: `duplicate mark "${r.mark}"` });
      marks.add(r.mark);
      const last = out.length > pushed ? out.at(-1) : undefined;
      if (last) last.mark = r.mark;
    }
  });
  return out;
}

// ---------------------------------------------------------------- typed result

export interface CommandSpec {
  command: string[];
  /** Absolute. */
  cwd: string;
  timeoutSeconds: number;
  env: Record<string, string>;
}

export interface DemoMode {
  kind: (typeof DEMO_MODES)[number];
  build?: CommandSpec;
  notes?: string;
}

export interface Scenario {
  id: string;
  description: string;
  benefit: string;
  runner: "command" | "import" | "scene" | "e2e";
  /** Present when runner is "command". */
  run?: CommandSpec;
  /** Present when runner is "scene". */
  scene?: SceneSpec;
  /** Present when runner is "e2e". */
  e2e?: E2eSpec;
  /** Absolute; present when runner is "import". */
  file?: string;
  expected?: string;
  verifySelector?: string;
  leadInSeconds: number;
  holdSeconds: number;
}

export interface AppConfig {
  schemaVersion: 1;
  /** Absolute path of app.yaml. */
  configPath: string;
  /** Absolute folder that holds app.yaml; base for relative paths. */
  configDir: string;
  app: { name: string; root: string; framework: (typeof FRAMEWORKS)[number]; icon?: string };
  product: { language: string; productDoc: string; designDoc: string };
  demo: {
    ios: { bundleId: string; device?: string; appPath?: string; appearance?: "light" | "dark" };
    mode?: DemoMode;
    ready?: CommandSpec;
    setup?: CommandSpec;
    reset?: CommandSpec;
    scenarios: Scenario[];
  };
  capture: { codec: "hevc" | "h264"; recorder: "simctl" | "agent-device"; agentDevice: string[] };
}

export interface LoadResult {
  config?: AppConfig;
  /** Problems that make the config unusable. */
  errors: Issue[];
  /** Problems worth telling the developer about that do not block. */
  warnings: Issue[];
}

// ---------------------------------------------------------------- loading

type Raw = Record<string, any>;

export async function loadConfig(configPath: string): Promise<LoadResult> {
  const abs = resolve(configPath);
  let text: string;
  try {
    text = await Bun.file(abs).text();
  } catch {
    return { errors: [{ path: "$", message: `cannot read ${abs}` }], warnings: [] };
  }
  return parseConfig(text, abs);
}

/** Parses and validates app.yaml text. `configPath` anchors relative paths. */
export function parseConfig(text: string, configPath: string): LoadResult {
  let data: unknown;
  try {
    data = Bun.YAML.parse(text);
  } catch (error) {
    return { errors: [{ path: "$", message: `invalid YAML: ${(error as Error).message}` }], warnings: [] };
  }
  const version = (data as Raw | null)?.schemaVersion;
  if (typeof version === "number" && version > SCHEMA_VERSION) {
    return { errors: [{ path: "$.schemaVersion", message: `version ${version} is newer than this skill understands (${SCHEMA_VERSION}); update the skill` }], warnings: [] };
  }

  // Files written for the flat HyperFrames films (removed) still load.
  const old: Issue[] = [];
  if (data && typeof data === "object" && !Array.isArray(data) && "production" in data) {
    const { production: _, ...rest } = data as Raw;
    data = rest;
    old.push({ path: "$.production", message: "no longer used: a film sets its own format and length. Remove it" });
  }
  const { value, issues } = validate(APP_CONFIG_SPEC, data);
  if (issues.length > 0) return { errors: issues, warnings: old };
  const loaded = resolveConfig(value as Raw, resolve(configPath));
  return { ...loaded, warnings: [...old, ...loaded.warnings] };
}

function resolveConfig(raw: Raw, configPath: string): LoadResult {
  const errors: Issue[] = [];
  const warnings: Issue[] = [];
  const configDir = dirname(configPath);
  const at = (p: string) => {
    const expanded = p === "~" || p.startsWith("~/") ? join(homedir(), p.slice(1)) : p;
    return isAbsolute(expanded) ? resolve(expanded) : resolve(configDir, expanded);
  };
  const isDir = (p: string) => existsSync(p) && statSync(p).isDirectory();

  const root = at(raw.app.root);
  if (!isDir(root)) errors.push({ path: "$.app.root", message: `not a directory: ${root}` });

  const command = (spec: Raw, path: string): CommandSpec => {
    const cwd = spec.cwd ? at(spec.cwd) : root;
    if (!isDir(cwd)) errors.push({ path: `${path}.cwd`, message: `not a directory: ${cwd}` });
    return { command: [...spec.command], cwd, timeoutSeconds: spec.timeoutSeconds ?? 60, env: checkEnv(spec.env ?? {}, `${path}.env`, errors) };
  };
  const optionalCommand = (spec: Raw | undefined, path: string) => (spec ? command(spec, path) : undefined);

  const inside = (child: string, parent: string) => {
    const rel = relative(parent, child);
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  };
  const productDoc = at(raw.product.productDoc);
  const designDoc = at(raw.product.designDoc);
  for (const [field, doc] of [["productDoc", productDoc], ["designDoc", designDoc]] as const) {
    if (!inside(doc, root) && !inside(doc, configDir)) {
      errors.push({ path: `$.product.${field}`, message: `must be inside the app root (${root}) or next to app.yaml` });
    }
  }

  const icon = raw.app.icon ? at(raw.app.icon) : undefined;
  if (icon && !existsSync(icon)) errors.push({ path: "$.app.icon", message: `not found: ${icon}` });
  else if (icon && !/\.png$/i.test(icon)) errors.push({ path: "$.app.icon", message: "must be a .png file" });

  const ios = raw.demo.ios as Raw;
  const appPath = ios.appPath ? at(ios.appPath) : undefined;
  if (appPath && !existsSync(appPath)) warnings.push({ path: "$.demo.ios.appPath", message: `not built yet: ${appPath}` });

  const scenarios: Scenario[] = (raw.demo.scenarios as Raw[]).map((s, i) => {
    const path = `$.demo.scenarios[${i}]`;
    const scenario: Scenario = {
      id: s.id,
      description: s.description,
      benefit: s.benefit,
      runner: s.runner,
      leadInSeconds: s.leadInSeconds,
      holdSeconds: s.holdSeconds,
      ...(s.expected ? { expected: s.expected } : {}),
      ...(s.verify ? { verifySelector: s.verify.selector } : {}),
    };
    if (s.runner !== "scene" && s.steps !== undefined) errors.push({ path: `${path}.steps`, message: "only applies to runner scene" });
    if (s.runner !== "e2e") {
      for (const field of ["test", "target"]) if (s[field] !== undefined) errors.push({ path: `${path}.${field}`, message: "only applies to runner e2e" });
    }
    if (s.runner === "e2e") {
      for (const field of ["command", "file", "verify"]) if (s[field] !== undefined) errors.push({ path: `${path}.${field}`, message: field === "verify" ? "a test checks its own end state: use expect in it" : `runner e2e uses test, not ${field}` });
      const cwd = s.cwd ? at(s.cwd) : join(configDir, "e2e");
      if (!isDir(cwd)) errors.push({ path: `${path}.cwd`, message: `no e2e project at ${cwd}` });
      if (!s.test) errors.push({ path: `${path}.test`, message: "is required when runner is e2e" });
      else {
        const file = resolve(cwd, s.test);
        if (!inside(file, cwd)) errors.push({ path: `${path}.test`, message: "must be inside the e2e project" });
        else if (isDir(cwd) && !(existsSync(file) && statSync(file).isFile())) errors.push({ path: `${path}.test`, message: `not a test file: ${file}` });
        scenario.e2e = { cwd, test: relative(cwd, file), target: s.target ?? "ios", timeoutSeconds: s.timeoutSeconds ?? 300, env: checkEnv(s.env ?? {}, `${path}.env`, errors) };
      }
    } else if (s.runner === "command") {
      if (!s.command) errors.push({ path: `${path}.command`, message: "is required when runner is command" });
      else scenario.run = command(s, path);
      if (s.file) errors.push({ path: `${path}.file`, message: "only applies to runner import" });
    } else if (s.runner === "scene") {
      if (s.command) errors.push({ path: `${path}.command`, message: "runner scene uses steps, not command" });
      if (s.file) errors.push({ path: `${path}.file`, message: "only applies to runner import" });
      if (!s.steps) errors.push({ path: `${path}.steps`, message: "is required when runner is scene" });
      else {
        const cwd = s.cwd ? at(s.cwd) : root;
        if (!isDir(cwd)) errors.push({ path: `${path}.cwd`, message: `not a directory: ${cwd}` });
        scenario.scene = { steps: sceneSteps(s.steps as Raw[], `${path}.steps`, at, errors), cwd, timeoutSeconds: s.timeoutSeconds ?? 60, env: checkEnv(s.env ?? {}, `${path}.env`, errors) };
      }
    } else {
      if (!s.file) errors.push({ path: `${path}.file`, message: "is required when runner is import" });
      else {
        scenario.file = at(s.file);
        if (!/\.(mp4|mov)$/i.test(scenario.file)) errors.push({ path: `${path}.file`, message: "must be an .mp4 or .mov file" });
        else if (!existsSync(scenario.file)) errors.push({ path: `${path}.file`, message: `not found: ${scenario.file}` });
      }
      for (const field of ["command", "cwd", "env"]) {
        if (s[field] !== undefined) errors.push({ path: `${path}.${field}`, message: "only applies to runner command" });
      }
    }
    return scenario;
  });

  const rawMode = raw.demo.mode as Raw | undefined;
  const mode: DemoMode | undefined = rawMode
    ? { kind: rawMode.kind, ...(rawMode.build ? { build: command(rawMode.build, "$.demo.mode.build") } : {}), ...(rawMode.notes ? { notes: rawMode.notes } : {}) }
    : undefined;
  if (scenarios.length === 0) warnings.push({ path: "$.demo.scenarios", message: "none yet: choose a flow with flow-candidates.ts, or write one" });
  if (!mode) warnings.push({ path: "$.demo.mode", message: "not set: say how the app is made repeatable (demo-build, emulators or seed), or two takes may differ" });
  if (mode?.build && !appPath) errors.push({ path: "$.demo.mode.build", message: "set demo.ios.appPath to the .app the build writes, so capture can install it" });
  if (mode?.kind === "emulators" && !raw.demo.ready) warnings.push({ path: "$.demo.ready", message: "demo.mode is emulators: add a ready check that exits 0 when they are up" });

  const ready = optionalCommand(raw.demo.ready, "$.demo.ready");
  const setup = optionalCommand(raw.demo.setup, "$.demo.setup");
  const reset = optionalCommand(raw.demo.reset, "$.demo.reset");
  if (errors.length > 0) return { errors, warnings };

  const demo: AppConfig["demo"] = {
    ios: {
      bundleId: ios.bundleId,
      ...(ios.device ? { device: ios.device } : {}),
      ...(appPath ? { appPath } : {}),
      ...(ios.appearance ? { appearance: ios.appearance } : {}),
    },
    scenarios,
  };
  if (mode) demo.mode = mode;
  if (ready) demo.ready = ready;
  if (setup) demo.setup = setup;
  if (reset) demo.reset = reset;

  return {
    errors,
    warnings,
    config: {
      schemaVersion: 1,
      configPath,
      configDir,
      app: { name: raw.app.name, root, framework: raw.app.framework, ...(icon ? { icon } : {}) },
      product: { language: raw.product.language, productDoc, designDoc },
      demo,
      capture: { codec: raw.capture.codec, recorder: raw.capture.recorder, agentDevice: ownSession(raw.capture.agentDevice) },
    },
  };
}

/** Name of the agent-device session a capture opens when app.yaml does not give one. */
export const SESSION = "app-launch-{udid}";

/**
 * agent-device names a session after the folder it runs in, and a capture runs it from several:
 * without a name, a step would not find the app the capture opened.
 */
function ownSession(command: string[]): string[] {
  return command.some((p) => p === "--session" || p.startsWith("--session=")) ? [...command] : [...command, "--session", SESSION];
}

function refsIn(value: string): string[] {
  return [...value.matchAll(ENV_REF)].map((m) => m[1] ?? "");
}

/**
 * True when every secret part of a value comes from `${NAME}` references. The only literal
 * text allowed around them is a scheme word such as `Bearer`.
 */
function isReferenceOnly(value: string): boolean {
  const literal = value.replace(ENV_REF, "").trim();
  return refsIn(value).length > 0 && (literal === "" || /^[A-Za-z]+$/.test(literal));
}

function checkEnv(env: Record<string, string>, path: string, errors: Issue[]): Record<string, string> {
  for (const [key, value] of Object.entries(env)) {
    const refs = refsIn(value);
    if (isPaidProviderKey(key) || refs.some(isPaidProviderKey)) {
      errors.push({ path: `${path}.${key}`, message: "paid-provider keys are not allowed" });
    } else if (looksSecret(key) && !isReferenceOnly(value)) {
      errors.push({ path: `${path}.${key}`, message: "looks like a secret: take the value from ${NAME} and keep it out of the file" });
    }
  }
  return { ...env };
}

/**
 * Replaces `${NAME}` references (anywhere in a value) with values from `source`. Missing
 * references, and references to paid-provider keys, are returned so the caller can stop
 * before running anything.
 */
export function expandEnv(
  env: Record<string, string>,
  source: Record<string, string | undefined> = process.env,
): { env: Record<string, string>; missing: string[]; refused: string[] } {
  const out: Record<string, string> = {};
  const missing: string[] = [];
  const refused: string[] = [];
  for (const [key, value] of Object.entries(env)) {
    if (isPaidProviderKey(key)) {
      refused.push(key);
      continue;
    }
    let ok = true;
    const expanded = value.replace(ENV_REF, (_, name: string) => {
      if (isPaidProviderKey(name)) {
        refused.push(name);
        ok = false;
        return "";
      }
      const v = source[name];
      if (v === undefined) {
        missing.push(name);
        ok = false;
        return "";
      }
      return v;
    });
    if (ok) out[key] = expanded;
  }
  return { env: out, missing, refused };
}

/** A copy of an env map safe to print: `${NAME}` references stay, literal values are hidden. */
export function redactEnv(env: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(env).map(([k, v]) => [k, isReferenceOnly(v) ? v : "<redacted>"]));
}

/** Default location of app.yaml for an app root. */
export function configPathFor(appRoot: string): string {
  return join(appRoot, ".app-launch", "app.yaml");
}
