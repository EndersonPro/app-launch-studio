import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { approve, check } from "../skills/app-launch-studio/scripts/concept.ts";
import { canonicalJson, differingFields, parseConcepts, styleHash } from "../skills/app-launch-studio/scripts/lib/concept.ts";
import { emptyState, readState, syncConcepts, writeState } from "../skills/app-launch-studio/scripts/lib/state.ts";

const concept = (id: string, over: { structure?: string; rhythm?: string; composition?: string; headline?: string; ground?: string } = {}) => `
  - id: ${id}
    name: ${id}
    premise: p
    argument: a
    whyItFits: w
    audience: u
    risks: [r]
    style:
      structure: ${over.structure ?? "hook-demo-cta"}
      palette: { ground: "${over.ground ?? "#ECEEEA"}", ink: "#15181C", accent: "#CC3621" }
      typography:
        display: { family: Serif, file: fonts/a.ttf, weight: 500 }
        text: { family: Sans, file: fonts/b.ttf }
      rhythm: ${over.rhythm ?? "calm"}
      composition: ${over.composition ?? "split"}
      deviceTreatment: framed
      motion: { device: device-reveal, camera: push-in, text: kinetic-text }
      beats:
        - { id: hook, kind: hook, seconds: 3 }
        - { id: demo, kind: demo, scenario: home, seconds: 8 }
        - { id: cta, kind: cta, seconds: 3 }
    copy:
      headline: "${over.headline ?? "Hola *mundo*"}"
      callouts: { demo: "x" }
      cta: Descárgala
`;

/** An app with app.yaml, fonts and a production dir. Returns the production dir. */
function production(conceptsYaml: string) {
  const root = mkdtempSync(join(tmpdir(), "als-concept-"));
  mkdirSync(join(root, "fonts"));
  writeFileSync(join(root, "fonts", "a.ttf"), "");
  writeFileSync(join(root, "fonts", "b.ttf"), "");
  const cfgDir = join(root, ".app-launch");
  const dir = join(cfgDir, "productions", "launch-v1");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(cfgDir, "app.yaml"),
    "schemaVersion: 1\napp: { name: T }\ndemo:\n  ios: { bundleId: dev.t.app }\n  scenarios:\n    - { id: home, description: d, benefit: b, runner: command, command: [x] }\n",
  );
  writeFileSync(join(dir, "concepts.yaml"), `schemaVersion: 1\nconcepts:${conceptsYaml}`);
  return dir;
}

const three = concept("a") + concept("b", { structure: "problem-solution", rhythm: "brisk", composition: "centered" }) + concept("c", { structure: "product-reveal", rhythm: "measured", composition: "stacked" });

describe("style hash", () => {
  test("canonicalJson ignores key order", () => {
    expect(canonicalJson({ b: 1, a: { d: [1, 2], c: null } })).toBe(canonicalJson({ a: { c: null, d: [1, 2] }, b: 1 }));
  });

  test("copy and audio do not change the hash; style does", () => {
    const parse = (yaml: string) => parseConcepts(`schemaVersion: 1\nconcepts:${yaml}`, "/tmp/x/concepts.yaml").set?.concepts[0];
    const fontsless = (yaml: string) => yaml.replaceAll("fonts/a.ttf", "/dev/null").replaceAll("fonts/b.ttf", "/dev/null");
    const a = parse(fontsless(concept("a")));
    const b = parse(fontsless(concept("a", { headline: "Otro titular" })));
    const c = parse(fontsless(concept("a", { ground: "#C9CEC7" })));
    if (!a || !b || !c) throw new Error("fixture did not parse");
    expect(styleHash(a.style)).toBe(styleHash(b.style));
    expect(styleHash(a.style)).not.toBe(styleHash(c.style));
    expect(differingFields(a.style, c.style)).toEqual(["palette"]);
  });
});

