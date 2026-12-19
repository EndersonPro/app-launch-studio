import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beatSegment, compose, escapeHtml, type Format, progressTop, touchesIn, fitBezel, maxStillFor, socialTimeline, FORMATS, fullTimeline, layout, MIN_EFFECTIVE_ZOOM, MIN_ZOOM_SECONDS, mediaSegment, overlaps, sampleTimeline, wordSpans, zoomMoves, zoomTransform, zoomWarnings } from "../skills/app-launch-studio/scripts/lib/compose.ts";
import { beats, makeConcept } from "./helpers/fixtures.ts";


describe("timelines", () => {
  test("full timeline lays beats end to end", () => {
    expect(fullTimeline(beats).map((t) => [t.start, t.duration])).toEqual([[0, 3], [3, 12], [15, 5], [20, 3.5]]);
  });

  test("sample keeps hook, first demo and cta, fitted to the total", () => {
    const s = sampleTimeline(beats, 8);
    expect(s.map((t) => [t.beat.id, t.start, t.duration])).toEqual([["hook", 0, 2], ["demo", 2, 4], ["cta", 6, 2]]);
    expect(sampleTimeline(beats.slice(1), 8).map((t) => t.beat.id)).toEqual(["demo", "cta"]);
  });

  test("mediaSegment anchors at the end (or start) of the action and holds when the beat is longer", () => {
    const cap = { file: "x.mp4", width: 1206, height: 2622, trimIn: 7.5, trimOut: 21.5, endFrame: "/x/end.png" };
    expect(mediaSegment(cap, 4)).toEqual({ mediaStart: 17.5, playFor: 4, holdFor: 0 });
    expect(mediaSegment(cap, 4, "start")).toEqual({ mediaStart: 7.5, playFor: 4, holdFor: 0 });
    expect(mediaSegment(cap, 4, "start", 3)).toEqual({ mediaStart: 10.5, playFor: 4, holdFor: 0 });
    // The offset never pushes the beat past the end of the action.
    expect(mediaSegment(cap, 4, "start", 30)).toEqual({ mediaStart: 17.5, playFor: 4, holdFor: 0 });
    expect(mediaSegment(cap, 14)).toEqual({ mediaStart: 7.5, playFor: 14, holdFor: 0 });
    expect(mediaSegment(cap, 16)).toEqual({ mediaStart: 7.5, playFor: 14, holdFor: 2 });
  });

  test("without an end frame, a longer beat starts earlier in the recording instead of holding", () => {
    const cap = { file: "x.mp4", width: 1206, height: 2622, trimIn: 7.5, trimOut: 21.5 };
    expect(mediaSegment(cap, 16)).toEqual({ mediaStart: 5.5, playFor: 16, holdFor: 0 });
    expect(() => mediaSegment(cap, 25)).toThrow("no end frame to hold");
  });
});

describe("text", () => {
  test("escapes HTML and marks the emphasized word", () => {
    expect(escapeHtml('<a href="x">&')).toBe("&lt;a href=&quot;x&quot;&gt;&amp;");
    expect(wordSpans("Cuentas *claras* hoy")).toBe('<span class="w">Cuentas</span> <span class="w"><span class="em">claras</span></span> <span class="w">hoy</span>');
    // Punctuation stays attached; emphasis may span words.
    expect(wordSpans("¿Quién *pagó*?")).toBe('<span class="w">¿Quién</span> <span class="w"><span class="em">pagó</span>?</span>');
    expect(wordSpans("*sin discutir*, ya")).toBe('<span class="w"><span class="em">sin</span></span> <span class="w"><span class="em">discutir</span>,</span> <span class="w">ya</span>');
  });
});

describe("layout", () => {
  const inside = (b: { x: number; y: number; w: number; h: number }, W: number, H: number) => b.x >= 0 && b.y >= 0 && b.x + b.w <= W + 0.5 && b.y + b.h <= H + 0.5;
  for (const fmt of [FORMATS.landscape, FORMATS.portrait, FORMATS.sample]) {
    for (const composition of ["split", "centered", "stacked"] as const) {
      for (const deviceTreatment of ["framed", "full-bleed", "cropped-focus"] as const) {
        test(`${fmt.width}x${fmt.height} ${composition} ${deviceTreatment}: boxes stay in frame`, () => {
          const c = makeConcept({ composition, deviceTreatment });
          for (const kind of ["hook", "demo", "cta"] as const) {
            const l = layout(c, fmt, 1206 / 2622, kind);
            expect(inside(l.text, fmt.width, fmt.height)).toBe(true);
            if (kind === "demo") {
              expect(inside(l.device, fmt.width, fmt.height)).toBe(true);
              expect(l.device.w).toBeGreaterThan(fmt.width * 0.12);
              expect(overlaps(l.device, l.text)).toBe(false);
            }
          }
        });
      }
    }
  }
});

