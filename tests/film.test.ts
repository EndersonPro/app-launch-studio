import { describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FILM_NAME, filmCargo, frameTimes, momentOf, packageName, parseRendered, takeFile } from "../skills/app-launch-studio/scripts/lib/film.ts";
import { VERSIONS } from "../skills/app-launch-studio/scripts/lib/versions.ts";

const SKILL = join(import.meta.dir, "..", "skills", "app-launch-studio");
const FILM = join(SKILL, "scripts", "film.ts");

describe("film helpers", () => {
  test("frame times come out increasing and unique, without empty lines or side data", () => {
    expect(frameTimes("0.000000,\n1.601667\n\n1.625000\n1.610000\n1.610000,side\nN/A\n")).toEqual([0, 1.601667, 1.61, 1.625]);
  });

  test("a take keeps the marks' times and the taps", () => {
    const take = takeFile("pay", { width: 1206, height: 2622, marks: { send: { t: 3.2, how: "matched", step: 1 } }, taps: [{ t: 3.2, x: 0.5, y: 0.9 }, { t: 4 }] }, [0, 3.2], { size: 9, mtimeMs: 1 });
    expect(take).toEqual({ file: "pay.mp4", width: 1206, height: 2622, frames: [0, 3.2], marks: { send: 3.2 }, taps: [{ t: 3.2, x: 0.5, y: 0.9 }, { t: 4 }], areas: {}, source: { size: 9, mtimeMs: 1 } });
    expect(() => takeFile("pay", { width: 1, height: 1, marks: {}, taps: [] }, [], { size: 0, mtimeMs: 0 })).toThrow("pay");
  });

  test("the film, the stage and versions.ts pin the same engine with the same features", () => {
    const line = (text: string) => /^fframes = .*$/m.exec(text)?.[0];
    const stage = line(readFileSync(join(SKILL, "assets", "stage", "Cargo.toml"), "utf8"));
    expect(stage).toContain(`"=${VERSIONS.fframes}"`);
    expect(line(filmCargo("/p/films/a", "/s/stage"))).toBe(stage);
    expect(readFileSync(join(SKILL, "assets", "stage", "Cargo.lock"), "utf8")).toContain(`name = "fframes"\nversion = "${VERSIONS.fframes}"`);
    expect(filmCargo("/p/films/a", "/s/stage")).toContain('stage = { path = "../../../s/stage" }');
  });

  test("films of the same name in different productions are different packages", () => {
    expect(packageName("/p/one/films/demo")).toMatch(/^demo-[0-9a-f]{8}$/);
    expect(packageName("/p/one/films/demo")).not.toBe(packageName("/p/two/films/demo"));
  });

  test("a moment is a mark, a tap or seconds, with an offset", () => {
    const take = { marks: { "row-ana": 3 }, taps: [{ t: 1 }, { t: 5 }] };
    expect(["4.2", "row-ana", "row-ana-0.5", "tap2+1", "tap1-9", "tap3", "row"].map((m) => momentOf(take, m))).toEqual([4.2, 3, 2.5, 6, 0, null, null]);
  });

  test("reads what FFrames rendered", () => {
    expect(parseRendered("wrote x.mp4\nx.mp4 frames 0..540 (0.00s..18.00s) 1080x1920 in 13.0s\n")).toEqual({ frames: 540, seconds: 18, width: 1080, height: 1920 });
    expect(parseRendered("nothing")).toBeNull();
  });

  test("film names are safe crate and folder names", () => {
    for (const ok of ["ecualizador", "a-tu-color", "v2"]) expect(FILM_NAME.test(ok)).toBe(true);
    for (const bad of ["", "../x", "A", "a_b", "a--b", "2x", "-a"]) expect(FILM_NAME.test(bad)).toBe(false);
  });
});