describe("concept check", () => {
  test("passes three distinct concepts and records their hashes", async () => {
    const dir = production(three);
    const r = await check(dir);
    expect(r.ok).toBe(true);
    const state = await readState(dir);
    expect(Object.keys(state.concepts)).toEqual(["a", "b", "c"]);
    expect(state.status).toBe("CONCEPTS_READY");
  });

  test("fails concepts that differ in fewer than 3 style fields", async () => {
    const dir = production(concept("a") + concept("b", { rhythm: "brisk" }));
    const r = await check(dir);
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).toContain('"a\\" and \\"b\\" differ in only 1 style field(s) (rhythm)');
  });

  test("reports bad references: unknown scenario, missing font, demo without scenario, stray callout", async () => {
    const bad = concept("a")
      .replace("scenario: home", "scenario: nope")
      .replace("fonts/b.ttf", "fonts/missing.ttf")
      .replace('callouts: { demo: "x" }', 'callouts: { other: "x" }');
    const r = await check(production(bad));
    const text = JSON.stringify(r);
    expect(r.ok).toBe(false);
    expect(text).toContain('unknown scenario \\"nope\\"');
    expect(text).toContain("font not found");
    expect(text).toContain("no beat with this id");
    const noScenario = await check(production(concept("a").replace(", scenario: home", "")));
    expect(JSON.stringify(noScenario)).toContain("a demo beat needs a scenario");
  });
});

describe("approval", () => {
  test("needs a sample of the current style", async () => {
    const dir = production(three);
    const r = await approve(dir, "a", "test");
    expect(r).toMatchObject({ ok: false });
    expect(r.error).toContain("no sample");
  });

  test("is recorded with the style hash, survives copy edits and is revoked on style edits", async () => {
    const dir = production(three);
    const first = await check(dir);
    const hash = (first as { concepts: { id: string; styleHash: string }[] }).concepts[0]?.styleHash as string;
    const state = await readState(dir);
    writeFileSync(join(dir, "sample-a.mp4"), "x");
    state.samples.a = { file: "sample-a.mp4", contactSheet: "x.png", styleHash: hash, renderedAt: "now", renderSeconds: 1 };
    await writeState(dir, state);

    const ok = await approve(dir, "a", "owner via chat");
    expect(ok).toMatchObject({ ok: true, approval: { conceptId: "a", conceptHash: hash, by: "owner via chat" } });
    expect((await readState(dir)).status).toBe("STYLE_APPROVED");

    // A copy edit keeps it.
    writeFileSync(join(dir, "concepts.yaml"), `schemaVersion: 1\nconcepts:${three.replace("Hola *mundo*", "Nuevo titular")}`);
    expect(await check(dir)).toMatchObject({ approval: { conceptId: "a" } });

    // A style edit revokes it, loudly.
    writeFileSync(join(dir, "concepts.yaml"), `schemaVersion: 1\nconcepts:${three.replace('ground: "#ECEEEA"', 'ground: "#FFFFFF"')}`);
    const after = await check(dir);
    expect(after).toMatchObject({ approval: null, approvalRevoked: 'the style block of "a" changed after approval' });
    const s = await readState(dir);
    expect(s.revokedApprovals).toHaveLength(1);
    expect(s.samples.a).toBeUndefined();
    expect(s.status).toBe("CONCEPTS_READY");
  });
});

describe("syncConcepts", () => {
  test("revokes when the approved concept disappears", () => {
    const s = emptyState("/tmp/p");
    s.approval = { conceptId: "x", conceptHash: "h", approvedAt: "t", by: "o" };
    expect(syncConcepts(s, { y: "h2" })).toBe('concept "x" was removed');
    expect(s.approval).toBeNull();
  });
});

