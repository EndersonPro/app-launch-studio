#!/usr/bin/env bun
/**
 * film: 3D launch films with FFrames. Each film is a small Rust crate the art director writes
 * for one app, on top of assets/stage.
 *
 *   bun scripts/film.ts new <production-dir> <name> --for <destination> [--scenario <id>]... [--from <film-dir>]
 *   bun scripts/film.ts screen <film-dir> <scenario> <moment>
 *   bun scripts/film.ts strip <film-dir> [range] [-n <cells>]
 *   bun scripts/film.ts frame <film-dir> <times>
 *   bun scripts/film.ts check <film-dir>
 *   bun scripts/film.ts render <film-dir>
 *   bun scripts/film.ts approve <film-dir> --words "<what the owner said>"
 *   bun scripts/film.ts status <film-dir>
 *
 * `new` writes films/<name>/ in the production (.app-launch/productions/<id>, made if missing): Cargo.toml, a bare src/main.rs, media/ (each
 * scenario's recording, and the store icon as icon.png) and takes/ (its moments). On a film that
 * exists it only refreshes those two (after a recapture); it never touches src/. `screen` writes the
 * recording's own frame at a moment, at full size, to measure areas on. `strip` and `frame` write stills to out/ for
 * review. `check` finds missing fonts and pictures and reads the film's text without rendering: margins of
 * the destination, time to read, size, contrast, overlaps. `render` writes out/<name>.mp4, out/<name>.png (contact sheet) and, where the
 * platform covers part of the picture, out/<name>-covered.png, and runs QA and `check`.
 *
 * `--for` says where the film is published (lib/destinations.ts); it sets the size and what `check`
 * and `render` ask of it, and stays in film.json. `--from` starts from another film of this app:
 * its src/ and media/, at the new size, to reframe instead of directing again.
 *
 * A film is a draft until its owner approves it: `approve` writes their words and the video's
 * hash to approval.json, so a film rendered differently afterwards is a draft again. Exit 0 when it worked and QA
 * passed, 1 otherwise, 2 on bad arguments.
 */
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { loadConfig } from "./lib/config.ts";
import { FILM_NAME, filmCargo, frameTimes, momentOf, packageName, parseRendered, stageDependency, type SourceStamp, takeFile, type TakeFile } from "./lib/film.ts";
import { DESTINATIONS, type DestinationName, type Safe, deliveryProblems, filmSize, isDestination, lengthProblems, storeCues, parseDelivered, pictureProblems, sizeProblems, storeSourceProblems } from "./lib/destinations.ts";
import { fontFamilies } from "./lib/fonts.ts";
import { finish } from "./lib/output.ts";
import { extractFrame } from "./lib/media.ts";
import { loudnessOf, MAX_CLOSING_FREEZE_SECONDS, MAX_FREEZE_SECONDS, qa } from "./lib/qa.ts";
import { contactSheet } from "./lib/stills.ts";
import { run } from "./lib/run.ts";
import { contrastProblem, crossings, engineProblems, type Line, lines, looks, type Problem, seen, type Still, textProblems, type TextReport } from "./lib/texts.ts";
import { loadCaptures } from "./lib/captures.ts";

const SKILL = resolve(import.meta.dir, "..");
const STAGE = join(SKILL, "assets", "stage");
/** Shared by every film: the engine compiles once (about 90 s), a film alone in seconds. */
const TARGET = join(homedir(), ".cache", "app-launch-studio", "film-target");

class UsageError extends Error {}

