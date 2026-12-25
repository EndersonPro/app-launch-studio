import { describe, expect, test } from "bun:test";
import { type Delivered, DESTINATIONS, deliveryProblems, filmSize, isDestination, parseDelivered, pictureProblems, sizeProblems, storeSourceProblems } from "../skills/app-launch-studio/scripts/lib/destinations.ts";
import { contrastProblem, engineProblems, lines, looks, textProblems, type TextReport } from "../skills/app-launch-studio/scripts/lib/texts.ts";

const good: Delivered = {
  seconds: 20, fps: 30, bytes: 20e6,
  video: { codec: "h264", profile: "High", level: 40, pixels: "yuv420p", matrix: "bt709", primaries: "bt709", transfer: "bt709", bitrate: 10.5e6 },
  audio: { codec: "aac", channels: 2, rate: 48_000 },
};
const whats = (p: { what: string }[]) => p.map((x) => x.what).join("\n");

describe("destinations", () => {
  test("a store preview takes the size Apple asks for that screen; the others have one size", () => {
    expect(filmSize("app-store", { width: 1206, height: 2622 })).toEqual({ width: 886, height: 1920 });
    expect(filmSize("app-store", { width: 2622, height: 1206 })).toEqual({ width: 1920, height: 886 });
    expect(filmSize("app-store", { width: 750, height: 1334 })).toEqual({ width: 1080, height: 1920 });
    expect(filmSize("app-store", { width: 2064, height: 2752 })).toEqual({ width: 1200, height: 1600 });
    expect(filmSize("web", { width: 1206, height: 2622 })).toEqual({ width: 1920, height: 1080 });
    expect(["ad", "toString", "", undefined].map(isDestination)).toEqual([true, false, false, false]);
  });

  test("a good file has no problems anywhere", () => {
    for (const name of Object.keys(DESTINATIONS)) expect(isDestination(name) && deliveryProblems(name, good)).toEqual([]);
  });

  test("the App Store's limits are errors", () => {
    const bad: [Partial<Delivered>, string][] = [
      [{ seconds: 12.3 }, "15 to 30"],
      [{ seconds: 31 }, "15 to 30"],
      [{ fps: 60 }, "60 fps"],
      [{ bytes: 600e6 }, "600 MB"],
      [{ audio: null }, "stereo AAC"],
      [{ video: { ...good.video, level: 52 } }, "High 4.0"],
    ];
    for (const [change, text] of bad) {
      const found = deliveryProblems("app-store", { ...good, ...change });
      expect(found.some((p) => p.level === "error" && p.what.includes(text))).toBe(true);
    }
    // Elsewhere a short film is a choice.
    expect(deliveryProblems("social", { ...good, seconds: 5 })).toMatchObject([{ level: "warning" }]);
    // The sound may end a frame after the picture.
    expect(deliveryProblems("app-store", { ...good, seconds: 30.02 })).toEqual([]);
  });

  test("colours not in bt709 fail everywhere", () => {
    expect(deliveryProblems("web", { ...good, video: { ...good.video, matrix: "smpte170m", primaries: "unknown" } })).toMatchObject([{ level: "error", what: expect.stringContaining("smpte170m/unknown") }]);
  });

  test("a store preview with a phone in it fails, comments aside", () => {
    expect(storeSourceProblems(["// no Phone::new here\nplay.flat(&frame, ctx, t)"])).toEqual([]);
    expect(storeSourceProblems(["a", "let phone = Phone::new(&mut scene, 2.0, look);"])).toHaveLength(1);
  });

  test("a store preview's own helpers and comments are not a phone; one behind an address is", () => {
    expect(storeSourceProblems(["/* no Phone::new\n here */ {self.card(t)}"])).toEqual([]);
    expect(storeSourceProblems(['xmlns="http://www.w3.org/2000/svg"> {Phone::new()}'])).toHaveLength(1);
  });

  test("a film drawn at another size than its destination's is found, and what --from leaves behind", () => {
    const feed = { width: 1080, height: 1350 };
    expect(sizeProblems(feed, { ...feed, canvas: [1080, 1350] }, ["project(p, 1080., 1350.) // was 1920"])).toEqual([]);
    expect(whats(sizeProblems(feed, { width: 1080, height: 1920, canvas: [1080, 1920] }, []))).toContain("1080x1350");
    expect(whats(sizeProblems(feed, { ...feed, canvas: [1080, 1920] }, []))).toContain("squashed");
    expect(sizeProblems(feed, { ...feed, canvas: [1080, 1350] }, ["\ncamera.project(p, 1080., 1920.)", 'id="11920" fill="#1920ab" M 11.1920'])).toMatchObject([{ level: "warning", what: expect.stringContaining("line 2)") }]);
  });

  test("a picture the film names must be in media/", () => {
    const source = ['<image href="icon.png" /> ctx.get_image("bill.jpg") <image href={image.href()} /> // href="old.png"'];
    expect(pictureProblems(source, ["icon.png"])).toMatchObject([{ level: "error", what: expect.stringContaining("bill.jpg") }]);
  });

  test("reads ffprobe, and a file without sound", () => {
    const json = JSON.stringify({ streams: [{ codec_type: "video", codec_name: "h264", profile: "High", level: 40, pix_fmt: "yuv420p", color_space: "bt709", r_frame_rate: "30/1", bit_rate: "10500000" }], format: { duration: "20.0", size: "100" } });
    expect(parseDelivered(json)).toMatchObject({ seconds: 20, fps: 30, audio: null, video: { matrix: "bt709", primaries: "unknown", bitrate: 10_500_000 } });
    expect(() => parseDelivered("{}")).toThrow("no video");
  });
});