describe("compose", () => {
  test("writes a self-contained project with timed media and escaped copy", () => {
    const work = mkdtempSync(join(tmpdir(), "als-compose-"));
    const video = join(work, "v.mp4");
    writeFileSync(video, "v");
    writeFileSync(join(work, "end.png"), "p");
    const gsap = join(work, "gsap.min.js");
    writeFileSync(gsap, "/* gsap */");
    const out = join(work, "project");
    const captures = {
      s1: { file: video, width: 1206, height: 2622, trimIn: 7, trimOut: 15, endFrame: join(work, "end.png") },
      s2: { file: video, width: 1206, height: 2622, trimIn: 1, trimOut: 9 },
    };
    writeFileSync(join(work, "icon.png"), "png");
    const total = compose({ concept: makeConcept(), format: FORMATS.landscape, timeline: fullTimeline(beats), captures, outDir: out, gsapFile: gsap, brand: "Brand", icon: join(work, "icon.png") });
    expect(total).toBe(23.5);
    const html = readFileSync(join(out, "index.html"), "utf8");
    expect(html).toContain('data-composition-id="main"');
    expect(html).toContain('data-duration="23.5"');
    // demo beat is 12 s, capture window 8 s: play 8 s from trimIn, hold the end frame 4 s.
    expect(html).toContain('src="assets/s1.mp4" data-start="3" data-duration="8" data-media-start="7"');
    // The hold runs 0.5 s past the beat: the next beat cross-fades in over it.
    expect(html).toContain('<img id="b1-hold" class="clip" src="assets/s1-end.png" data-start="11" data-duration="4.5"');
    expect(html).toContain('<span class="w">&lt;b&gt;</span> <span class="w">&amp;</span>');
    expect(html).not.toContain("<b>");
    // No kicker: the closing card shows the icon and falls back to the brand name.
    expect(html).toContain('<img class="icon" src="assets/icon.png" alt="" /><div class="headline cta-name"><span class="w">Brand</span></div>');
    // Beats cross-fade, except the last: a device without the reveal recipe fades in over the
    // beat before; text never dissolves into text: it is gone by the cut (0.3 s before it).
    expect(html).toContain('tl.to("#b0-t", { autoAlpha: 0, duration: 0.3, ease: "power1.in" }, 2.7);');
    expect(html).toMatch(/tl\.fromTo\("#b2-d", \{ autoAlpha: 0 \}, \{ autoAlpha: 1, duration: 0\.5, ease: "power1\.out", immediateRender: false \}, \d+(\.\d+)?\);/);
    expect(html).not.toContain('tl.to("#b3-t"');
    expect(html).not.toContain("../");
    expect(html).not.toMatch(/Math\.random|Date\.now|https?:\/\//);
    for (const f of ["assets/gsap.min.js", "assets/s1.mp4", "assets/s2.mp4", "assets/fonts/Display.ttf", "assets/fonts/Text.ttf"]) {
      expect(readFileSync(join(out, f)).length).toBeGreaterThan(0);
    }
  });

  test("fails clearly when a beat's capture is missing", () => {
    const work = mkdtempSync(join(tmpdir(), "als-compose-miss-"));
    writeFileSync(join(work, "g.js"), "");
    expect(() => compose({ concept: makeConcept(), format: FORMATS.sample, timeline: fullTimeline(beats), captures: {}, outDir: join(work, "p"), gsapFile: join(work, "g.js"), brand: "Brand" })).toThrow('no capture for scenario "s1"');
  });
});

describe("social cut", () => {
  test("hook ≤2 s, the middle beats shortened in proportion, CTA ≤2.5 s, in the total", () => {
    const tl = socialTimeline(beats, 15);
    expect(tl.map((t) => [t.beat.id, t.duration])).toEqual([
      ["hook", 2],
      ["demo", 7.4],
      ["proof", 3.1],
      ["cta", 2.5],
    ]);
    expect(tl.reduce((s, t) => s + t.duration, 0)).toBeCloseTo(15, 6);
    // Shortened beats keep the result: they anchor at the end.
    expect(tl.map((t) => t.beat.anchor ?? null)).toEqual([null, "end", "end", null]);
    // A beat already under 2.5 s is not shortened; the long one gives way to keep the total.
    const floor = socialTimeline([{ id: "d", kind: "demo", scenario: "s", seconds: 20 }, { id: "p", kind: "proof", scenario: "s", seconds: 1 }, { id: "c", kind: "cta", seconds: 2 }], 10);
    expect(floor.map((t) => t.duration)).toEqual([7, 1, 2]);
    expect(socialTimeline([{ id: "d", kind: "demo", scenario: "s", seconds: 6 }, { id: "c", kind: "cta", seconds: 3 }], 15).map((t) => t.duration)).toEqual([6, 2.5]);
    expect(() => socialTimeline([{ id: "c", kind: "cta", seconds: 3 }], 15)).toThrow("needs a demo beat");
    // Only a demo: nothing to drop but the demo's own length.
    expect(socialTimeline([{ id: "d", kind: "demo", scenario: "s", seconds: 20 }], 15).map((t) => [t.duration, t.beat.anchor])).toEqual([[15, "end"]]);
    // A total too small for hook + one beat + CTA runs over rather than squeezing a beat under 2.5 s.
    expect(socialTimeline(beats, 6).reduce((s, t) => s + t.duration, 0)).toBeGreaterThan(6);
  });

  test("maxStillFor: by rhythm, shorter for social", () => {
    expect(maxStillFor("measured")).toBe(1);
    expect(maxStillFor("calm")).toBe(1.25);
    expect(maxStillFor("brisk", true)).toBe(0.48);
  });

  test("with cuts, compose plays the recording in clips that jump the dead time, and zooms follow the tight clock", () => {
    const work = mkdtempSync(join(tmpdir(), "als-compose-cuts-"));
    writeFileSync(join(work, "v.mp4"), "v");
    writeFileSync(join(work, "g.js"), "");
    // Action 10..20 with 2 s of dead time cut at 14..16: the 8 s of tight action fill the 8 s beat.
    const cap = { file: join(work, "v.mp4"), width: 1206, height: 2622, trimIn: 10, trimOut: 20, cuts: [{ from: 14, to: 16 }] };
    const b = [
      { id: "demo", kind: "demo" as const, scenario: "s1", seconds: 8, zooms: [{ at: 17, until: 19.5, scale: 2, x: 0.5, y: 0.5 }] },
      { id: "cta", kind: "cta" as const, seconds: 2 },
    ];
    const concept = makeConcept({ structure: "feature-first", beats: b, motion: { device: "none", camera: "none", text: "static" } });
    compose({ concept, format: FORMATS.landscape, timeline: fullTimeline(b), captures: { s1: cap }, outDir: join(work, "p"), gsapFile: join(work, "g.js"), brand: "B" });
    const html = readFileSync(join(work, "p", "index.html"), "utf8");
    expect(html).toContain('<video id="b0-v" class="clip" src="assets/s1.mp4" data-start="0" data-duration="4" data-media-start="10"');
    expect(html).toContain('<video id="b0-v2" class="clip" src="assets/s1.mp4" data-start="4" data-duration="4" data-media-start="16"');
    // Zoom at raw 17 = tight 15 = film 5; its 1.78 s move (ln 2 at 0.4/s) starts 40% early.
    expect(html).toMatch(/tl\.fromTo\("#b0-s", \{ x: 0, y: 0, scale: 1 \}, \{[^}]*scale: 2,[^}]*duration: 1\.778[^}]*\}, 4\.289\);/);
  });
});