describe("review fixes", () => {
  test("font content counts, font path and hex case do not", () => {
    const dir = mkdtempSync(join(tmpdir(), "als-fonthash-"));
    mkdirSync(join(dir, "a"));
    mkdirSync(join(dir, "b"));
    writeFileSync(join(dir, "a", "F.ttf"), "font-one");
    writeFileSync(join(dir, "b", "F.ttf"), "font-one");
    writeFileSync(join(dir, "c.ttf"), "font-two");
    const parse = (file: string, accent = "#CC3621") =>
      parseConcepts(`schemaVersion: 1\nconcepts:${concept("a").replaceAll("fonts/a.ttf", file).replaceAll("fonts/b.ttf", file).replace('accent: "#CC3621"', `accent: "${accent}"`)}`, join(dir, "concepts.yaml")).set?.concepts[0]?.style;
    const a = parse(join(dir, "a", "F.ttf"));
    const moved = parse(join(dir, "b", "F.ttf"));
    const other = parse(join(dir, "c.ttf"));
    const lower = parse(join(dir, "a", "F.ttf"), "#cc3621");
    if (!a || !moved || !other || !lower) throw new Error("fixture did not parse");
    expect(styleHash(moved)).toBe(styleHash(a));
    expect(styleHash(lower)).toBe(styleHash(a));
    expect(styleHash(other)).not.toBe(styleHash(a));
  });

  test("near-identical palettes and re-timed beats do not count as different", () => {
    const parse = (yaml: string) => parseConcepts(`schemaVersion: 1\nconcepts:${yaml.replaceAll("fonts/a.ttf", "/dev/null").replaceAll("fonts/b.ttf", "/dev/null")}`, "/tmp/x/c.yaml").set?.concepts[0]?.style;
    const a = parse(concept("a"));
    const b = parse(concept("a", { ground: "#F0F2EE" }).replace("seconds: 8", "seconds: 9"));
    if (!a || !b) throw new Error("fixture did not parse");
    expect(differingFields(a, b)).toEqual([]);
  });

  test("copy rules, structure rules and contrast are enforced", async () => {
    const rules = '\ncopyRules:\n  forbidden:\n    - { pattern: "\\\\bClari\\\\b(?!:)", reason: "always the full name" }\n';
    const bare = concept("a", { headline: "Clari reparte" });
    const r = await check(production(three.replace(concept("a"), bare)).replace(/$/, ""));
    expect(r.ok).toBe(true); // no rules yet
    const dir = production(three.replace(concept("a"), bare));
    writeFileSync(join(dir, "concepts.yaml"), `schemaVersion: 1${rules}concepts:${three.replace(concept("a"), bare)}`);
    expect(JSON.stringify(await check(dir))).toContain("breaks a copy rule: always the full name");

    const wrongStart = await check(production(three.replace("- { id: hook, kind: hook, seconds: 3 }", "- { id: hook, kind: proof, scenario: home, seconds: 3 }")));
    expect(JSON.stringify(wrongStart)).toContain("hook-demo-cta starts with a hook beat");

    const lowContrast = await check(production(three.replace('ink: "#15181C"', 'ink: "#DDDDDD"')));
    expect(JSON.stringify(lowContrast)).toContain("ink on ground is");
  });

  test("fewer than three concepts fail", async () => {
    const r = await check(production(concept("a")));
    expect(JSON.stringify(r)).toContain("propose 3 concepts (found 1)");
  });

  test("replacing an approval logs the previous one", async () => {
    const dir = production(three);
    const first = (await check(dir)) as { concepts: { id: string; styleHash: string }[] };
    const state = await readState(dir);
    for (const c of first.concepts) {
      writeFileSync(join(dir, `s-${c.id}.mp4`), "x");
      state.samples[c.id] = { file: `s-${c.id}.mp4`, contactSheet: "x", styleHash: c.styleHash, renderedAt: "t", renderSeconds: 1 };
    }
    await writeState(dir, state);
    await approve(dir, "a", "owner");
    await approve(dir, "b", "owner");
    const s = await readState(dir);
    expect(s.approval?.conceptId).toBe("b");
    expect(s.revokedApprovals.map((x) => x.reason)).toEqual(['replaced by an approval of "b"']);
  });

  test("a sample path outside the production is refused", async () => {
    const dir = production(three);
    const first = (await check(dir)) as { concepts: { id: string; styleHash: string }[] };
    const state = await readState(dir);
    state.samples.a = { file: "/etc/hosts", contactSheet: "x", styleHash: first.concepts[0]?.styleHash as string, renderedAt: "t", renderSeconds: 1 };
    await writeState(dir, state);
    expect((await approve(dir, "a", "owner")).ok).toBe(false);
  });

  test("a corrupt state.json is reported, not overwritten", async () => {
    const dir = production(three);
    writeFileSync(join(dir, "state.json"), "{ nope");
    await expect(readState(dir)).rejects.toThrow("state.json is not valid JSON");
  });
});

