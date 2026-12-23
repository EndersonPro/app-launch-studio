#!/usr/bin/env bun
/**
 * film: 3D launch films with FFrames. Each film is a small Rust crate the art director writes
 * for one app, on top of assets/stage.
 *
 *   bun scripts/film.ts new <production-dir> <name> --scenario <id>...
 *   bun scripts/film.ts strip <film-dir> [range] [-n <cells>]
 *   bun scripts/film.ts frame <film-dir> <times>
 *   bun scripts/film.ts render <film-dir>
 *
 * `new` writes films/<name>/ in the production: Cargo.toml, a bare src/main.rs, media/ (each
 * scenario's recording) and takes/ (its moments). On a film that exists it only refreshes those
 * two (after a recapture); it never touches src/. `strip` and `frame` write stills to out/ for
 * review. `render` writes out/<name>.mp4 and out/<name>.png (contact sheet) and runs QA.
 *
 * A film is a draft: this script never records an approval. Exit 0 when it worked and QA
 * passed, 1 otherwise, 2 on bad arguments.
 */
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { loadConfig } from "./lib/config.ts";
import { FILM_NAME, filmCargo, frameTimes, packageName, parseRendered, type SourceStamp, takeFile, type TakeFile } from "./lib/film.ts";
import { finish } from "./lib/output.ts";
import { qa } from "./lib/qa.ts";
import { contactSheet } from "./lib/render.ts";
import { run } from "./lib/run.ts";
import { loadCaptures } from "./sample.ts";

const SKILL = resolve(import.meta.dir, "..");
const STAGE = join(SKILL, "assets", "stage");
/** Shared by every film: the engine compiles once (about 90 s), a film alone in seconds. */
const TARGET = join(homedir(), ".cache", "app-launch-studio", "film-target");

class UsageError extends Error {}

async function newFilm(productionDir: string, name: string, scenarios: string[]): Promise<unknown> {
  if (!FILM_NAME.test(name)) throw new UsageError(`"${name}" is not a film name: use lowercase words joined by hyphens`);
  if (scenarios.length === 0) throw new UsageError("name at least one --scenario");
  if (!existsSync(productionDir)) throw new UsageError(`no production at ${productionDir}`);
  const loaded = await loadConfig(resolve(productionDir, "..", "..", "app.yaml"));
  if (!loaded.config) return { ok: false, errors: loaded.errors };
  const dir = join(realpathSync(productionDir), "films", name);
  const media = join(dir, "media");
  // A film that exists refreshes every recording it uses, not only the ones named now.
  for (const id of takeIds(dir)) if (!scenarios.includes(id)) scenarios.push(id);
  const { captures, missing } = await loadCaptures(loaded.config, scenarios);
  if (missing.length > 0) return { ok: false, errors: [`no usable capture of: ${missing.join(", ")}. Record it with capture.ts`] };

  mkdirSync(join(dir, "src"), { recursive: true });
  mkdirSync(media, { recursive: true });
  for (const id of scenarios) {
    const capture = captures[id];
    if (!capture) continue;
    const probe = await run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "frame=pts_time", "-of", "csv=p=0", capture.file], { timeoutMs: 120_000 });
    if (probe.code !== 0) return { ok: false, errors: [`ffprobe could not read ${capture.file}`] };
    const take = takeFile(id, { width: capture.width, height: capture.height, marks: capture.marks ?? {}, taps: capture.taps ?? [], areas: capture.areas ?? {} }, frameTimes(probe.stdout), stamp(capture.file));
    await Bun.write(join(dir, "takes", `${id}.json`), `${JSON.stringify(take)}\n`);
    link(capture.file, join(media, take.file));
  }
  const main = join(dir, "src", "main.rs");
  const created = !existsSync(main) && !existsSync(join(dir, "Cargo.toml"));
  if (created) {
    const starter = await Bun.file(join(STAGE, "starter.rs")).text();
    await Bun.write(main, starter.replaceAll("SCENARIO_ID", scenarios[0] ?? ""));
    await Bun.write(join(dir, "Cargo.toml"), filmCargo(dir, STAGE));
    await Bun.write(join(dir, ".gitignore"), "out/\n");
  }
  return { ok: true, film: dir, created, scenarios, next: created ? `Write the direction in ${main}` : "media/ and takes/ refreshed; src/ untouched" };
}

function takeIds(dir: string): string[] {
  const takes = join(dir, "takes");
  return existsSync(takes) ? readdirSync(takes).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).sort() : [];
}

function stamp(file: string): SourceStamp {
  const s = statSync(file);
  return { size: s.size, mtimeMs: s.mtimeMs };
}

/** Takes whose recording changed or went away since `new`: their moments would land wrong. */
async function staleTakes(dir: string): Promise<string[]> {
  const stale: string[] = [];
  for (const id of takeIds(dir)) {
    const take = (await Bun.file(join(dir, "takes", `${id}.json`)).json()) as TakeFile;
    const video = join(dir, "media", take.file);
    const now = existsSync(video) ? stamp(video) : undefined;
    if (!now || now.size !== take.source?.size || now.mtimeMs !== take.source.mtimeMs) stale.push(id);
  }
  return stale;
}

/** Points `to` at the recording. Only ever replaces a link, never someone's file. */
function link(from: string, to: string): void {
  const existing = lstatSync(to, { throwIfNoEntry: false });
  if (existing && !existing.isSymbolicLink()) throw new Error(`${to} is a file, not a link to a recording: move it away first`);
  if (existing) rmSync(to);
  symlinkSync(from, to);
}