describe("phone proportions", () => {
  test("fitBezel keeps the screen at the recording's exact aspect", () => {
    const aspect = 1206 / 2622;
    const box = { x: 100, y: 50, w: aspect * 900, h: 900 };
    const d = fitBezel(box, aspect, 12);
    expect((d.w - 24) / (d.h - 24)).toBeCloseTo(aspect, 6);
    expect(d.h).toBe(900);
    expect(d.x + d.w / 2).toBeCloseTo(box.x + box.w / 2, 6);
    expect(fitBezel(box, aspect, 0)).toEqual(box);
  });

  test("every composed device screen has the recording's aspect, in every format and treatment", () => {
    const work = mkdtempSync(join(tmpdir(), "als-compose-aspect-"));
    writeFileSync(join(work, "v.mp4"), "v");
    writeFileSync(join(work, "g.js"), "");
    const cap = { file: join(work, "v.mp4"), width: 1206, height: 2622, trimIn: 1, trimOut: 20 };
    const aspect = 1206 / 2622;
    for (const deviceTreatment of ["framed", "full-bleed", "cropped-focus"] as const) {
      for (const composition of ["split", "centered", "stacked"] as const) {
        for (const format of [FORMATS.landscape, FORMATS.portrait, FORMATS.sample]) {
          compose({ concept: makeConcept({ deviceTreatment, composition }), format, timeline: fullTimeline(beats), captures: { s1: cap, s2: cap }, outDir: join(work, "p"), gsapFile: join(work, "g.js"), brand: "B" });
          const html = readFileSync(join(work, "p", "index.html"), "utf8");
          // The recording fills the screen as is: no inline crop window on the video or the hold image.
          expect(html).not.toMatch(/<(video|img) id="b\d-(v|hold)"[^>]*style=/);
          for (const m of html.matchAll(/class="device[^"]*" id="b\d-d" style="left:([0-9.-]+)px;top:([0-9.-]+)px;width:([0-9.]+)px;height:([0-9.]+)px;padding:([0-9.]+)px/g)) {
            const [x, y, w, h, pad] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])];
            // The whole phone is inside the frame (zooms aside).
            expect(x >= 0 && y >= 0 && x + w <= format.width + 0.1 && y + h <= format.height + 0.1).toBe(true);
            // px() rounds to 0.1 px: allow that, nothing more.
            expect({ case: `${deviceTreatment}/${composition}/${format.name}${format.width}`, aspect: Math.abs((w - 2 * pad) / (h - 2 * pad) - aspect) < 0.0005 }).toEqual({ case: `${deviceTreatment}/${composition}/${format.name}${format.width}`, aspect: true });
          }
        }
      }
    }
  });
});

