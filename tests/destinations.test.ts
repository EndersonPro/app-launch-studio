import { describe, expect, test } from "bun:test";
import { type Delivered, DESTINATIONS, deliveryProblems, filmSize, isDestination, lengthProblems, parseDelivered, pictureProblems, sizeProblems, storeCues, storeSourceProblems } from "../skills/app-launch-studio/scripts/lib/destinations.ts";
import { familyOf } from "../skills/app-launch-studio/scripts/lib/fonts.ts";
import { type Box, contrastProblem, crossings, engineProblems, lines, type Rgb, seen, type Still, type Text, textProblems, type TextReport } from "../skills/app-launch-studio/scripts/lib/texts.ts";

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
      [{ fps: 60 }, "60 fps"],
      [{ bytes: 600e6 }, "600 MB"],
      [{ audio: null }, "stereo AAC"],
      [{ video: { ...good.video, level: 52 } }, "High 4.0"],
    ];
    for (const [change, text] of bad) {
      const found = deliveryProblems("app-store", { ...good, ...change });
      expect(found.some((p) => p.level === "error" && p.what.includes(text))).toBe(true);
    }
    for (const seconds of [12.3, 31]) expect(lengthProblems("app-store", seconds)).toMatchObject([{ level: "error", what: expect.stringContaining("15 to 30") }]);
    expect(lengthProblems("app-store", 30)).toEqual([]);
    // Elsewhere a short film is a choice.
    expect(lengthProblems("social", 5)).toMatchObject([{ level: "warning" }]);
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

  test("a film turned on its side with its sizes still upright is found", () => {
    const web = { width: 1920, height: 1080 };
    const at = (line: string) => sizeProblems(web, { ...web, canvas: [1920, 1080] }, [line]).length;
    expect(["camera.project(p, 1080., 1920.)", '<rect width="1080" height="1920" />', "<rect width={1080} />"].map(at)).toEqual([1, 1, 1]);
    expect(["camera.project(p, 1920., 1080.)", '<rect width="1920" height="1080" />'].map(at)).toEqual([0, 0]);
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
  type Spec = Partial<Text> & { from: number; to: number };
  /** Texts from `from` to `to`; before and after there is none. */
  const film = (seconds: number, ...texts: Spec[]): TextReport => ({
    seconds, width: 1080, height: 1920, canvas: [1080, 1920],
    frames: Array.from({ length: Math.round(seconds * 10) }, (_, i) => i / 10).map((t) => ({
      t,
      texts: texts.filter((x) => t >= x.from - 1e-6 && t < x.to - 1e-6).map(({ from: _f, to: _t, ...x }) => {
        const box = x.box ?? [200, 620, 700, 680];
        return { text: "Hola", size: 90, box, turned: box, angle: 0, shown: 1, opacity: 1, colors: [[255, 255, 255]], outline: null, masked: false, ...x } as Text;
      }),
    })),
  });
  const { safe } = DESTINATIONS.ad;
  const judge = (report: TextReport) => textProblems(report, lines(report), safe, "error");

  test("a line runs from when it is whole to when it starts to leave", () => {
    const report = film(4, { from: 1, to: 3 });
    // It slides in for 0.2 s.
    for (const i of [10, 11]) report.frames[i]!.texts[0]!.shown = 0.4;
    expect(lines(report)).toEqual([{ text: "Hola", from: 1.2, to: 3, size: 90, box: [200, 620, 700, 680] }]);
    expect(judge(report)).toEqual([]);
  });

  test("text the platform covers is found on each side, and lower down on the right", () => {
    const at = (box: Box) => whats(judge(film(4, { from: 0, to: 4, box })));
    expect(at([200, 100, 700, 200])).toContain("188 px too high");
    expect(at([200, 1300, 700, 1400])).toContain("too low");
    expect(at([80, 600, 700, 700])).toContain("40 px too far left");
    expect(at([200, 600, 900, 700])).toBe("");
    expect(at([200, 900, 900, 1000])).toContain("120 px too far right");
  });

  test("lines that arrive together need the time of all of them; letters make a word", () => {
    const one = { from: 0, to: 1.6, text: "Descárgala ya" };
    expect(judge(film(4, one))).toEqual([]);
    const two = whats(judge(film(4, one, { from: 0.2, to: 1.6, text: "en el App Store hoy", box: [200, 720, 700, 800] })));
    expect(two).toContain('"Descárgala ya / en el App Store hoy" stays 1.6 s');
    const letters = Array.from("DESCARGALA", (text, i): Spec => ({ from: i / 20, to: 0.8, text, box: [200 + i * 60, 620, 255 + i * 60, 680] }));
    expect(whats(judge(film(2, ...letters)))).toContain('"DESCARGALA" stays');
  });

  test("small, cut and faint text", () => {
    expect(whats(judge(film(4, { from: 0, to: 4, size: 20 })))).toContain("20 px tall");
    expect(judge(film(4, { from: 0, to: 4, shown: 0.6 }))).toMatchObject([{ level: "error", what: expect.stringContaining("only 60 % of it shows") }]);
    // Half opaque all along is a choice, and is judged like the rest; a fade is not yet a text.
    expect(judge(film(4, { from: 0, to: 4, opacity: 0.7, box: [200, 1700, 700, 1760] }))).toMatchObject([{ level: "error" }]);
    const fading = film(1, { from: 0, to: 1 });
    fading.frames.forEach((f, i) => (f.texts[0]!.opacity = i / 11));
    expect(judge(fading)).toMatchObject([{ level: "warning" }]);
  });

  test("a line is judged where it stops, not along its way in", () => {
    const report = film(3, { from: 0, to: 3 });
    report.frames.slice(0, 5).forEach((f, i) => (f.texts[0]!.box = [200 - 150 * (5 - i), 620, 700 - 150 * (5 - i), 680]));
    expect(lines(report)).toMatchObject([{ from: 0.6, box: [200, 620, 700, 680] }]);
    expect(judge(report)).toEqual([]);
  });

  test("typing and counting are one line, also when centred", () => {
    const typed = film(4, ...Array.from("Pay Ana back", (_, i): Spec => ({ from: i / 10, to: i === 11 ? 4 : (i + 1) / 10, text: "Pay Ana back".slice(0, i + 1) })));
    expect(lines(typed).map((l) => l.text)).toEqual(["Pay Ana back"]);
    const wide = (w: number): Box => [540 - w, 620, 540 + w, 680];
    const counted = film(3, { from: 0, to: 0.2, text: "$ 1.200", box: wide(90) }, { from: 0.2, to: 0.4, text: "$ 34.000", box: wide(120) }, { from: 0.4, to: 3, text: "$ 540.000", box: wide(150) });
    expect(lines(counted).map((l) => l.text)).toEqual(["$ 540.000"]);
  });

  test("the same words in two places are two lines", () => {
    const report = film(4, { from: 0, to: 2, box: [380, 500, 780, 560] }, { from: 0, to: 4, box: [130, 1100, 530, 1160] });
    expect(lines(report).map((l) => l.box)).toEqual([[380, 500, 780, 560], [130, 1100, 530, 1160]]);
    expect(judge(report)).toEqual([]);
  });

  test("letters that cross are found; close lines, neighbours, shadows and tilted lines are not", () => {
    const pair = (a: Partial<Text>, b: Partial<Text>) => crossings(film(2, { from: 0, to: 2, text: "Una", ...a }, { from: 0, to: 2, text: "Dos", ...b })).length;
    expect(pair({}, { box: [300, 640, 800, 700] })).toBe(1);
    expect(pair({}, { box: [200, 676, 700, 736] })).toBe(0);
    expect(pair({ text: "T", box: [200, 620, 282, 680] }, { text: "o", box: [278, 620, 340, 680] })).toBe(0);
    expect(pair({ text: "Dos" }, { box: [204, 624, 704, 684] })).toBe(0);
    // Boxes of tilted lines overlap; the lines do not.
    expect(pair({ angle: -8, box: [200, 500, 800, 640], turned: [100, 600, 700, 650] }, { angle: -8, box: [210, 600, 810, 740], turned: [100, 700, 700, 750] })).toBe(0);
    // A line that slides through where another one was.
    const report = film(4, { from: 0, to: 4 }, { from: 0, to: 4, text: "Adiós", box: [200, 700, 700, 760] });
    for (const i of [0, 1, 2]) for (const x of report.frames[i]!.texts) x.box = x.turned = [x.box[0], x.box[1] + 90 - 30 * i, x.box[2], x.box[3] + 90 - 30 * i];
    expect(crossings(report)).toEqual([]);
  });

  describe("on a still of the film", () => {
    const [w, h] = [400, 100];
    /** Letters are stripes in the box 40,40-360,60, on `ground`. */
    const still = (ground: (x: number) => Rgb, letters: Rgb | null, stripe = 4): Still => {
      const data = new Uint8Array(w * h * 3);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const isLetter = letters && y >= 40 && y < 60 && x >= 40 && x < 360 && x % 8 < stripe;
        data.set(isLetter ? letters : ground(x), (y * w + x) * 3);
      }
      return { width: w, height: h, data };
    };
    const text = (more: Partial<Text> = {}) => film(1, { from: 0, to: 1, size: 28, box: [40, 40, 360, 60], ...more }).frames[0]!.texts[0]!;
    const white: Rgb = [255, 255, 255];
    const night = (): Rgb => [20, 24, 40];

    test("contrast is with what is behind, whatever the weight of the letters", () => {
      expect(seen(text(), still(night, white))!.contrast).toBeGreaterThan(10);
      expect(seen(text(), still(night, white, 7))!.contrast).toBeGreaterThan(10);
      expect(seen(text(), still(() => [240, 240, 240], white))).toMatchObject({ hidden: false, contrast: expect.closeTo(1.14, 1) });
    });

    test("a line that runs onto its own colour, and a second colour that is lost", () => {
      expect(seen(text(), still((x) => (x > 290 ? white : night()), white))!.part).toBeGreaterThan(0.6);
      expect(seen(text({ colors: [white, night()] }), still(night, white))!.contrast).toBeCloseTo(1, 1);
    });

    test("the phone passing under part of a line is pointed out", () => {
      const look = seen(text(), still((x) => (x > 250 ? [150, 90, 20] : night()), white))!;
      expect(look.edge).toBeGreaterThan(0.5);
      expect(contrastProblem({ text: "Hola", from: 1, to: 3, size: 28, box: [0, 0, 1, 1] }, look)).toMatchObject({ level: "warning", what: expect.stringContaining("phone") });
      expect(seen(text(), still(night, white))!.edge).toBeUndefined();
    });

    test("an outline is what the letters are read against", () => {
      const outline = { color: [0, 0, 0] as Rgb, width: 8 };
      expect(seen(text({ outline }), still(() => [230, 230, 230], white))!.contrast).toBeGreaterThan(20);
    });

    test("text under a later drawing is hidden; half opaque text is not", () => {
      expect(seen(text(), still(night, null))).toMatchObject({ hidden: true });
      expect(seen(text({ opacity: 0.5 }), still(night, [138, 140, 148]))).toMatchObject({ hidden: false });
      expect(seen(text({ colors: [] }), still(night, white))).toBeNull();
      // Only the other text's letters are left in the picture.
      const other = still((x) => (x > 200 ? night() : x % 8 < 4 ? white : night()), null);
      expect(seen(text(), other)).toMatchObject({ hidden: false });
      expect(seen(text(), other, [40, 40, 210, 60])).toMatchObject({ hidden: true });
    });

    test("the problem says how bad and where", () => {
      const line = lines(film(4, { from: 1, to: 3 }))[0]!;
      expect(contrastProblem(line, { contrast: 12, part: null })).toBeNull();
      expect(contrastProblem(line, { contrast: 2.5, part: null })).toMatchObject({ level: "warning" });
      expect(contrastProblem(line, { contrast: 1.2, part: 0.8 })).toMatchObject({ level: "error", what: expect.stringContaining("from 80 %") });
    });
  });
});