describe("zooms and sound effects", () => {
  const withBeat = (demo: string, audio = "") =>
    concept("a").replace("- { id: demo, kind: demo, scenario: home, seconds: 8 }", demo).replace("      cta: Descárgala\n", `      cta: Descárgala\n${audio}`);
  const errorsOf = (yaml: string) => parseConcepts(`schemaVersion: 1\nconcepts:${yaml.replaceAll("fonts/a.ttf", "/dev/null").replaceAll("fonts/b.ttf", "/dev/null")}`, "/tmp/x/c.yaml").errors.map((e) => `${e.path}: ${e.message}`);

  test("zooms must be ordered, not overlap, end after they start and sit on a beat with a scenario", () => {
    expect(errorsOf(withBeat("- { id: demo, kind: demo, scenario: home, seconds: 8, zooms: [{ at: 1, until: 2, scale: 2 }, { at: 3, until: 4, scale: 1.5, x: 0.2, y: 0.8 }] }"))).toEqual([]);
    expect(errorsOf(withBeat("- { id: demo, kind: demo, scenario: home, seconds: 8, zooms: [{ at: 2, until: 1, scale: 2 }] }")).join()).toContain("zooms[0].until: must be after at");
    expect(errorsOf(withBeat("- { id: demo, kind: demo, scenario: home, seconds: 8, zooms: [{ at: 1, until: 3, scale: 2 }, { at: 2, until: 4, scale: 2 }] }")).join()).toContain("must not overlap");
    expect(errorsOf(withBeat("- { id: demo, kind: demo, scenario: home, seconds: 8, zooms: [{ at: 1, until: 3, scale: 9 }] }")).join()).toContain("scale");
    const onHook = concept("a").replace("- { id: hook, kind: hook, seconds: 3 }", "- { id: hook, kind: hook, seconds: 3, zooms: [{ at: 1, until: 3, scale: 2 }] }");
    expect(errorsOf(onHook).join()).toContain("zooms need a beat with a scenario");
    expect(errorsOf(withBeat("- { id: demo, kind: demo, scenario: home, seconds: 3, holdEnd: 2.8 }")).join()).toContain("keep at least 0.5s");
    expect(errorsOf(withBeat("- { id: demo, kind: demo, scenario: home, seconds: 8, holdEnd: 2 }"))).toEqual([]);
    const onHookHold = concept("a").replace("- { id: hook, kind: hook, seconds: 3 }", "- { id: hook, kind: hook, seconds: 3, holdEnd: 1 }");
    expect(errorsOf(onHookHold).join()).toContain("holdEnd needs a beat with a scenario");
  });

  test("sound cues are checked", () => {
    const audio = (cues: string) => `    audio:\n      sfx:\n${cues}`;
    const ok = audio("        - { kind: typing, scenario: home, at: 1, until: 2, band: [0.4, 0.6] }\n        - { kind: tap, scenario: home, at: 3 }\n        - { kind: whoosh, beat: cta }\n");
    expect(errorsOf(withBeat("- { id: demo, kind: demo, scenario: home, seconds: 8 }", ok))).toEqual([]);
    const bad = (cue: string) => errorsOf(withBeat("- { id: demo, kind: demo, scenario: home, seconds: 8 }", audio(`        - ${cue}\n`))).join();
    expect(bad("{ kind: typing, scenario: home, at: 2 }")).toContain("typing needs scenario, at and until");
    expect(bad("{ kind: tap, scenario: home }")).toContain("needs at");
    expect(bad("{ kind: whoosh, beat: nope }")).toContain('no beat "nope"');
    expect(bad("{ kind: whoosh }")).toContain("give either beat or scenario");
    expect(bad("{ kind: tap, beat: cta, scenario: home, at: 1 }")).toContain("give either beat or scenario");
    expect(bad("{ kind: typing, scenario: home, at: 1, until: 2, band: [0.6, 0.4] }")).toContain("top < bottom");
    expect(bad("{ kind: typing, scenario: home, at: 1, until: 2, band: [0.1, 0.2, 0.3] }")).toContain("at most 2");
    expect(bad("{ kind: boom, beat: cta }")).toContain("kind");
    expect(bad("{ kind: tap, beat: cta }")).toContain("only a whoosh goes on a beat's cut");
    const firstBeat = parseConcepts(`schemaVersion: 1\nconcepts:${withBeat("- { id: demo, kind: demo, scenario: home, seconds: 8 }", audio("        - { kind: whoosh, beat: hook }\n")).replaceAll("fonts/a.ttf", "/dev/null").replaceAll("fonts/b.ttf", "/dev/null")}`, "/tmp/x/c.yaml");
    expect(firstBeat.warnings.map((w) => w.message).join()).toContain("the first beat has no cut before it");
  });

  test("focusY is ignored: it neither renders nor changes the style hash", () => {
    const style = (yaml: string) => parseConcepts(`schemaVersion: 1\nconcepts:${yaml.replaceAll("fonts/a.ttf", "/dev/null").replaceAll("fonts/b.ttf", "/dev/null")}`, "/tmp/x/c.yaml");
    const base = style(concept("a"));
    const withFocus = style(withBeat("- { id: demo, kind: demo, scenario: home, seconds: 8, focusY: 0.2 }"));
    if (!base.set || !withFocus.set) throw new Error("did not parse");
    expect(styleHash(withFocus.set.concepts[0]?.style as never)).toBe(styleHash(base.set.concepts[0]?.style as never));
    expect(withFocus.warnings.map((w) => w.message).join()).toContain("ignored: the phone always shows whole");
  });

  test("touch marks: ripple or none; none and absent are the same look (same hash)", () => {
    const parsed = (yaml: string) => parseConcepts(`schemaVersion: 1\nconcepts:${yaml.replaceAll("fonts/a.ttf", "/dev/null").replaceAll("fonts/b.ttf", "/dev/null")}`, "/tmp/x/c.yaml");
    const withTouch = (t: string) => concept("a").replace("text: kinetic-text }", `text: kinetic-text, touch: ${t} }`);
    const hash = (yaml: string) => styleHash(parsed(yaml).set?.concepts[0]?.style as never);
    expect(hash(withTouch("none"))).toBe(hash(concept("a")));
    expect(hash(withTouch("ripple"))).not.toBe(hash(concept("a")));
    expect(parsed(withTouch("sparkle")).errors.map((e) => e.path).join()).toContain("motion.touch");
  });

  test("microinteractions: listed once, order-free in the hash, and underline needs an emphasized word", () => {
    const parsed = (yaml: string) => parseConcepts(`schemaVersion: 1\nconcepts:${yaml.replaceAll("fonts/a.ttf", "/dev/null").replaceAll("fonts/b.ttf", "/dev/null")}`, "/tmp/x/c.yaml");
    const withMicro = (m: string, headline?: string) => concept("a", headline ? { headline } : {}).replace("text: kinetic-text }", `text: kinetic-text, micro: [${m}] }`);
    const hash = (yaml: string) => styleHash(parsed(yaml).set?.concepts[0]?.style as never);
    expect(hash(withMicro(""))).toBe(hash(concept("a")));
    expect(hash(withMicro("pluck, progress"))).toBe(hash(withMicro("progress, pluck")));
    expect(hash(withMicro("pluck"))).not.toBe(hash(concept("a")));
    expect(parsed(withMicro("pluck, pluck")).errors.map((e) => e.message).join()).toContain("twice");
    expect(parsed(withMicro("confetti")).errors.map((e) => e.path).join()).toContain("micro");
    expect(parsed(withMicro("underline", "Sin énfasis")).warnings.map((w) => w.message).join()).toContain("emphasized");
    const noReveal = withMicro("spring").replace("device: device-reveal", "device: none");
    expect(parsed(noReveal).warnings.map((w) => w.message).join()).toContain("spring shapes the device reveal");
  });

  test("a tight zoom changes the hash; tight: false is the same as no tight", () => {
    const parsed = (yaml: string) => parseConcepts(`schemaVersion: 1\nconcepts:${yaml.replaceAll("fonts/a.ttf", "/dev/null").replaceAll("fonts/b.ttf", "/dev/null")}`, "/tmp/x/c.yaml");
    const withZoom = (extra: string) => concept("a").replace("- { id: demo, kind: demo, scenario: home, seconds: 8 }", `- { id: demo, kind: demo, scenario: home, seconds: 8, zooms: [{ at: 1, until: 2, scale: 3${extra} }] }`);
    const hash = (yaml: string) => styleHash(parsed(yaml).set?.concepts[0]?.style as never);
    expect(hash(withZoom(", tight: false"))).toBe(hash(withZoom("")));
    expect(hash(withZoom(", tight: true"))).not.toBe(hash(withZoom("")));
  });

  test("cameraSpeed is style; normal is the same as not saying it; an unknown speed is an error", () => {
    const parsed = (yaml: string) => parseConcepts(`schemaVersion: 1\nconcepts:${yaml.replaceAll("fonts/a.ttf", "/dev/null").replaceAll("fonts/b.ttf", "/dev/null")}`, "/tmp/x/c.yaml");
    const base = concept("a");
    const withSpeed = (v: string) => base.replace("text: kinetic-text }", `text: kinetic-text, cameraSpeed: ${v} }`);
    const hash = (yaml: string) => styleHash(parsed(yaml).set?.concepts[0]?.style as never);
    expect(hash(withSpeed("normal"))).toBe(hash(base));
    expect(hash(withSpeed("slow"))).not.toBe(hash(base));
    expect(parsed(withSpeed("warp")).errors.map((e) => e.path).join()).toContain("cameraSpeed");
  });

  test("zooms are style (they change the hash); sound effects are audio (they do not)", () => {
    const style = (yaml: string) => parseConcepts(`schemaVersion: 1\nconcepts:${yaml.replaceAll("fonts/a.ttf", "/dev/null").replaceAll("fonts/b.ttf", "/dev/null")}`, "/tmp/x/c.yaml").set?.concepts[0]?.style;
    const base = style(concept("a"));
    const zoomed = style(withBeat("- { id: demo, kind: demo, scenario: home, seconds: 8, zooms: [{ at: 1, until: 2, scale: 2 }] }"));
    const withSfx = style(withBeat("- { id: demo, kind: demo, scenario: home, seconds: 8 }", "    audio:\n      sfx:\n        - { kind: whoosh, beat: cta }\n"));
    if (!base || !zoomed || !withSfx) throw new Error("did not parse");
    expect(styleHash(zoomed)).not.toBe(styleHash(base));
    expect(styleHash(withSfx)).toBe(styleHash(base));
  });
});