describe("beatSegment", () => {
  const cap = { file: "v.mp4", width: 1, height: 2, trimIn: 10, trimOut: 20, endFrame: "end.png" };
  test("holdEnd plays the end of the action, then holds the result (a beat longer than the action holds that too)", () => {
    expect(beatSegment(cap, { seconds: 6, holdEnd: 2 }, 6)).toEqual({ mediaStart: 16, playFor: 4, holdFor: 2 });
    expect(beatSegment(cap, { seconds: 12, anchor: "start", offset: 3, holdEnd: 1.5 }, 12)).toEqual({ mediaStart: 10, playFor: 10, holdFor: 2 });
    // offset is overridden by the clamp to the end of the action; the hold applies.
    expect(beatSegment(cap, { seconds: 8, anchor: "start", offset: 5, holdEnd: 2 }, 8)).toEqual({ mediaStart: 14, playFor: 6, holdFor: 2 });
  });
  test("a shot that stops before the end of the action plays instead of jumping to the result", () => {
    expect(beatSegment(cap, { seconds: 4, anchor: "start", offset: 1, holdEnd: 1.5 }, 4)).toEqual({ mediaStart: 11, playFor: 4, holdFor: 0 });
  });
  test("a sample (shorter than the beat) scales the hold down, so the action still leads", () => {
    // Full beat 8 s with a 3 s hold; the sample keeps 4 s: hold 1.5 s, play 2.5 s.
    expect(beatSegment(cap, { seconds: 8, holdEnd: 3 }, 4)).toEqual({ mediaStart: 17.5, playFor: 2.5, holdFor: 1.5 });
    const sample = sampleTimeline([{ id: "h", kind: "hook", seconds: 3 }, { id: "d", kind: "demo", scenario: "s", seconds: 8, holdEnd: 3 }, { id: "c", kind: "cta", seconds: 3 }], 8);
    const demo = sample[1];
    if (!demo) throw new Error("no demo");
    expect(beatSegment(cap, demo.beat, demo.duration)).toEqual({ mediaStart: 17.5, playFor: 2.5, holdFor: 1.5 });
  });
  test("without an end frame, or with no hold, it is mediaSegment; at least 0.5 s still plays", () => {
    const noEnd = { ...cap, endFrame: undefined } as unknown as typeof cap;
    expect(beatSegment(noEnd, { seconds: 6, holdEnd: 2 }, 6)).toEqual(mediaSegment(noEnd, 6));
    expect(beatSegment(cap, { seconds: 6 }, 6)).toEqual(mediaSegment(cap, 6));
    expect(beatSegment(cap, { seconds: 3, holdEnd: 9 }, 3)).toEqual({ mediaStart: 19.5, playFor: 0.5, holdFor: 2.5 });
  });
  test("compose times the hold image after the play; zooms and sounds in the hold line up with it", async () => {
    const work = mkdtempSync(join(tmpdir(), "als-compose-hold-"));
    writeFileSync(join(work, "v.mp4"), "v");
    writeFileSync(join(work, "end.png"), "p");
    writeFileSync(join(work, "g.js"), "");
    const c = { ...cap, file: join(work, "v.mp4"), endFrame: join(work, "end.png") };
    const held = beats.map((b) => (b.id === "proof" ? { ...b, seconds: 5, holdEnd: 2, zooms: [{ at: 19, until: 30, scale: 2, x: 0.5, y: 0.5 }] } : b));
    const timeline = fullTimeline(held);
    compose({ concept: makeConcept({ beats: held }), format: FORMATS.landscape, timeline, captures: { s1: c, s2: c }, outDir: join(work, "p"), gsapFile: join(work, "g.js"), brand: "B" });
    const html = readFileSync(join(work, "p", "index.html"), "utf8");
    // proof starts at 15: plays capture 17..20 for 3 s, holds 2 s from 18.
    expect(html).toContain('<video id="b2-v" class="clip" src="assets/s2.mp4" data-start="15" data-duration="3" data-media-start="17"');
    expect(html).toContain('<img id="b2-hold" class="clip" src="assets/s2-end.png" data-start="18" data-duration="2"');
    // Zoom at capture 19 = film 17 (its move a little ahead), and it stays in through the hold to the cut.
    expect(html).toMatch(/tl\.fromTo\("#b2-s", \{ x: 0, y: 0, scale: 1 \}, \{[^}]*scale: 2[^}]*\}, 16\.289\);/);
    const { planSfx } = await import("../skills/app-launch-studio/scripts/lib/sfx.ts");
    const { events } = await planSfx([{ kind: "tap", scenario: "s2", at: 19.5 }, { kind: "tap", scenario: "s2", at: 21 }], timeline, { s1: c, s2: c }, async () => []);
    expect(events.map((e) => e.time)).toEqual([17.5]); // 21 is past the action: never on screen as motion
  });
});

describe("cross-fades", () => {
  test("a beat that plays to the end of its footage cross-fades on its end frame, never past the file", () => {
    const work = mkdtempSync(join(tmpdir(), "als-compose-xfade-"));
    writeFileSync(join(work, "v.mp4"), "v");
    writeFileSync(join(work, "end.png"), "p");
    writeFileSync(join(work, "g.js"), "");
    const c = { file: join(work, "v.mp4"), width: 1206, height: 2622, trimIn: 10, trimOut: 20, endFrame: join(work, "end.png") };
    const two = [
      { id: "a", kind: "demo" as const, scenario: "s1", seconds: 4 },
      { id: "b", kind: "demo" as const, scenario: "s1", seconds: 4, anchor: "start" as const },
      { id: "c", kind: "cta" as const, seconds: 2 },
    ];
    compose({ concept: makeConcept({ beats: two }), format: FORMATS.landscape, timeline: fullTimeline(two), captures: { s1: c }, outDir: join(work, "p"), gsapFile: join(work, "g.js"), brand: "B" });
    const html = readFileSync(join(work, "p", "index.html"), "utf8");
    // a plays capture 16..20, the end of the footage: the 0.5 s tail is the end frame.
    expect(html).toContain('<video id="b0-v" class="clip" src="assets/s1.mp4" data-start="0" data-duration="4" data-media-start="16"');
    expect(html).toContain('<img id="b0-hold" class="clip" src="assets/s1-end.png" data-start="4" data-duration="0.5"');
    // b plays 10..14: footage goes on, so the video itself plays through the fade. Into the
    // CTA there is no tail: b is gone by the cut.
    expect(html).toContain('<video id="b1-v" class="clip" src="assets/s1.mp4" data-start="4" data-duration="4" data-media-start="10"');
    expect(html).not.toContain('id="b1-hold"');
  });
});