describe("the pace of a store preview", () => {
  const take = (end: number, ...at: number[]) => ({ frames: [0, end], marks: Object.fromEntries(at.map((t, i) => [`change${i + 1}`, t])) });

  test("a short recording waits on each change until it lasts 15 s", () => {
    const { cues, seconds, note } = storeCues(take(12, 0.03, 2.4, 4.8, 7.2, 9.6));
    expect(note).toContain("wait on each picture");
    expect(seconds).toBeGreaterThanOrEqual(15);
    expect(cues.map((c) => c[1])).toEqual(["0", "change2", "change3", "change4", "change5"]);
    for (const [i, c] of cues.entries()) expect((cues[i + 1]?.[0] ?? 0) - c[0]).toBeLessThanOrEqual(3);
  });

  test("a long enough one plays as it is; one that cannot fit says so", () => {
    expect(storeCues(take(20, 5, 12))).toEqual({ cues: [[0, "0"], [5, "change1"], [12, "change2"]], seconds: 20 });
    expect(storeCues(take(6, 3)).note).toContain("ask for a longer recording");
    expect(storeCues(take(50, 3)).note).toContain("30 at most");
  });
});

test("what the engine finds: a missing font is an error, because its text is not drawn", () => {
  const found = engineProblems(JSON.stringify({ findings: [{ severity: "warning", message: "No match for '\"X\"' font-family.", first_seconds: 0.2 }, { severity: "warning", message: "cut off", first_seconds: 1 }] }));
  expect(found.map((p) => p.level)).toEqual(["error", "warning"]);
  expect(engineProblems("")).toMatchObject([{ level: "error" }]);
});

test("a font answers to the family inside it, not to its file's name", () => {
  const name = (id: number, text: string, offset: number) => {
    const r = Buffer.alloc(12);
    [3, 1, 0x409, id, text.length * 2, offset].forEach((v, i) => r.writeUInt16BE(v, i * 2));
    return r;
  };
  const strings = Buffer.from("Orbit SansOrbit", "utf16le").swap16();
  const table = Buffer.concat([Buffer.from([0, 0, 0, 2, 0, 30]), name(1, "Orbit Sans", 0), name(16, "Orbit", 20), strings]);
  const head = Buffer.alloc(28);
  head.writeUInt16BE(1, 4);
  head.write("name", 12, "latin1");
  head.writeUInt32BE(28, 20);
  expect(familyOf(Buffer.concat([head, table]))).toBe("Orbit");
  expect(familyOf(Buffer.from("not a font"))).toBeNull();
});
