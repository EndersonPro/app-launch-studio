#!/usr/bin/env bun
/**
 * init: writes the first `.app-launch/app.yaml` from what the repo says.
 *
 *   bun scripts/init.ts <app-root> [--dir <folder>] [--bundle-id <id>]
 *
 * It writes two files, app.yaml and .gitignore, into `<app-root>/.app-launch` (or `--dir`, for a
 * folder outside the app), and never overwrites one. `confirm` lists what it guessed, for the
 * owner to check. Scenarios start empty: flow-candidates.ts adds them. Exit 0 when written, 1
 * otherwise, 2 on bad arguments.
 */
import { existsSync, mkdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { discover, type Discovery } from "./discover.ts";
import { findSimulatorApps } from "./doctor.ts";
import { parseConfig } from "./lib/config.ts";
import { finish } from "./lib/output.ts";
import { run } from "./lib/run.ts";

const GITIGNORE = `# Recordings, renders and installed packages: made again from the rest.
captures/
productions/*/films/*/media/
productions/*/films/*/out/
e2e/node_modules/
e2e/.e2e/
`;

/** app.yaml for a discovered app, and what in it is a guess. */
export function firstConfig(d: Discovery, dir: string, appPath: string | undefined, bundleId?: string): { text: string; confirm: string[] } {
  const confirm: string[] = [];
  const from = (path: string) => relative(dir, join(d.root, path)) || ".";
  const name = d.facts.displayName ?? d.facts.name;
  if (!name) confirm.push("app.name: not found in the repo");
  else confirm.push(`app.name: "${name.value}" (${name.source}); use the full name the store shows`);
  // Extensions and widgets add a suffix to the app's own id.
  const ids = d.facts.iosBundleIds.map((f) => f.value).sort((a, b) => a.length - b.length);
  const id = bundleId ?? ids[0];
  if (!id) throw new Error("no iOS bundle id in the repo: pass --bundle-id <id>");
  const source = d.facts.iosBundleIds.find((f) => f.value === id)?.source ?? "";
  if (!bundleId && /^readme/i.test(source)) confirm.push(`demo.ios.bundleId: ${id}, which only ${source} says`);
  if (!bundleId && ids.length > 1) confirm.push(`demo.ios.bundleId: ${id}, out of ${ids.join(", ")}`);
  const languages = d.facts.languages.map((l) => l.value);
  const language = languages.length === 1 ? (languages[0] as string) : "en";
  confirm.push(`product.language: ${language}${languages.length > 1 ? `, and the app has ${languages.join(", ")}` : ""}; the language of the film's text`);
  if (!d.facts.icon) confirm.push("app.icon: no PNG found; the closing card needs the store icon");
  confirm.push("demo.mode: how the developer runs the app for demos");
  const text = `# App Launch Studio. Paths are relative to this folder. Format: assets/schemas/app.schema.json
schemaVersion: 1
app:
  name: ${JSON.stringify(name?.value ?? "My App")}
  root: ${JSON.stringify(from("."))}
  framework: ${d.framework}
${d.facts.icon ? `  icon: ${JSON.stringify(from(d.facts.icon.value))}\n` : ""}product:
  language: ${language}
demo:
  ios:
    bundleId: ${id}
${appPath ? `    appPath: ${JSON.stringify(relative(dir, appPath))}\n` : "    # appPath: ../path/to/Simulator.app   # lets capture install it and notice new builds\n"}  # mode: { kind: demo-build }            # or emulators, seed: how two takes come out the same
  scenarios: []
`;
  return { text, confirm };
}

export async function init(root: string, options: { dir?: string; bundleId?: string } = {}): Promise<{ ok: boolean; error?: string; config?: string; confirm?: string[]; next?: string }> {
  const dir = resolve(options.dir ?? join(root, ".app-launch"));
  const config = join(dir, "app.yaml");
  if (existsSync(config)) return { ok: false, error: `${config} exists already; it was not touched` };
  const d = await discover(root);
  const id = async (app: string) => (await run(["plutil", "-extract", "CFBundleIdentifier", "raw", join(app, "Info.plist")], { timeoutMs: 5000 })).stdout.trim();
  const apps = await Promise.all(findSimulatorApps(d.root, d.framework).map(async (path) => ({ path, id: await id(path) })));
  const wanted = options.bundleId ? [options.bundleId] : d.facts.iosBundleIds.map((f) => f.value);
  const built = (apps.find((a) => wanted.includes(a.id)) ?? apps[0])?.path ?? (d.framework === "flutter" ? join(d.root, "build", "ios", "iphonesimulator", "Runner.app") : undefined);
  let first: ReturnType<typeof firstConfig>;
  try {
    first = firstConfig(d, dir, built, options.bundleId);
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  const { errors } = parseConfig(first.text, config);
  if (errors.length > 0) return { ok: false, error: errors.map((e) => `${e.path} ${e.message}`).join("; ") };
  mkdirSync(dir, { recursive: true });
  await Bun.write(config, first.text);
  if (!existsSync(join(dir, ".gitignore"))) await Bun.write(join(dir, ".gitignore"), GITIGNORE);
  return { ok: true, config, confirm: first.confirm, next: `bun scripts/flow-candidates.ts list ${JSON.stringify(options.dir ? config : d.root)}` };
}

if (import.meta.main) {
  const usage = "usage: init.ts <app-root> [--dir <folder>] [--bundle-id <id>]";
  const args = process.argv.slice(2);
  const options: { dir?: string; bundleId?: string } = {};
  let root: string | undefined;
  let bad = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--dir" || a === "--bundle-id") {
      const v = args[++i];
      if (!v) bad = true;
      else if (a === "--dir") options.dir = v;
      else options.bundleId = v;
    } else if (a.startsWith("-") || root) bad = true;
    else root = a;
  }
  if (bad || !root || !existsSync(root) || !statSync(root).isDirectory()) await finish({ ok: false, error: usage }, 2);
  const result = await init(root as string, options);
  await finish(result, result.ok ? 0 : 1);
}