describe("zooms", () => {
  test("zoomTransform brings the point to the frame centre, capped so the screen fits the frame width", () => {
    expect(zoomTransform({ w: 1920, h: 1080 }, 400, { x: 1300, y: 600 }, 2)).toEqual({ x: 960 - 2600, y: 540 - 1200, scale: 2 });
    // A 900 px screen in a 1080 px frame may only grow to 1080*0.96/900.
    const capped = zoomTransform({ w: 1080, h: 1920 }, 900, { x: 540, y: 1000 }, 2.4);
    expect(capped.scale).toBe(1.152);
    // Capped to nothing (the screen already fills the width): no move, not a pan, wherever the point is.
    expect(zoomTransform({ w: 1080, h: 1920 }, 1200, { x: 200, y: 1500 }, 2)).toEqual({ x: 0, y: 0, scale: 1 });
    expect(zoomTransform({ w: 1080, h: 1920 }, 1000, { x: 200, y: 1500 }, 2)).toEqual({ x: 0, y: 0, scale: 1 });
    expect(MIN_EFFECTIVE_ZOOM).toBe(1.08);
    // Drift grows a zoom a little, but never makes the screen wider than the frame.
    expect(zoomTransform({ w: 1920, h: 1080 }, 400, { x: 960, y: 540 }, 2, 1.04).scale).toBe(2.08);
    expect(zoomTransform({ w: 1080, h: 1920 }, 900, { x: 540, y: 960 }, 2, 1.04).scale).toBeLessThanOrEqual((1080 * 0.99) / 900);
  });

  const t = (z: { scale: number }) => ({ x: -1, y: -1, scale: z.scale });
  const z = (at: number, until: number, scale = 2) => ({ at, until, scale, x: 0.5, y: 0.5 });

  test("maps capture time to film time, moves in and back out, each move a little ahead of its moment", () => {
    // Beat at film 3..9 shows capture 12..18; moves start 40% of their length early.
    const moves = zoomMoves([z(13, 15)], { mediaStart: 12 }, { start: 3, duration: 6 }, 0.5, t);
    expect(moves).toEqual([
      { at: 3.8, to: { x: -1, y: -1, scale: 2 }, duration: 0.5, zoom: z(13, 15) },
      { at: 5.8, to: { x: 0, y: 0, scale: 1 }, duration: 0.5, zoom: null },
    ]);
  });

  test("goes straight from one zoom to the next when they are close, and stays in until the cut", () => {
    const moves = zoomMoves([z(13, 14), z(14.2, 20, 1.5)], { mediaStart: 12 }, { start: 3, duration: 6 }, 0.5, t);
    expect(moves.map((m) => [m.at, m.to.scale])).toEqual([
      [3.8, 2],
      [5, 1.5],
    ]);
  });

  test("zooms a short rest apart chain; with room to rest, the camera goes out between them", () => {
    const beat = { start: 0, duration: 20 };
    // Out, a 0.8 s rest and in again need 0.6 × 0.5 + 0.8 + 0.4 × 0.5 = 1.3 s between the zooms.
    const chained = zoomMoves([z(1, 4), z(5, 9, 1.5)], { mediaStart: 0 }, beat, 0.5, t);
    expect(chained.map((m) => [m.at, m.to.scale])).toEqual([[0.8, 2], [4.8, 1.5], [8.8, 1]]);
    const rested = zoomMoves([z(1, 4), z(5.5, 9, 1.5)], { mediaStart: 0 }, beat, 0.5, t);
    expect(rested.map((m) => [m.at, m.to.scale])).toEqual([[0.8, 2], [3.8, 1], [5.3, 1.5], [8.8, 1]]);
  });

  test("a far move takes longer and starts earlier; it gives way to the next move", () => {
    const beat = { start: 0, duration: 20 };
    const far = (_a: { scale: number }, b: { scale: number }) => (b.scale === 1.5 ? 1.4 : 0);
    const moves = zoomMoves([z(1, 4), z(4.2, 9, 1.5)], { mediaStart: 0 }, beat, 0.5, t, undefined, { travel: far });
    expect(moves.map((m) => [m.at, m.duration])).toEqual([[0.8, 0.5], [3.64, 1.4], [8.8, 0.5]]);
    // The next move starts at 5.6 - 0.2: the far one, from 3.64, has until 5.4.
    const tight = zoomMoves([z(1, 4), z(4.2, 5.4, 1.5), z(5.6, 9)], { mediaStart: 0 }, beat, 0.5, t, undefined, { travel: (_a, b) => (b.scale === 1.5 ? 2 : 0) });
    expect(tight.map((m) => [m.at, m.duration])).toEqual([[0.8, 0.5], [3.4, 2], [5.4, 0.5], [8.8, 0.5]]);
  });

  test("a dropped rest leaves the camera where it is: the next move is timed from the zoom it leaves", () => {
    // A is far from rest and from B; B sits where rest is. A rest is planned between them,
    // then dropped (A needs its whole 3 s move): B's move must be timed from A, not from rest.
    const at = (z: { scale: number }) => (z.scale === 2 ? { x: -9, y: 0, scale: 2 } : { x: 0, y: 0, scale: 2 });
    const dist = (a: { x: number }, b: { x: number }) => Math.abs(a.x - b.x) / 3;
    const moves = zoomMoves([z(1, 2.2), z(5.5, 9, 2.01)], { mediaStart: 0 }, { start: 0, duration: 20 }, 0.5, at, undefined, { travel: dist });
    expect(moves.map((m) => [m.at, m.to.x, m.duration])).toEqual([[0, -9, 3], [4.3, 0, 3], [8.8, 0, 0.5]]);
  });

  test("a far next move never eats the zoom before it: that one keeps most of its move", () => {
    const far = (_a: { scale: number }, b: { scale: number }) => (b.scale === 1.5 ? 3 : 0);
    const moves = zoomMoves([z(1, 2), z(2, 9, 1.5)], { mediaStart: 0 }, { start: 0, duration: 20 }, 0.5, t, undefined, { travel: far });
    expect(moves[0]?.duration).toBeGreaterThanOrEqual(0.375);
    expect((moves[1]?.at ?? 0) >= (moves[0]?.at ?? 0) + (moves[0]?.duration ?? 0)).toBe(true);
  });

  test("a zoom ending just before the cut stays in rather than whip back out", () => {
    // 0.1 s before the cut, a 0.9 s return would get 0.46 s: it would whip, so it is dropped.
    const moves = zoomMoves([z(5, 9.9)], { mediaStart: 0 }, { start: 0, duration: 10 }, 0.9, t);
    expect(moves.map((m) => m.to.scale)).toEqual([2]);
    // 0.5 s before, it anticipates and still glides (0.86 s).
    const close = zoomMoves([z(5, 9.5)], { mediaStart: 0 }, { start: 0, duration: 10 }, 0.9, t);
    expect(close.map((m) => [m.at, m.to.scale, m.duration])).toEqual([[4.64, 2, 0.9], [9.14, 1, 0.86]]);
  });

  test("before a cut to another shot of the phone, the last zoom arrives at rest on the cut", () => {
    const beat = { start: 0, duration: 10 };
    const moves = zoomMoves([z(5, 12)], { mediaStart: 0 }, beat, 0.6, t, undefined, { restAtEnd: true });
    expect(moves.map((m) => [m.at, m.to.scale, m.duration])).toEqual([[4.76, 2, 0.6], [9.4, 1, 0.6]]);
    // Without it, the zoom stays in until the cut.
    expect(zoomMoves([z(5, 12)], { mediaStart: 0 }, beat, 0.6, t).map((m) => m.to.scale)).toEqual([2]);
    // The return is optional: it never squeezes the zoom, which moves in and holds first.
    const late = zoomMoves([z(8.5, 12)], { mediaStart: 0 }, beat, 0.6, t, undefined, { restAtEnd: true });
    expect(late.map((m) => [m.at, m.to.scale])).toEqual([[8.26, 2], [9.4, 1]]);
    const later = zoomMoves([z(9, 12)], { mediaStart: 0 }, beat, 0.6, t, undefined, { restAtEnd: true });
    expect(later.map((m) => [m.at, m.to.scale])).toEqual([[8.76, 2]]);
  });

  test("a zoom already running at the cut moves in at the beat start; one with under a second on screen is skipped", () => {
    const moves = zoomMoves([z(10, 14), z(17.5, 25)], { mediaStart: 12 }, { start: 3, duration: 6 }, 0.5, t);
    expect(moves.map((m) => [m.at, m.to.scale])).toEqual([
      [3, 2],
      [4.8, 1],
    ]);
    expect(MIN_ZOOM_SECONDS).toBe(1);
  });

  test("zoomWarnings names zooms that will not show", () => {
    const cap = { s1: { file: "/x.mp4", width: 100, height: 200, trimIn: 10, trimOut: 16 } };
    const tl = [{ beat: { id: "demo", kind: "demo" as const, scenario: "s1", seconds: 6, zooms: [z(11, 13), z(30, 31)] }, start: 0, duration: 6 }];
    expect(zoomWarnings(tl, cap)).toEqual(['beat "demo": 1 zoom(s) skipped, less than 1s on screen (the beat shows s1 10-16s)']);
    expect(zoomWarnings([{ start: 0, duration: 6, beat: { id: "demo", kind: "demo", scenario: "s1", seconds: 6, zooms: [z(11, 13)] } }], cap)).toEqual([]);
  });

  test("compose wraps a demo beat in a stage, moves it, fades its copy, and mixes the sound effects", () => {
    const work = mkdtempSync(join(tmpdir(), "als-compose-zoom-"));
    const video = join(work, "v.mp4");
    writeFileSync(video, "v");
    writeFileSync(join(work, "g.js"), "");
    const captures = { s1: { file: video, width: 1206, height: 2622, trimIn: 7, trimOut: 19 }, s2: { file: video, width: 1206, height: 2622, trimIn: 1, trimOut: 9 } };
    const zoomed = beats.map((b) => (b.id === "demo" ? { ...b, zooms: [{ at: 9, until: 12, scale: 2, x: 0.5, y: 0.55 }] } : b));
    const concept = makeConcept({ beats: zoomed }, { callouts: { demo: "Mira" } });
    const out = join(work, "p");
    compose({ concept, format: FORMATS.landscape, timeline: fullTimeline(zoomed), captures, outDir: out, gsapFile: join(work, "g.js"), brand: "B", sfx: [{ kind: "typing", time: 5, variant: 0, gain: 0.6 }] });
    const html = readFileSync(join(out, "index.html"), "utf8");
    expect(html).toContain('<div class="stage" id="b1-s"><div class="device');
    expect(html).toContain('<div class="tz" id="b1-tz">');
    // Demo beat starts at film 3 showing capture 7: the zoom at capture 9 is at film 5, its
    // 1.79 s glide starting 40% of it early.
    expect(html).toMatch(/tl\.fromTo\("#b1-s", \{ x: 0, y: 0, scale: 1 \}, \{ x: -?[0-9.]+, y: -?[0-9.]+, scale: 2, duration: 1\.79, ease: "sine\.inOut", immediateRender: false \}, 4\.284\);/);
    expect(html).toContain('tl.fromTo("#b1-tz", { opacity: 1 }, { opacity: 0, immediateRender: false, duration: 1.074');
    // Held, the zoom drifts on slowly (ease none) until it moves out ahead of capture 12 = film 8.
    expect(html).toMatch(/tl\.fromTo\("#b1-s", \{ x: -?[0-9.]+, y: -?[0-9.]+, scale: 2 \}, \{ x: -?[0-9.]+, y: -?[0-9.]+, scale: 2\.08, duration: 1\.21, ease: "none", immediateRender: false \}, 6\.074\);/);
    // The zoom is this beat's camera: no push-in on it; other demo beats keep theirs.
    expect(html).not.toContain('tl.fromTo("#b1-d", { scale: 0.94 }');
    expect(html).toContain('tl.fromTo("#b2-d", { scale: 0.94 }');
    expect(html).toContain('<audio id="sfx" class="clip" src="assets/sfx.wav" data-start="0" data-duration="23.5"></audio>');
    expect(readFileSync(join(out, "assets", "sfx.wav")).length).toBe(44 + Math.ceil(23.5 * 48000) * 2);
    // No zooms and no sounds: no camera tweens, no track.
    compose({ concept: makeConcept(), format: FORMATS.landscape, timeline: fullTimeline(beats), captures, outDir: out, gsapFile: join(work, "g.js"), brand: "B" });
    const plain = readFileSync(join(out, "index.html"), "utf8");
    expect(plain).not.toContain('"#b1-s"');
    expect(plain).not.toContain("sfx.wav");
  });
});