async function newFilm(productionDir: string, name: string, scenarios: string[], destination: string, from: string): Promise<unknown> {
  if (!FILM_NAME.test(name)) throw new UsageError(`"${name}" is not a film name: use lowercase words joined by hyphens`);
  const appYaml = resolve(productionDir, "..", "..", "app.yaml");
  if (!existsSync(appYaml)) throw new UsageError(`no app.yaml at ${appYaml}: a production folder is .app-launch/productions/<id>`);
  const loaded = await loadConfig(appYaml);
  if (!loaded.config) return { ok: false, errors: loaded.errors };
  const declared = new Set(loaded.config.demo.scenarios.map((s) => s.id));
  const unknown = scenarios.filter((id) => !declared.has(id));
  if (unknown.length > 0) return { ok: false, errors: [`not a scenario of ${appYaml}: ${unknown.join(", ")}`] };
  const places = Object.entries(DESTINATIONS).map(([id, d]) => `${id} (${d.use})`).join("; ");
  if (destination && !isDestination(destination)) throw new UsageError(`"${destination}" is not a destination. Use one of: ${places}`);
  const exists = existsSync(join(resolve(productionDir), "films", name, "src", "main.rs"));
  if (exists && from) throw new UsageError(`the film ${name} exists: --from only starts a new one`);
  if (exists && destination && destination !== destinationOf(join(resolve(productionDir), "films", name))) {
    throw new UsageError(`the film ${name} is not for ${destination}. Make another: film.ts new <production-dir> ${name}-${destination} --for ${destination} --from <its folder>`);
  }
  if (!exists && !destination) throw new UsageError(`say where it is published with --for. ${places}`);
  if (from) {
    if (!existsSync(join(from, "src", "main.rs"))) throw new UsageError(`no film at ${from}`);
    if ((destination === "app-store") !== (destinationOf(from) === "app-store")) throw new UsageError("an App Store preview is the recording itself and the others are 3D: start each from its own starter, without --from");
    const text = sources(join(from, "src")).join("\n");
    if (!SIZE.WIDTH.test(text) || !SIZE.HEIGHT.test(text)) throw new UsageError(`${from}/src does not set WIDTH and HEIGHT to numbers: --from cannot change its size`);
    // Its main.rs loads them, whatever else is named.
    scenarios = [...new Set([...takeIds(from), ...scenarios])];
  }
  mkdirSync(productionDir, { recursive: true });
  const dir = join(realpathSync(productionDir), "films", name);
  const media = join(dir, "media");
  // A film that exists refreshes every recording it uses, not only the ones named now. One whose
  // scenario is gone from app.yaml keeps what it has.
  for (const id of takeIds(dir)) if (!scenarios.includes(id) && declared.has(id)) scenarios.push(id);
  if (scenarios.length === 0) throw new UsageError("name at least one --scenario");
  const { captures, missing } = await loadCaptures(loaded.config, scenarios);
  if (missing.length > 0) return { ok: false, errors: [`no usable capture of: ${missing.join(", ")}. Record it with capture.ts`] };

  mkdirSync(join(dir, "src"), { recursive: true });
  mkdirSync(media, { recursive: true });
  if (from) {
    // Its own fonts, pictures and icon first; the recordings are links and are made below.
    for (const f of readdirSync(join(from, "media"))) {
      const file = join(from, "media", f);
      if (lstatSync(file).isFile() && !lstatSync(join(media, f), { throwIfNoEntry: false })) copyFileSync(file, join(media, f));
    }
  }
  for (const id of scenarios) {
    const capture = captures[id];
    if (!capture) continue;
    const probe = await run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "frame=pts_time", "-of", "csv=p=0", capture.file], { timeoutMs: 120_000 });
    if (probe.code !== 0) return { ok: false, errors: [`ffprobe could not read ${capture.file}`] };
    const take = takeFile(id, { width: capture.width, height: capture.height, marks: capture.marks, taps: capture.taps, areas: capture.areas }, frameTimes(probe.stdout), stamp(capture.file));
    await Bun.write(join(dir, "takes", `${id}.json`), `${JSON.stringify(take)}\n`);
    link(capture.file, join(media, take.file));
  }
  const icon = join(media, "icon.png");
  if (loaded.config.app.icon && !lstatSync(icon, { throwIfNoEntry: false })?.isFile()) link(loaded.config.app.icon, icon);
  const main = join(dir, "src", "main.rs");
  const cargo = join(dir, "Cargo.toml");
  const created = !existsSync(main);
  const first = captures[scenarios[0] ?? ""];
  const notes: string[] = [];
  if (!existsSync(cargo)) await Bun.write(cargo, filmCargo(dir, STAGE));
  if (created && isDestination(destination) && first) {
    const size = filmSize(destination, first);
    if (from) {
      cpSync(join(from, "src"), join(dir, "src"), { recursive: true });
      for (const file of (readdirSync(join(dir, "src"), { recursive: true }) as string[]).filter((f) => f.endsWith(".rs"))) {
        const path = join(dir, "src", file);
        const text = readFileSync(path, "utf8");
        const sized = text.replace(SIZE.WIDTH, `$1${size.width}`).replace(SIZE.HEIGHT, `$1${size.height}`);
        if (sized !== text) await Bun.write(path, sized);
      }
    } else {
      const starter = await Bun.file(join(STAGE, destination === "app-store" ? "starter-store.rs" : "starter.rs")).text();
      // Filling the frame trims a hair of an iPhone's recording, and too much of some iPads'.
      const tall = (n: { width: number; height: number }) => n.height / n.width;
      const fills = Math.abs(tall(first) / tall(size) - 1) < 0.02;
      const fit = fills ? "The recording is a few pixels taller than Apple's frame: it fills it, centred." : "This recording is not the shape of Apple's frame: it shows whole, over BACKGROUND_COLOR. Use the app's own colour.";
      const paced = destination === "app-store" ? storeCues(JSON.parse(readFileSync(join(dir, "takes", `${scenarios[0]}.json`), "utf8")) as TakeFile) : null;
      if (paced?.note) notes.push(paced.note);
      await Bun.write(main, starter.replace("FILM_CUES", paced?.cues.map(([at, moment]) => `(${at.toFixed(1)}, "${moment}")`).join(", ") ?? "").replace("FILM_SECONDS", (paced?.seconds ?? 0).toFixed(1)).replace("FILM_FIT", fit).replace("FILM_SLICE", fills ? "xMidYMid slice" : "xMidYMid meet").replaceAll("SCENARIO_ID", scenarios[0] ?? "").replaceAll("FILM_WIDTH", String(size.width)).replaceAll("FILM_HEIGHT", String(size.height)));
    }
    await Bun.write(join(dir, "film.json"), `${JSON.stringify({ for: destination })}\n`);
    // The versions this skill was checked with, not whatever is newest today.
    copyFileSync(join(STAGE, "Cargo.lock"), join(dir, "Cargo.lock"));
    await Bun.write(join(dir, ".gitignore"), "out/\nmedia/*.mp4\nmedia/*.mov\n");
  }
  const where = destinationOf(dir);
  const next = !created ? "media/ and takes/ refreshed; src/ untouched" : from ? `Reframe ${main}: it still has the camera, text and pixel positions of ${from}${/stage::run\(/.test(sources(join(dir, "src")).join("\n")) ? "" : ". It was made before stage::run: change its ending first (workflows/film.md, An older film)"}` : `Write the direction in ${main}`;
  return { ok: true, film: dir, created, for: where, ...(where ? { covered: DESTINATIONS[where].safe, seconds: DESTINATIONS[where].seconds } : {}), scenarios, ...(notes.length > 0 ? { notes } : {}), next };
}

