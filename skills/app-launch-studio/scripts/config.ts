#!/usr/bin/env bun
/**
 * config: validates an app.yaml, or prints the published JSON Schema.
 *
 *   bun scripts/config.ts validate [<app-root> | <path/to/app.yaml>]
 *   bun scripts/config.ts schema           # the content of assets/schemas/app.schema.json
 *
 * validate prints JSON { ok, configPath, errors, warnings, config } and exits 0 when the
 * config is usable, 1 when it is not, 2 on bad arguments. Literal env values are redacted in
 * the output; `${NAME}` references are shown as written.
 */
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { type AppConfig, type CommandSpec, appConfigJsonSchema, configPathFor, loadConfig, redactEnv } from "./lib/config.ts";
import { finish } from "./lib/output.ts";

export function targetPath(arg: string | undefined): string {
  const p = resolve(arg ?? ".");
  return existsSync(p) && statSync(p).isDirectory() ? configPathFor(p) : p;
}

/** The config with every env map redacted, for printing. */
export function redactConfig(config: AppConfig): AppConfig {
  const cmd = (c: CommandSpec | undefined) => (c ? { ...c, env: redactEnv(c.env) } : undefined);
  const demo: AppConfig["demo"] = {
    ...config.demo,
    scenarios: config.demo.scenarios.map((s) =>
      s.run ? { ...s, run: { ...s.run, env: redactEnv(s.run.env) } } : s.scene ? { ...s, scene: { ...s.scene, env: redactEnv(s.scene.env) } } : s.e2e ? { ...s, e2e: { ...s.e2e, env: redactEnv(s.e2e.env) } } : s,
    ),
  };
  for (const key of ["ready", "setup", "reset"] as const) {
    const c = cmd(config.demo[key]);
    if (c) demo[key] = c;
  }
  return { ...config, demo };
}

if (import.meta.main) {
  const [cmd, arg, extra] = process.argv.slice(2);
  if (cmd === "schema" && !arg) {
    await finish(appConfigJsonSchema(), 0);
  } else if (cmd === "validate" && !extra) {
    const configPath = targetPath(arg);
    const result = await loadConfig(configPath);
    const ok = result.errors.length === 0 && result.config !== undefined;
    await finish({ ok, configPath, errors: result.errors, warnings: result.warnings, config: result.config ? redactConfig(result.config) : null }, ok ? 0 : 1);
  } else {
    console.error(JSON.stringify({ error: "usage: config.ts validate [<app-root>|<app.yaml>] | config.ts schema" }));
    process.exit(2);
  }
}