describe("touch marks", () => {
  const capture = { file: "v.mp4", width: 1206, height: 2622, trimIn: 2, trimOut: 12, taps: [{ t: 3, x: 0.5, y: 0.4 }, { t: 5 }, { t: 6.5, x: 0.2, y: 0.9 }, { t: 9, x: 0.5, y: 0.5 }, { t: 11.95, x: 0.5, y: 0.5 }] };

  test("taps with a point, in film time, a moment before the screen answers; never in a cut or past the beat", () => {
    const seg = { mediaStart: 2, playFor: 10 };
    const out = touchesIn({ ...capture, cuts: [{ from: 6, to: 7 }] }, seg, { start: 4, duration: 10 });
    // 3 s → 4 + (3 - 2) - 0.1; 5 s has no point; 6.5 s is inside the cut; 9 s → tight 8 → 9.9; 11.95 → 12.85.
    expect(out).toEqual([
      { at: 4.9, x: 0.5, y: 0.4 },
      { at: 9.9, x: 0.5, y: 0.5 },
      { at: 12.85, x: 0.5, y: 0.5 },
    ]);
    // A tap too close to the beat's end has no room for its mark.
    expect(touchesIn(capture, seg, { start: 4, duration: 9.9 }).map((t) => t.at)).toEqual([4.9, 8.4, 10.9]);
    // A segment that starts later leaves earlier taps out.
    expect(touchesIn(capture, { mediaStart: 8, playFor: 4 }, { start: 0, duration: 4 }).map((t) => t.at)).toEqual([0.9]);
  });

  test("the ripple recipe puts a mark on the screen for each tap; without it, none", () => {
    const work = mkdtempSync(join(tmpdir(), "als-compose-touch-"));
    writeFileSync(join(work, "v.mp4"), "v");
    writeFileSync(join(work, "g.js"), "");
    const captures = { s1: { ...capture, file: join(work, "v.mp4") }, s2: { ...capture, file: join(work, "v.mp4"), taps: [] } };
    const render = (touch?: string) => {
      const concept = makeConcept({ motion: { device: "none", camera: "none", text: "static", ...(touch ? { touch } : {}) } });
      compose({ concept, format: FORMATS.landscape, timeline: fullTimeline(beats), captures, outDir: join(work, `p-${touch}`), gsapFile: join(work, "g.js"), brand: "B" });
      return readFileSync(join(work, `p-${touch}`, "index.html"), "utf8");
    };
    const html = render("ripple");
    expect(html).toMatch(/<div class="touch" id="b1-touch1" style="left:[0-9.]+px;top:[0-9.]+px;width:[0-9.]+px;height:[0-9.]+px"><\/div>/);
    expect(html).toContain('tl.fromTo("#b1-touch1", { autoAlpha: 0, scale: 0.55 }');
    expect(render()).not.toContain('class="touch"');
  });
});