/** The two lines of a film that set its size. */
const SIZE = { WIDTH: /(const WIDTH: usize = )\d+/, HEIGHT: /(const HEIGHT: usize = )\d+/ };

/** Where a film is published; null for one made before films had a destination. */
function destinationOf(dir: string): DestinationName | null {
  const path = join(dir, "film.json");
  if (!existsSync(path)) return null;
  const name = (JSON.parse(readFileSync(path, "utf8")) as { for?: unknown }).for;
  if (!isDestination(name)) throw new UsageError(`${path}: "${String(name)}" is not a destination (${Object.keys(DESTINATIONS).join(", ")})`);
  return name;
}

/** What a render would get wrong: missing pictures and fonts, and the text against its destination. */
async function checkText(dir: string, binary: string): Promise<{ texts: unknown[]; problems: Problem[] }> {
  const where = destinationOf(dir);
  const rust = sources(join(dir, "src"));
  const [r, inspected] = await Promise.all([
    run([binary, "texts"], { cwd: dir, timeoutMs: 600_000 }),
    run([binary, "inspect", "--every", "0.2s", "--json"], { cwd: dir, timeoutMs: 600_000 }),
  ]);
  const problems: Problem[] = [...(where === "app-store" ? storeSourceProblems(rust) : []), ...pictureProblems(rust, readdirSync(join(dir, "media"))), ...engineProblems(inspected.stdout, fontFamilies(join(dir, "media")))];
  if (r.code !== 0) {
    // A film with its own main() has no `texts`; one that has it says what went wrong.
    if (!/unrecognized subcommand/.test(r.stderr)) throw new Error(`could not read the film's text: ${r.stderr.trim().slice(-600)}`);
    return { texts: [], problems: [...problems, { level: "warning", what: "the text was not checked: this film does not start with stage::run (see assets/stage/starter.rs)" }] };
  }
  const report = JSON.parse(r.stdout) as TextReport;
  const place = DESTINATIONS[where ?? "social"];
  const recording = takeIds(dir)[0];
  if (where && recording) problems.push(...sizeProblems(filmSize(where, JSON.parse(readFileSync(join(dir, "takes", `${recording}.json`), "utf8")) as TakeFile), report, rust));
  const { hidden, problems: looked } = await lookAtText(dir, binary, report);
  const all = lines(report).filter((l) => !hidden.has(`${l.from}|${l.text}`));
  problems.push(...textProblems(report, all, place.safe, where ? place.safeLevel : "warning"), ...looked);
  if (where) problems.push(...lengthProblems(where, report.seconds));
  return { texts: all, problems };
}