async function build(dir: string): Promise<{ binary: string } | { errors: string[] }> {
  if (!existsSync(join(dir, "Cargo.toml"))) throw new UsageError(`no film at ${dir}`);
  const cargo = join(dir, "Cargo.toml");
  const name = /^name = "([^"]+)"/m.exec(await Bun.file(cargo).text())?.[1];
  const expected = packageName(realpathSync(dir));
  // Copied or moved films keep their old name: see packageName.
  if (name !== expected) return { errors: [`this film was moved or copied: set name = "${expected}" in ${cargo}`] };
  const stale = await staleTakes(dir);
  if (stale.length > 0) return { errors: [`the recording changed since the film read it: ${stale.join(", ")}. Run film.ts new again on this film to refresh its moments`] };
  const built = await run(["cargo", "build", "--release", "--message-format", "short", "--manifest-path", join(dir, "Cargo.toml")], { env: { CARGO_TARGET_DIR: TARGET }, timeoutMs: 900_000 });
  if (built.error) return { errors: [`cargo did not start (${built.error}). Install Rust from https://rustup.rs`] };
  if (built.code !== 0) {
    const errors = built.stderr.split("\n").filter((l) => /\berror\b/.test(l));
    return { errors: errors.length > 0 ? errors.slice(0, 20) : [built.timedOut ? "the build took over 15 minutes" : built.stderr.slice(-1500)] };
  }
  return { binary: join(TARGET, "release", name) };
}

/** Runs the film's own command line; its stderr carries shader, decode and panic messages. */
async function film(dir: string, args: string[]): Promise<{ ok: true; output: string; binary: string } | { ok: false; errors: string[] }> {
  const built = await build(dir);
  if ("errors" in built) return { ok: false, errors: built.errors };
  mkdirSync(join(dir, "out"), { recursive: true });
  const r = await run([built.binary, ...args], { cwd: dir, timeoutMs: 1_800_000 });
  const output = `${r.stdout}\n${r.stderr}`;
  return r.code === 0 ? { ok: true, output, binary: built.binary } : { ok: false, errors: [r.error ?? output.trim().slice(-1500)] };
}

async function renderFilm(dir: string): Promise<{ ok: boolean }> {
  const name = basename(dir);
  const out = join(dir, "out", `${name}.mp4`);
  const started = Date.now();
  const r = await film(dir, ["render", "-o", out]);
  if (!r.ok) return r;
  const rendered = parseRendered(r.output);
  if (!rendered) return { ok: false, errors: ["FFrames did not say what it rendered", r.output.slice(-500)] } as { ok: boolean };
  const seconds = (Date.now() - started) / 1000;
  const sheet = join(dir, "out", `${name}.png`);
  const [report, loose] = await Promise.all([
    qa(out, { width: rendered.width, height: rendered.height, duration: rendered.seconds, fps: Math.round(rendered.frames / rendered.seconds), audio: "effects" }),
    run([r.binary, "inspect", "--every", "0.2s"], { cwd: dir, timeoutMs: 300_000 }),
    contactSheet(out, sheet, rendered.seconds, 12, 6, 320),
  ]);
  return { ok: report.passed, file: out, contactSheet: sheet, seconds: rendered.seconds, buildAndRenderSeconds: Math.round(seconds * 10) / 10, qa: report.checks, inspect: `${loose.stdout}${loose.stderr}`.trim().split("\n").slice(-6), program: r.binary, approval: null } as { ok: boolean };
}

async function main(argv: string[]): Promise<void> {
  const [command, ...rest] = argv;
  const positional: string[] = [];
  const scenarios: string[] = [];
  let cells = "18";
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i] ?? "";
    if (arg === "--scenario" || arg === "-n") {
      const value = rest[++i];
      if (!value || value.startsWith("-")) throw new UsageError(`${arg} needs a value`);
      if (arg === "-n") cells = value;
      else if (!scenarios.includes(value)) scenarios.push(value);
    } else if (arg.startsWith("-")) throw new UsageError(`unknown option ${arg}`);
    else positional.push(arg);
  }
  const need = (i: number, what: string): string => {
    const value = positional[i];
    if (!value) throw new UsageError(`${command} needs ${what}`);
    return value;
  };
  if (command === "new") {
    const result = (await newFilm(resolve(need(0, "a production folder")), need(1, "a film name"), scenarios)) as { ok: boolean };
    return finish(result, result.ok ? 0 : 1);
  }
  if (command === "render") {
    const result = await renderFilm(resolve(need(0, "a film folder")));
    return finish(result, result.ok ? 0 : 1);
  }
  if (command === "strip" || command === "frame") {
    const dir = resolve(need(0, "a film folder"));
    const out = command === "strip" ? join(dir, "out", "strip.png") : join(dir, "out", "frames");
    const when = command === "strip" ? (positional[1] ?? "all") : need(1, "times, such as 1.5s,Intro@end");
    const extra = command === "strip" ? ["-n", cells, "--columns", "6", "--width", "330"] : [];
    const r = await film(dir, [command, when, ...extra, "-o", out]);
    return finish(r.ok ? { ok: true, stills: out, output: r.output.trim().split("\n").slice(-8) } : r, r.ok ? 0 : 1);
  }
  throw new UsageError("use: new, strip, frame or render");
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    await finish({ ok: false, errors: [(error as Error).message] }, error instanceof UsageError ? 2 : 1);
  }
}