describe("microinteractions", () => {
  const work = mkdtempSync(join(tmpdir(), "als-compose-micro-"));
  writeFileSync(join(work, "v.mp4"), "v");
  writeFileSync(join(work, "g.js"), "");
  const cap = { file: join(work, "v.mp4"), width: 1206, height: 2622, trimIn: 1, trimOut: 13 };
  const render = (micro: string[], format: Format = FORMATS.landscape) => {
    const concept = makeConcept({ motion: { device: "device-reveal", camera: "none", text: "kinetic-text", micro: micro as never } });
    const out = join(work, `p-${micro.join("-") || "none"}-${format.name}`);
    compose({ concept, format, timeline: fullTimeline(beats), captures: { s1: cap, s2: cap }, outDir: out, gsapFile: join(work, "g.js"), brand: "B" });
    return readFileSync(join(out, "index.html"), "utf8");
  };

  test("none by default: no extra elements or moves", () => {
    const html = render([]);
    for (const x of ['class="uline"', 'class="cta-btn"', 'id="progress"', "back.out(1.6)", "keyframes"]) expect(html).not.toContain(x);
    expect(html).toContain('<div class="sub cta-line">Descárgala</div>');
  });

  test("underline, pluck, cta-button, progress and spring each add their element and move", () => {
    const html = render(["underline", "pluck", "cta-button", "progress", "spring"]);
    expect(html).toContain('<span class="em"><span class="uline"></span>mundo</span>');
    expect(html).toMatch(/tl\.fromTo\("#b0-t \.uline", \{ scaleX: 0 \}/);
    expect(html).toMatch(/tl\.to\("#b0-t \.rule", \{ keyframes: \[/);
    expect(html).toContain('<div class="cta-btn"><span class="cta-fill"></span><span class="cta-label">Descárgala</span><span class="cta-arrow">→</span></div>');
    expect(html).toMatch(/tl\.fromTo\("#b3-t \.cta-fill", \{ scaleX: 0 \}/);
    expect(html).toContain('ease: "back.out(1.6)"');
    // Four beats: four dots, and the worm moves three times (stretch, then slide), on transforms only.
    expect(html.match(/class="dot"/g)?.length).toBe(4);
    expect(html.match(/tl\.fromTo\("#worm"/g)?.length).toBe(6);
    expect(html).not.toMatch(/#worm", \{ left/);
    // Vertical: at the top; the social cut has none (feeds draw their own).
    expect(render(["progress"], FORMATS.portrait)).toMatch(/id="progress" style="left:[0-9.]+px;top:44px/);
    expect(render(["progress"], FORMATS.social)).not.toContain('id="progress"');
  });

  test("the landscape progress row never sits on a phone, in any composition or treatment", () => {
    for (const composition of ["split", "centered", "stacked"] as const) {
      for (const deviceTreatment of ["framed", "full-bleed", "cropped-focus"] as const) {
        const concept = makeConcept({ composition, deviceTreatment });
        const top = progressTop(concept, FORMATS.landscape, fullTimeline(beats), { s1: cap, s2: cap }, 10, 1);
        if (top === null) continue; // no room: left out
        const row = { x: 0, y: top, w: 1920, h: 10 };
        for (const kind of ["demo", "proof"] as const) expect(overlaps(row, layout(concept, FORMATS.landscape, cap.width / cap.height, kind).device)).toBe(false);
      }
    }
  });
});

describe("reference look: realistic phone and detail shots", () => {
  test("a tight zoom keeps the frame-width cap, and moves slower", () => {
    const frame = { w: 1080, h: 1920 };
    expect(zoomTransform(frame, 600, { x: 540, y: 900 }, 3).scale).toBe(1.728); // capped: 0.96 × 1080 / 600
    expect(zoomTransform(frame, 600, { x: 540, y: 900 }, 3, 1.04).scale).toBe(1.782); // drift: up to 0.99 × 1080 / 600
    expect(zoomTransform({ w: 1920, h: 1080 }, 460, { x: 960, y: 540 }, 3).scale).toBe(3); // landscape has room
    const z = (tight: boolean) => ({ at: 2, until: 6, scale: 3, x: 0.5, y: 0.5, ...(tight ? { tight } : {}) });
    const move = (tight: boolean) => zoomMoves([z(tight)], { mediaStart: 0 }, { start: 0, duration: 10 }, 0.55, () => ({ x: 0, y: 0, scale: 3 }))[0]?.duration;
    expect(move(true)).toBe(0.88);
    expect(move(false)).toBe(0.55);
  });

  test("a long detail shot is flagged", () => {
    const tl = fullTimeline([{ id: "d", kind: "demo", scenario: "s", seconds: 8, zooms: [{ at: 1, until: 6, scale: 3, x: 0.5, y: 0.5, tight: true }] }]);
    expect(zoomWarnings(tl, { s: { file: "v", width: 1206, height: 2622, trimIn: 0, trimOut: 8 } }).join()).toContain("tight zoom of 5s");
  });

  test("the realistic treatment draws a phone body around the exact screen", () => {
    const work = mkdtempSync(join(tmpdir(), "als-compose-real-"));
    writeFileSync(join(work, "v.mp4"), "v");
    writeFileSync(join(work, "g.js"), "");
    const cap = { file: join(work, "v.mp4"), width: 1206, height: 2622, trimIn: 1, trimOut: 13 };
    compose({ concept: makeConcept({ deviceTreatment: "realistic" }), format: FORMATS.landscape, timeline: fullTimeline(beats), captures: { s1: cap, s2: cap }, outDir: join(work, "p"), gsapFile: join(work, "g.js"), brand: "B" });
    const html = readFileSync(join(work, "p", "index.html"), "utf8");
    const m = /<div class="device realistic" id="b1-d" style="left:[0-9.]+px;top:[0-9.]+px;width:([0-9.]+)px;height:([0-9.]+)px;padding:([0-9.]+)px/.exec(html);
    expect(m).not.toBeNull();
    const [w, h, pad] = [Number(m?.[1]), Number(m?.[2]), Number(m?.[3])];
    // The screen inside the body keeps the recording's proportions.
    expect(Math.abs((w - 2 * pad) / (h - 2 * pad) - 1206 / 2622)).toBeLessThan(0.002);
    expect(html).toContain(".device.realistic::before");
  });
});