/** The text on stills of the film: against what is behind it, over other text, or under a later drawing. */
async function lookAtText(dir: string, binary: string, report: TextReport): Promise<{ hidden: Set<string>; problems: Problem[] }> {
  const [each, pairs] = [looks(report, lines(report)), crossings(report)];
  const hidden = new Set<string>();
  const shown = new Set<string>();
  const worst = new Map<string, Problem>();
  const problems: Problem[] = [];
  const times = [...new Set([...each, ...pairs].map((l) => `${l.t}s`))];
  if (times.length === 0) return { hidden, problems };
  const work = mkdtempSync(join(tmpdir(), "als-look-"));
  try {
    const drawn = await run([binary, "frame", times.join(","), "-o", work], { cwd: dir, timeoutMs: 600_000 });
    if (drawn.code !== 0) throw new Error(`could not draw stills to check the text: ${drawn.stderr.trim().slice(-600)}`);
    const names = readdirSync(work).filter((f) => f.endsWith(".png"));
    // One at a time: a frame is several megabytes.
    for (const time of times) {
      const raw = join(work, "still.rgb");
      const png = join(work, names.length === 1 ? names[0]! : `${time}.png`);
      const cut = await run(["ffmpeg", "-v", "error", "-y", "-i", png, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", raw], { timeoutMs: 60_000 });
      if (cut.code !== 0) throw new Error(`could not read the still at ${time}: ${cut.stderr.trim()}`);
      const still: Still = { width: report.width, height: report.height, data: new Uint8Array(await Bun.file(raw).arrayBuffer()) };
      for (const { line, text } of each.filter((l) => `${l.t}s` === time)) {
        const look = seen(text, still);
        const key = `${line.from}|${line.text}`;
        // Hidden only if it is so every time it is looked at. One problem for each line: the worst.
        if (look && !look.hidden) shown.add(key);
        if (look?.hidden) hidden.add(key);
        const problem = look && !look.hidden ? contrastProblem(line as Line, look) : null;
        if (problem && worst.get(key)?.level !== "error") worst.set(key, problem);
      }
      for (const { a, b, t } of pairs.filter((p) => `${p.t}s` === time)) {
        // Under a card drawn later, or by then of the colour of its ground: only one of them is seen.
        const gone = (text: typeof a, other: typeof a) => {
          const look = seen(text, still, other.box);
          return look !== null && (look.hidden || look.contrast < 1.5);
        };
        if (gone(a, b) || gone(b, a)) continue;
        problems.push({ level: "error", what: `"${a.text}" and "${b.text}" overlap at ${Math.round(t * 10) / 10} s` });
      }
    }
    for (const key of shown) hidden.delete(key);
    return { hidden, problems: [...worst.values(), ...problems] };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function sources(dir: string): string[] {
  return (readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith(".rs")).map((f) => readFileSync(join(dir, f), "utf8"));
}

async function checkFilm(dir: string): Promise<{ ok: boolean }> {
  const built = await build(dir);
  if ("errors" in built) return { ok: false, errors: built.errors } as { ok: boolean };
  const { texts, problems } = await checkText(dir, built.binary);
  return { ok: !problems.some((p) => p.level === "error"), for: destinationOf(dir), problems, texts } as { ok: boolean };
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
  // A film that was moved or copied, or a skill installed somewhere else: point it here again.
  const name = packageName(realpathSync(dir));
  const written = await Bun.file(cargo).text();
  const text = written.replace(/^name = .*$/m, `name = "${name}"`).replace(/^stage = .*$/m, stageDependency(realpathSync(dir), STAGE));
  if (!text.includes(`name = "${name}"`) || !text.includes(stageDependency(realpathSync(dir), STAGE))) return { errors: [`${cargo} has no name or no stage dependency: delete it and run film.ts new again`] };
  if (text !== written) await Bun.write(cargo, text);
  const stale = await staleTakes(dir);
  if (stale.length > 0) return { errors: [`the recording changed since the film read it: ${stale.join(", ")}. Run film.ts new again on this film to refresh its moments`] };
  const built = await run(["cargo", "build", "--release", "--message-format", "short", "--manifest-path", join(dir, "Cargo.toml")], { env: { CARGO_TARGET_DIR: TARGET }, timeoutMs: 900_000 });
  if (built.error) return { errors: [`cargo did not start (${built.error}). Run doctor.ts: it says how to install Rust`] };
  if (built.code !== 0) {
    const errors = built.stderr.split("\n").filter((l) => /\berror\b/.test(l));
    return { errors: errors.length > 0 ? errors.slice(0, 20) : [built.timedOut ? "the build took over 15 minutes" : built.stderr.slice(-1500)] };
  }
  return { binary: join(TARGET, "release", name) };
}

/** The end of what the engine said, without its notes on the fonts' licences. */
function said(output: string): string[] {
  return output.trim().split("\n").filter((l) => !/skipped media file .*\.(txt|md)\b/i.test(l)).slice(-8);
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
  const covered = join(dir, "out", `${name}-covered.png`);
  const where = destinationOf(dir);
  const safe = where === "ad" || where === "social" ? DESTINATIONS[where].safe : null;
  const [report, loudness, text, delivered] = await Promise.all([
    qa(out, { width: rendered.width, height: rendered.height, duration: rendered.seconds, fps: Math.round(rendered.frames / rendered.seconds), audio: true }),
    loudnessOf(out),
    checkText(dir, r.binary),
    run(["ffprobe", "-v", "error", "-show_streams", "-show_entries", "format=duration,size", "-of", "json", out], { timeoutMs: 60_000 }),
    contactSheet(out, sheet, rendered.seconds, 12, 6, 320),
    ...(safe ? [contactSheet(out, covered, rendered.seconds, 12, 6, 320, shade(rendered, safe))] : []),
  ]);
  if (delivered.code !== 0) throw new Error(`ffprobe failed on ${out}: ${delivered.stderr.trim()}`);
  // Music is mixed near -14; a film of taps alone is quieter, and only a person can tell which it is.
  const quiet: Problem[] = where !== "app-store" && loudness && loudness.lufs < -16 && loudness.lufs > -24 ? [{ level: "warning", what: `the sound is at ${loudness.lufs} LUFS: with music, raise it to about -14` }] : [];
  const problems = [...text.problems, ...quiet, ...(where ? deliveryProblems(where, parseDelivered(delivered.stdout)) : []), ...report.checks.filter((c) => !c.passed).map((c): Problem => ({ level: "error", what: `${c.name}: ${c.detail}${c.name === "frozen" ? `. The picture may stand still ${MAX_FREEZE_SECONDS} s, and the closing ${MAX_CLOSING_FREEZE_SECONDS}` : ""}` }))];
  return { ok: report.passed && !problems.some((p) => p.level === "error"), for: where, file: out, contactSheet: sheet, ...(safe ? { covered } : {}), problems, seconds: rendered.seconds, buildAndRenderSeconds: Math.round(seconds * 10) / 10, qa: report.checks, loudness, texts: text.texts, program: r.binary, approval: (await filmStatus(dir)).approval } as { ok: boolean };
}

/** Darkens what the platform draws over, to see what of the picture is lost. */
function shade({ width: w, height: h }: { width: number; height: number }, safe: Safe): string {
  const boxes = [[0, 0, w, safe.top], [0, h - safe.bottom, w, safe.bottom], ...(safe.rail ? [[w - safe.rail.right, safe.rail.y, safe.rail.right, h - safe.bottom - safe.rail.y]] : [])];
  return boxes.map((b) => `drawbox=${b.join(":")}:0x808080@0.7:fill`).join(",");
}

/** The recording's frame at a moment, to measure areas on. */
async function screen(dir: string, id: string, moment: string): Promise<{ ok: boolean }> {
  const path = join(dir, "takes", `${id}.json`);
  if (!existsSync(path)) return { ok: false, errors: [`this film has no recording "${id}" (it has: ${takeIds(dir).join(", ") || "none"})`] } as { ok: boolean };
  const take = (await Bun.file(path).json()) as TakeFile;
  const seconds = momentOf(take, moment);
  if (seconds === null) return { ok: false, errors: [`no moment "${moment}" (marks: ${Object.keys(take.marks).join(", ") || "none"}; taps: ${take.taps.length}; or seconds)`] } as { ok: boolean };
  const out = join(dir, "out", "frames", `${id}-${moment}.png`);
  mkdirSync(join(dir, "out", "frames"), { recursive: true });
  await extractFrame(join(dir, "media", take.file), seconds, out);
  return { ok: true, screen: out, seconds, width: take.width, height: take.height } as { ok: boolean };
}

interface Approval {
  file: string;
  sha256: string;
  words: string;
  approvedAt: string;
}

async function sha256(file: string): Promise<string> {
  const h = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(file).stream()) h.update(chunk);
  return h.digest("hex");
}

/** Where a film stands: rendered or not, and whether the owner approved this very video. */
async function filmStatus(dir: string): Promise<{ ok: true; for: DestinationName | null; file: string | null; approval: "none" | "current" | "outdated"; words?: string; approvedAt?: string }> {
  if (!existsSync(join(dir, "Cargo.toml"))) throw new UsageError(`no film at ${dir}`);
  const video = join(dir, "out", `${basename(dir)}.mp4`);
  const file = existsSync(video) ? video : null;
  const path = join(dir, "approval.json");
  if (!existsSync(path)) return { ok: true, for: destinationOf(dir), file, approval: "none" };
  const given = (await Bun.file(path).json()) as Approval;
  return { ok: true, for: destinationOf(dir), file, approval: file && (await sha256(file)) === given.sha256 ? "current" : "outdated", words: given.words, approvedAt: given.approvedAt };
}

async function approve(dir: string, words: string): Promise<{ ok: boolean }> {
  if (!words.trim()) throw new UsageError('approve needs --words "<what the owner said>"');
  const { file } = await filmStatus(dir);
  if (!file) return { ok: false, errors: ["nothing to approve: render the film first"] } as { ok: boolean };
  const approval: Approval = { file: `out/${basename(file)}`, sha256: await sha256(file), words: words.trim(), approvedAt: new Date().toISOString() };
  await Bun.write(join(dir, "approval.json"), `${JSON.stringify(approval, null, 2)}\n`);
  return filmStatus(dir);
}

async function main(argv: string[]): Promise<void> {
  const [command, ...rest] = argv;
  const positional: string[] = [];
  const scenarios: string[] = [];
  let cells = "18";
  let words = "";
  let destination = "";
  let from = "";
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i] ?? "";
    if (arg === "--scenario" || arg === "-n" || arg === "--words" || arg === "--for" || arg === "--from") {
      const value = rest[++i];
      if (!value || value.startsWith("-")) throw new UsageError(`${arg} needs a value`);
      if (arg === "-n") cells = value;
      else if (arg === "--words") words = value;
      else if (arg === "--for") destination = value;
      else if (arg === "--from") from = resolve(value);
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
    const result = (await newFilm(resolve(need(0, "a production folder")), need(1, "a film name"), scenarios, destination, from)) as { ok: boolean };
    return finish(result, result.ok ? 0 : 1);
  }
  if (command === "render") {
    const result = await renderFilm(resolve(need(0, "a film folder")));
    return finish(result, result.ok ? 0 : 1);
  }
  if (command === "check") {
    const result = await checkFilm(resolve(need(0, "a film folder")));
    return finish(result, result.ok ? 0 : 1);
  }
  if (command === "screen") {
    const result = await screen(resolve(need(0, "a film folder")), need(1, "a scenario"), need(2, "a moment, such as send, tap2+0.5 or 4.2"));
    return finish(result, result.ok ? 0 : 1);
  }
  if (command === "status") return finish(await filmStatus(resolve(need(0, "a film folder"))), 0);
  if (command === "approve") {
    const result = await approve(resolve(need(0, "a film folder")), words);
    return finish(result, result.ok ? 0 : 1);
  }
  if (command === "strip" || command === "frame") {
    const dir = resolve(need(0, "a film folder"));
    const out = command === "strip" ? join(dir, "out", "strip.png") : join(dir, "out", "frames");
    const when = command === "strip" ? (positional[1] ?? "all") : need(1, "times, such as 1.5s,Intro@end");
    const extra = command === "strip" ? ["-n", cells, "--columns", "6", "--width", "330"] : [];
    const r = await film(dir, [command, when, ...extra, "-o", out]);
    // What the platform covers, on the full-size stills: taps, buttons and faces are not text.
    const where = destinationOf(dir);
    if (r.ok && command === "frame" && (where === "ad" || where === "social")) {
      const grey = join(dir, "out", "covered");
      rmSync(grey, { recursive: true, force: true });
      mkdirSync(grey, { recursive: true });
      const drawn = [...r.output.matchAll(/-> (.+\.png)$/gm)].map((m) => m[1]!);
      await Promise.all(drawn.map((png) => run(["ffmpeg", "-v", "error", "-y", "-i", png, "-vf", shade(DESTINATIONS[where], DESTINATIONS[where].safe), join(grey, basename(png))], { timeoutMs: 60_000 })));
      return finish({ ok: true, stills: out, covered: grey, output: said(r.output) }, 0);
    }
    return finish(r.ok ? { ok: true, stills: out, output: said(r.output) } : r, r.ok ? 0 : 1);
  }
  throw new UsageError("use: new, screen, strip, frame, check, render, approve or status");
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    await finish({ ok: false, errors: [(error as Error).message] }, error instanceof UsageError ? 2 : 1);
  }
}