describe("holdEnd warnings against the capture window", () => {
  test("warns when anchor start stops before the end, or when the beat outlasts the action anyway", async () => {
    const yaml = (demo: string) => concept("a").replace("- { id: demo, kind: demo, scenario: home, seconds: 8 }", demo) + concept("b", { structure: "problem-solution", rhythm: "brisk", composition: "centered" }) + concept("c", { structure: "product-reveal", rhythm: "measured", composition: "stacked" });
    const withCapture = (demo: string) => {
      const dir = production(yaml(demo));
      const cap = join(dir, "..", "..", "captures", "home");
      mkdirSync(cap, { recursive: true });
      writeFileSync(join(cap, "manifest.json"), JSON.stringify({ status: "ok", window: { trimIn: 10, trimOut: 20 } }));
      return dir;
    };
    const warnings = async (demo: string) => JSON.stringify(await check(withCapture(demo)));
    expect(await warnings("- { id: demo, kind: demo, scenario: home, seconds: 6, anchor: start, offset: 1, holdEnd: 2 }")).toContain("holdEnd will not apply");
    expect(await warnings("- { id: demo, kind: demo, scenario: home, seconds: 6, anchor: start, offset: 7, holdEnd: 2 }")).not.toContain("holdEnd will not apply");
    expect(await warnings("- { id: demo, kind: demo, scenario: home, seconds: 14, holdEnd: 2 }")).toContain("it will hold longer than holdEnd");
  });
});