describe("the film's text", () => {
  type Text = TextReport["frames"][number]["texts"][number];
  /** A text from `from` to `to`; before and after there is none. */
  const film = (seconds: number, ...texts: (Partial<Text> & { from: number; to: number })[]): TextReport => ({
    seconds, width: 1080, height: 1920, canvas: [1080, 1920],
    frames: Array.from({ length: Math.round(seconds * 10) }, (_, i) => i / 10).map((t) => ({
      t,
      texts: texts.filter((x) => t >= x.from - 1e-6 && t < x.to - 1e-6).map(({ from: _f, to: _t, ...x }) => ({ text: "Hola", size: 90, box: [200, 600, 700, 700], shown: 1, opacity: 1, color: [255, 255, 255], ...x }) as Text),
    })),
  });
  const { safe } = DESTINATIONS.ad;

  test("a line runs from when it is whole to when it starts to leave", () => {
    const report = film(4, { from: 1, to: 3 });
    // It slides in for 0.2 s.
    for (const i of [10, 11]) report.frames[i]!.texts[0]!.shown = 0.4;
    expect(lines(report)).toEqual([{ text: "Hola", from: 1.2, to: 3, size: 90, box: [200, 600, 700, 700], color: [255, 255, 255] }]);
    expect(textProblems(report, safe, "error")).toEqual([]);
  });

  test("text the platform covers is found on each side, and lower down on the right", () => {
    const at = (box: Text["box"]) => whats(textProblems(film(4, { from: 0, to: 4, box }), safe, "error"));
    expect(at([200, 100, 700, 200])).toContain("too high");
    expect(at([200, 1300, 700, 1400])).toContain("too low");
    expect(at([80, 600, 700, 700])).toContain("40 px too far left");
    expect(at([200, 600, 900, 700])).toBe("");
    expect(at([200, 900, 900, 1000])).toContain("120 px too far right");
  });

  test("lines that arrive together need the time of all of them", () => {
    const one = { from: 0, to: 1.6, text: "Descárgala ya" };
    expect(textProblems(film(4, one), safe, "error")).toEqual([]);
    const two = whats(textProblems(film(4, one, { from: 0.2, to: 1.6, text: "en el App Store hoy", box: [200, 720, 700, 800] }), safe, "error"));
    expect(two).toContain('"Descárgala ya / en el App Store hoy" stays 1.6 s');
  });

  test("small text, text that never settles and text over text are found", () => {
    expect(whats(textProblems(film(4, { from: 0, to: 4, size: 20 }), safe, "error"))).toContain("20 px tall");
    expect(whats(textProblems(film(4, { from: 0, to: 4, opacity: 0.5 }), safe, "error"))).toContain("never stays whole");
    expect(textProblems(film(4, { from: 0, to: 4 }, { from: 0, to: 4, text: "Adiós", box: [300, 640, 700, 740] }), safe, "error")).toMatchObject([{ level: "error", what: '"Hola" and "Adiós" overlap at 0 s' }]);
    // Lines set close share the room for accents, not the letters; a shadow is the same text.
    expect(textProblems(film(4, { from: 0, to: 4 }, { from: 0, to: 4, text: "Adiós", box: [200, 680, 700, 780] }, { from: 0, to: 4, box: [204, 604, 704, 704] }), safe, "error")).toEqual([]);
  });

  test("text is compared with what is behind most of it", () => {
    const [look] = looks(film(4, { from: 1, to: 3 }));
    expect(look).toMatchObject({ t: 2, box: [200, 620, 700, 680] });
    const ground = (r: number, g: number, b: number) => new Uint8Array(Array.from({ length: 100 }, (_, i) => (i < 30 ? [255, 255, 255] : [r, g, b])).flat());
    expect(contrastProblem(look!.line, ground(21, 24, 28), 10)).toBeNull();
    expect(contrastProblem(look!.line, ground(240, 240, 240), 10)).toMatchObject({ level: "error" });
    expect(contrastProblem(look!.line, ground(160, 160, 160), 10)).toMatchObject({ level: "warning" });
  });

  test("the heaviest letters do not hide the ground they stand on", () => {
    const [look] = looks(film(4, { from: 1, to: 3 }));
    const mostly = new Uint8Array(Array.from({ length: 100 }, (_, i) => (i < 85 ? [255, 255, 255] : [0, 0, 0])).flat());
    expect(contrastProblem(look!.line, mostly, 10)).toBeNull();
    expect(contrastProblem(look!.line, new Uint8Array(300).fill(255), 10)).toMatchObject({ level: "error" });
  });

  test("a line that runs onto something of its own colour is found", () => {
    const [look] = looks(film(4, { from: 1, to: 3 }));
    // 100 x 10: stripes of letters on a dark ground, and the last fifth on white.
    const row = Array.from({ length: 100 }, (_, x) => (x >= 80 || x % 4 === 0 ? [255, 255, 255] : [20, 20, 20])).flat();
    expect(contrastProblem(look!.line, new Uint8Array(Array.from({ length: 10 }, () => row).flat()), 100)).toMatchObject({ level: "error", what: expect.stringContaining("part of it") });
  });

  test("a line is judged where it stops, not along its way in", () => {
    const report = film(3, { from: 0, to: 3 });
    report.frames.slice(0, 5).forEach((f, i) => (f.texts[0]!.box = [200 - 150 * (5 - i), 600, 700 - 150 * (5 - i), 700]));
    expect(lines(report)).toMatchObject([{ from: 0.6, box: [200, 600, 700, 700] }]);
    expect(textProblems(report, safe, "error")).toEqual([]);
  });

  test("typing and counting are one line", () => {
    const typed = film(4, ...Array.from("Pay Ana back", (_, i) => ({ from: i / 10, to: i === 11 ? 4 : (i + 1) / 10, text: "Pay Ana back".slice(0, i + 1) })));
    expect(lines(typed).map((l) => l.text)).toEqual(["Pay Ana back"]);
    const counted = film(3, { from: 0, to: 0.2, text: "$ 1.200" }, { from: 0.2, to: 0.4, text: "$ 34.000" }, { from: 0.4, to: 3, text: "$ 540.000" });
    expect(lines(counted).map((l) => l.text)).toEqual(["$ 540.000"]);
  });

  test("a line that slides through where another one was does not overlap it", () => {
    const report = film(4, { from: 0, to: 4, box: [200, 600, 700, 700] }, { from: 0, to: 4, text: "Adiós", box: [200, 680, 700, 780] });
    // Both arrive from below, together.
    for (const i of [0, 1, 2]) for (const x of report.frames[i]!.texts) x.box = [x.box[0], x.box[1] + 90 - 30 * i, x.box[2], x.box[3] + 90 - 30 * i];
    expect(textProblems(report, safe, "error")).toEqual([]);
  });
});

test("what the engine finds: a missing font is an error, because its text is not drawn", () => {
  const found = engineProblems(JSON.stringify({ findings: [{ severity: "warning", message: "No match for '\"X\"' font-family.", first_seconds: 0.2 }, { severity: "warning", message: "cut off", first_seconds: 1 }] }));
  expect(found.map((p) => p.level)).toEqual(["error", "warning"]);
  expect(engineProblems("")).toMatchObject([{ level: "error" }]);
});