describe("film.ts", () => {
  const cli = (...args: string[]) => {
    const r = Bun.spawnSync(["bun", FILM, ...args]);
    return { code: r.exitCode, out: JSON.parse(r.stdout.toString()) as { ok: boolean; errors?: string[]; created?: boolean; film: string; for?: string } };
  };

  test("bad arguments exit 2 and say why", () => {
    for (const args of [[], ["new"], ["new", "/nope", "Bad Name", "--scenario", "a"], ["new", tmpdir(), "a"], ["render", "/nope"], ["strip", "/nope", "--what"], ["new", tmpdir(), "a", "--scenario"], ["new", tmpdir(), "a", "--scenario", "x"]]) {
      const r = cli(...args);
      expect([args, r.code]).toEqual([args, 2]);
      expect(r.out.errors?.[0]?.length).toBeGreaterThan(5);
    }
  });

  test("new creates a film from a capture, and later only refreshes the recording", () => {
    const app = join(realpathSync(mkdtempSync(join(tmpdir(), "als-film-"))), ".app-launch");
    const capture = join(app, "captures", "pay");
    const production = join(app, "productions", "v1");
    mkdirSync(capture, { recursive: true });
    writeFileSync(join(app, "app.yaml"), "schemaVersion: 1\napp: { name: Demo, root: .., icon: icon.png, framework: flutter }\ndemo:\n  ios: { bundleId: dev.demo, device: iPhone 17 Pro }\n  scenarios:\n    - { id: pay, description: Pays, benefit: b, runner: import, file: captures/pay/raw.mp4 }\n");
    writeFileSync(join(app, "icon.png"), "png");
    const raw = join(capture, "raw.mp4");
    const made = Bun.spawnSync(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=120x260:rate=10:duration=1", "-vf", "drawbox=color=black:t=fill:enable='lt(t,0.5)'", raw]);
    expect(made.exitCode).toBe(0);
    writeFileSync(join(capture, "manifest.json"), JSON.stringify({ status: "ok", cacheKey: "k", file: "raw.mp4", video: { width: 120, height: 260 }, window: { trimIn: 0, trimOut: 1 } }));

    expect(cli("new", production, "demo", "--scenario", "nope")).toMatchObject({ code: 1, out: { errors: [expect.stringContaining("not a scenario")] } });
    // Where it is published comes first: it sets the size.
    expect(cli("new", production, "demo", "--scenario", "pay")).toMatchObject({ code: 2, out: { errors: [expect.stringContaining("app-store")] } });
    expect(cli("new", production, "demo", "--scenario", "pay", "--for", "tv").code).toBe(2);
    const first = cli("new", production, "demo", "--scenario", "pay", "--for", "ad");
    expect(first).toMatchObject({ code: 0, out: { ok: true, created: true, for: "ad" } });
    const film = first.out.film;
    const take = JSON.parse(readFileSync(join(film, "takes", "pay.json"), "utf8"));
    expect(take.frames).toHaveLength(10);
    expect(readlinkSync(join(film, "media", "pay.mp4"))).toBe(raw);
    const main = join(film, "src", "main.rs");
    expect(readFileSync(main, "utf8")).toContain('"pay"');
    expect(readFileSync(main, "utf8")).not.toMatch(/SCENARIO_ID|FILM_/);
    expect(readFileSync(main, "utf8")).toContain("const HEIGHT: usize = 1920;");
    expect(readlinkSync(join(film, "media", "icon.png"))).toBe(join(app, "icon.png"));
    expect(existsSync(join(film, "Cargo.lock"))).toBe(true);

    // The same film elsewhere: its direction and files at another size, to reframe.
    writeFileSync(join(film, "media", "Brand.ttf"), "font");
    // An icon of the film's own, not a link to the app's.
    unlinkSync(join(film, "media", "icon.png"));
    writeFileSync(join(film, "media", "icon.png"), "mine");
    const web = cli("new", production, "demo-web", "--for", "web", "--from", film);
    expect(web).toMatchObject({ code: 0, out: { created: true, for: "web", scenarios: ["pay"] } });
    expect(readFileSync(join(web.out.film, "src", "main.rs"), "utf8")).toMatch(/WIDTH: usize = 1920;\s+const HEIGHT: usize = 1080;/);
    expect(readFileSync(join(web.out.film, "media", "Brand.ttf"), "utf8")).toBe("font");
    expect(readlinkSync(join(web.out.film, "media", "pay.mp4"))).toBe(raw);
    expect(readFileSync(join(web.out.film, "media", "icon.png"), "utf8")).toBe("mine");
    expect(readFileSync(join(film, "media", "icon.png"), "utf8")).toBe("mine");
    expect(cli("new", production, "demo-web", "--for", "ad").out.errors?.[0]).toContain("not for ad");
    expect(cli("new", production, "demo-store", "--for", "app-store", "--from", film).code).toBe(2);
    const store = cli("new", production, "demo-store", "--for", "app-store", "--scenario", "pay");
    expect(readFileSync(join(store.out.film, "src", "main.rs"), "utf8")).toMatch(/WIDTH: usize = 886;[\s\S]*slice/);
    expect(readFileSync(join(store.out.film, "src", "main.rs"), "utf8")).not.toContain("FILM_");
    expect(readFileSync(join(store.out.film, "src", "main.rs"), "utf8")).not.toContain("three_d");

    // The owner's approval belongs to one video: another render is a draft again.
    expect(cli("approve", film, "--words", "me gusta").code).toBe(1);
    mkdirSync(join(film, "out"), { recursive: true });
    writeFileSync(join(film, "out", "demo.mp4"), "video one");
    expect(cli("status", film).out).toMatchObject({ approval: "none", for: "ad" });
    expect(cli("approve", film).code).toBe(2);
    expect(cli("approve", film, "--words", "me gusta").out).toMatchObject({ approval: "current", words: "me gusta" });
    writeFileSync(join(film, "out", "demo.mp4"), "video two");
    expect(cli("status", film).out).toMatchObject({ approval: "outdated" });

    // The recording's own frame, to measure on. An import's moments are when its screen changes.
    expect(Object.keys(take.marks)).toEqual(["change1"]);
    const shot = cli("screen", film, "pay", "change1+0.2");
    expect(shot).toMatchObject({ code: 0, out: { ok: true, width: 120, height: 260 } });
    expect(cli("screen", film, "pay", "nope").out.errors?.[0]).toContain("change1");

    // A recapture with the old moments does not render.
    utimesSync(raw, 1, 1);
    expect(cli("render", film)).toMatchObject({ code: 1, out: { ok: false } });
    expect(cli("render", film).out.errors?.[0]).toContain("pay");

    writeFileSync(main, "// my direction");
    writeFileSync(join(film, "Cargo.toml"), "# mine");
    expect(cli("new", production, "demo", "--scenario", "pay").out.created).toBe(false);
    expect(readFileSync(main, "utf8")).toBe("// my direction");
    expect(readFileSync(join(film, "Cargo.toml"), "utf8")).toBe("# mine");
    expect(lstatSync(join(film, "media", "pay.mp4")).isSymbolicLink()).toBe(true);
    expect(existsSync(raw)).toBe(true);
    expect(JSON.parse(readFileSync(join(film, "takes", "pay.json"), "utf8")).source.mtimeMs).toBe(1000);
    // Nothing to point at this folder: say so instead of building something else.
    expect(cli("render", film).out.errors?.[0]).toContain(`${film}/Cargo.toml`);
    // A film whose scenario is gone keeps its take, and `new` without names refreshes the rest.
    writeFileSync(join(film, "takes", "gone.json"), "{}");
    expect(cli("new", production, "demo").out).toMatchObject({ ok: true, scenarios: ["pay"] });
  });
});
