/**
 * The film's own text, as the engine laid it out (`texts` of assets/stage): is it on screen long
 * enough to read, clear of what the platform draws on top, big enough, whole, apart from other text and
 * from what is behind it. Text inside the recording is part of the picture and is not judged here.
 */
import type { Safe } from "./destinations.ts";

export interface Problem {
  /** `error` stops the render from passing; `warning` is for a person to weigh. */
  level: "error" | "warning";
  what: string;
}

export type Box = [number, number, number, number];
export type Rgb = [number, number, number];

export interface Text {
  text: string;
  size: number;
  /** The letters, on the film; `turned`, the same with the text laid level. */
  box: Box;
  turned: Box;
  /** Degrees. */
  angle: number;
  shown: number;
  opacity: number;
  colors: Rgb[];
  outline: { color: Rgb; width: number } | null;
  /** Under a mask: how much of it is left is not known. */
  masked: boolean;
}

export interface TextReport {
  seconds: number;
  width: number;
  height: number;
  /** Size of the SVG the film draws. */
  canvas: [number, number];
  frames: { t: number; texts: Text[] }[];
}

/** One text from when it has fully arrived until it starts to leave. */
export interface Line {
  text: string;
  from: number;
  to: number;
  /** Pixels of the film. */
  size: number;
  /** Everywhere its letters were while it could be read. */
  box: Box;
  /** The most of it that was ever shown, for a line that is never whole, and for how long. */
  cut?: { shown: number; seconds: number };
}

/** A frame of the film, rgb24. */
export interface Still {
  width: number;
  height: number;
  data: Uint8Array;
}

/** Slower than people read subtitles (about 17 characters a second): the picture competes. */
const CHARACTERS_PER_SECOND = 15;
/** Finding the text before reading it. */
const NOTICE_SECONDS = 0.3;
/** Of the film's short side: about 10 pt on a phone. */
const SMALLEST = 0.026;
/** Large text needs 3:1 (WCAG); under 2 it is all but gone. */
const LOWEST_CONTRAST = 3;

/** Standing still and not fading: `steady`. And whole besides: `readable`, what a viewer can read. */
function settled(report: TextReport): { steady: Set<Text>; readable: Set<Text> } {
  const [steady, readable] = [new Set<Text>(), new Set<Text>()];
  const still = Math.min(report.width, report.height) * 0.02;
  report.frames.forEach((frame, i) => {
    for (const t of frame.texts) {
      if (t.opacity < 0.5) continue;
      // Against the sample before; the first one, against the next.
      const same = (n: number) => report.frames[n]?.texts.filter((o) => o.text === t.text) ?? [];
      const other = same(i - 1).length > 0 ? same(i - 1) : same(i + 1);
      const rests = (o: Text) => distance(o.box, t.box) <= still && (t.opacity >= 0.9 || Math.abs(o.opacity - t.opacity) < 0.05);
      if (other.length > 0 && !other.some(rests)) continue;
      steady.add(t);
      if (t.shown >= 0.97) readable.add(t);
    }
  });
  return { steady, readable };
}

/** Text that is being typed, or a number that counts: one line, not one per letter. */
function grew(before: Text, now: Text): boolean {
  const near = (a: number, b: number) => Math.abs(a - b) < 3;
  const [p, q] = [before.box, now.box];
  if (!near(p[3], q[3]) || !(near(p[0], q[0]) || near(p[2], q[2]) || near(p[0] + p[2], q[0] + q[2]))) return false;
  const shape = (s: string) => s.replace(/\d[\d.,\s]*/g, "0");
  return now.text.startsWith(before.text) || (/\d/.test(now.text) && shape(now.text) === shape(before.text));
}

/** The texts that settle on screen, in order. A line that never settles comes out with from = to. */
export function lines(report: TextReport): Line[] {
  const step = report.frames[1] ? report.frames[1].t - report.frames[0]!.t : 0.1;
  const { steady, readable } = settled(report);
  let open: (Line & { last: Text; cutSeconds: number; most: number })[] = [];
  const done: typeof open = [];
  for (const frame of report.frames) {
    const free = new Set(open);
    const next: typeof open = [];
    const continues = (t: Text, fits: (l: (typeof open)[number]) => boolean) => {
      const line = [...free].filter(fits).sort((a, b) => distance(a.last.box, t.box) - distance(b.last.box, t.box))[0];
      if (line) free.delete(line);
      return line;
    };
    // The same words twice are two lines: each goes on from the nearest.
    const known = frame.texts.map((t) => continues(t, (l) => l.text === t.text));
    frame.texts.forEach((t, i) => {
      const line = known[i] ?? continues(t, (l) => grew(l.last, t)) ?? { text: t.text, from: frame.t, to: frame.t, size: t.size, box: t.box, last: t, cutSeconds: 0, most: 0 };
      line.last = t;
      line.text = t.text;
      if (readable.has(t)) {
        if (line.to <= line.from) Object.assign(line, { from: frame.t, box: t.box, size: t.size });
        else line.box = [Math.min(line.box[0], t.box[0]), Math.min(line.box[1], t.box[1]), Math.max(line.box[2], t.box[2]), Math.max(line.box[3], t.box[3])];
        line.to = frame.t + step;
      } else if (steady.has(t) && t.shown > 0.2) {
        line.cutSeconds += step;
        line.most = Math.max(line.most, t.shown);
      }
      next.push(line);
    });
    done.push(...free);
    open = next;
  }
  return [...done, ...open]
    .map(({ text, from, to, size, box, cutSeconds, most }): Line => ({
      text, from: round(from), to: round(to), size: Math.round(size), box: box.map(Math.round) as Box,
      ...(to <= from && cutSeconds > 0 ? { cut: { shown: round(most), seconds: round(cutSeconds) } } : {}),
    }))
    .sort((a, b) => a.from - b.from || a.box[1] - b.box[1]);
}

/** `all` are the lines to judge: `lines(report)`, less the ones a still shows to be covered. */
export function textProblems(report: TextReport, all: Line[], safe: Safe, safeLevel: Problem["level"]): Problem[] {
  const read = all.filter((l) => l.to > l.from);
  const out: Problem[] = all.filter((l) => l.to <= l.from).map((l) =>
    l.cut && l.cut.seconds >= 0.5
      ? { level: "error", what: `"${l.text}" (${l.from} s) is cut off: only ${Math.round(l.cut.shown * 100)} % of it shows, for ${l.cut.seconds} s` }
      : { level: "warning", what: `"${l.text}" (${l.from} s) never stays whole and still` },
  );

  for (const l of read) {
    const [x0, y0, x1, y1] = l.box;
    const right = report.width - (safe.rail && y1 > safe.rail.y ? safe.rail.right : safe.right);
    const over = [
      y0 < safe.top && `${Math.ceil(safe.top - y0)} px too high`,
      y1 > report.height - safe.bottom && `${Math.ceil(y1 - report.height + safe.bottom)} px too low`,
      x0 < safe.left && `${Math.ceil(safe.left - x0)} px too far left`,
      x1 > right && `${Math.ceil(x1 - right)} px too far right`,
    ].filter(Boolean);
    if (over.length > 0) out.push({ level: safeLevel, what: `"${l.text}" (${l.from} s) is where the platform or the edge covers it: ${over.join(", ")}` });
    const smallest = Math.ceil(Math.min(report.width, report.height) * SMALLEST);
    if (l.size < smallest) out.push({ level: "warning", what: `"${l.text}" is ${l.size} px tall: under ${smallest} it is hard to read on a phone` });
  }

  // Lines that arrive together are read together.
  const grouped = new Set<Line>();
  for (const l of read) {
    if (grouped.has(l)) continue;
    const group = read.filter((o) => !grouped.has(o) && Math.abs(o.from - l.from) <= 0.7 && Math.min(o.to, l.to) > Math.max(o.from, l.from));
    for (const o of group) grouped.add(o);
    // A title set letter by letter is one word.
    const word = group.length > 1 && group.every((o) => o.text.length === 1);
    if (word) group.sort((a, b) => a.box[0] - b.box[0]);
    const text = group.map((o) => o.text).join(word ? "" : " / ");
    const there = Math.max(...group.map((o) => o.to)) - Math.min(...group.map((o) => o.from));
    const need = NOTICE_SECONDS + text.replace(/[\s/]+/g, "").length / CHARACTERS_PER_SECOND;
    if (there < need - 0.05) out.push({ level: "warning", what: `"${text}" stays ${round(there)} s; reading it takes about ${round(need)}` });
  }
  return out;
}

/** Pairs of texts whose letters cross for two samples or more, and when: a still says if both are seen. */
export function crossings(report: TextReport): { a: Text; b: Text; t: number }[] {
  const { readable } = settled(report);
  const found = new Map<string, { a: Text; b: Text; t: number; frames: number }>();
  for (const frame of report.frames) {
    const there = frame.texts.filter((t) => readable.has(t) && !t.masked);
    for (const [i, a] of there.entries()) {
      for (const b of there.slice(i + 1)) {
        // A shadow is the same text; two letters side by side touch and do not cross.
        if (a.text === b.text || !cross(a, b)) continue;
        const key = `${a.text}|${b.text}`;
        const seen = found.get(key);
        found.set(key, { a, b, t: frame.t, frames: (seen?.frames ?? 0) + 1 });
      }
    }
  }
  return [...found.values()].filter((f) => f.frames > 1).map(({ a, b, t }) => ({ a, b, t }));
}

function cross(a: Text, b: Text): boolean {
  // Tilted alike, they are compared laid level.
  const [p, q] = Math.abs(a.angle - b.angle) < 1 ? [a.turned, b.turned] : [a.box, b.box];
  const share = (lo: 0 | 1) => {
    const hi = (lo + 2) as 2 | 3;
    return (Math.min(p[hi], q[hi]) - Math.max(p[lo], q[lo])) / Math.min(p[hi] - p[lo], q[hi] - q[lo]);
  };
  // A tenth of a long line can be a whole word: across, count the height of the letters.
  const across = Math.min(p[2], q[2]) - Math.max(p[0], q[0]);
  return share(1) > 0.15 && (share(0) > 0.25 || across > Math.min(p[3] - p[1], q[3] - q[1]) * 0.6);
}

/** Where to look at each line: as it settles, in the middle, and before it leaves, where it was then. */
export function looks(report: TextReport, all: Line[]): { line: Line; t: number; text: Text }[] {
  const { readable } = settled(report);
  return all.flatMap((line) => {
    if (line.to <= line.from) return [];
    const inside = (t: Text) => t.text === line.text && readable.has(t) && t.box[0] >= line.box[0] - 1 && t.box[1] >= line.box[1] - 1 && t.box[2] <= line.box[2] + 1 && t.box[3] <= line.box[3] + 1;
    const there = report.frames.filter((f) => f.t >= line.from - 0.01 && f.t < line.to && f.texts.some(inside));
    const picked = new Set([there[0], there[Math.floor(there.length / 2)], there.at(-1)]);
    return [...picked].flatMap((f) => (f ? [{ line, t: f.t, text: f.texts.find(inside)! }] : []));
  });
}

/**
 * A text on a still of the film. `hidden`: something drawn later covers it. `contrast`: the lowest of its
 * colours against what is behind it, or behind the worst piece of it. Null when it cannot be told.
 * `edge`: where along it the ground changes for another one, such as the phone passing under it.
 * `over`: another text that crosses it, whose letters are not to be taken for its own.
 */
export function seen(text: Text, still: Still, over?: Box): { hidden: boolean; contrast: number; part: number | null; edge?: number } | null {
  if (text.colors.length === 0) return null;
  const clamp = (n: number, most: number) => Math.min(Math.max(Math.round(n), 0), most);
  const [x0, x1] = [clamp(text.box[0], still.width), clamp(text.box[2], still.width)];
  const [y0, y1] = [clamp(text.box[1], still.height), clamp(text.box[3], still.height)];
  const room = Math.max(3, Math.round((text.box[3] - text.box[1]) * 0.33));
  if (x1 - x0 < 3 || y1 - y0 < 3) return null;
  const pixel = (x: number, y: number): Rgb => {
    const i = (y * still.width + x) * 3;
    return [still.data[i]!, still.data[i + 1]!, still.data[i + 2]!];
  };
  const tilted = Math.abs(text.angle) > 3;
  /** What is behind the letters between two columns: the strips just over and under them. */
  const ground = (from: number, to: number): Rgb | null => {
    const around: Rgb[] = [];
    const rows = tilted ? [[y0, y1]] : [[Math.max(0, y0 - room), y0], [y1, Math.min(still.height, y1 + room)]];
    for (const [top, end] of rows) for (let y = top!; y < end!; y++) for (let x = from; x < to; x++) around.push(pixel(x, y));
    // Tilted, the letters are among the pixels: leave their colours out.
    const free = tilted ? around.filter((p) => text.colors.every((c) => far(p, c) > 40)) : around;
    if (free.length < around.length * 0.05 || free.length === 0) return tilted ? text.colors[0]! : null;
    return free.sort((a, b) => luminance(a) - luminance(b))[Math.floor(free.length / 2)]!;
  };
  const drawn = (c: Rgb, behind: Rgb): Rgb => c.map((v, i) => v * Math.min(1, text.opacity) + behind[i]! * (1 - Math.min(1, text.opacity))) as Rgb;
  const lowest = (behind: Rgb) => Math.min(...text.colors.map((c) => ratio(drawn(c, behind), behind)));

  const behind = ground(x0, x1);
  if (!behind) return null;
  // A thick outline is what the letters are read against.
  const outlined = text.outline && text.outline.width >= text.size * 0.04 ? text.outline.color : null;
  const contrast = outlined ? Math.min(...text.colors.map((c) => ratio(c, outlined))) : lowest(behind);
  // The other text's accents and descenders stick out of its box.
  if (over) over = [over[0], over[1] - (over[3] - over[1]) * 0.35, over[2], over[3] + (over[3] - over[1]) * 0.35];
  const letters: Rgb[] = [];
  for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) if (!over || x < over[0] || x > over[2] || y < over[1] || y > over[3]) letters.push(pixel(x, y));
  if (letters.length < 20) return { hidden: false, contrast, part: null };
  // A letter is nearer its own colour than the ground's: white on cream is there, if badly.
  const own = letters.filter((p) => text.colors.some((c) => far(p, drawn(c, behind)) < Math.min(60, far(drawn(c, behind), behind) / 2 + 0.1))).length / letters.length;
  if (own < 0.015) return { hidden: true, contrast, part: null };
  if (contrast < LOWEST_CONTRAST || outlined || tilted) return { hidden: false, contrast, part: null };
  // Piece by piece: a line may run onto something of its own colour.
  const piece = Math.max(8, y1 - y0);
  let edge: number | undefined;
  for (let from = x0; from + piece <= x1; from += Math.max(4, Math.floor(piece / 2))) {
    const local = ground(from, from + piece);
    if (local && lowest(local) < 2) return { hidden: false, contrast: lowest(local), part: (from - x0) / (x1 - x0) };
    if (local && edge === undefined && far(local, behind) > 90) edge = (from - x0) / (x1 - x0);
  }
  if (edge !== undefined) return { hidden: false, contrast, part: null, edge };
  return { hidden: false, contrast, part: null };
}

export function contrastProblem(line: Line, look: { contrast: number; part: number | null; edge?: number }): Problem | null {
  if (look.contrast >= LOWEST_CONTRAST && look.edge !== undefined) return { level: "warning", what: `"${line.text}" (${line.from} s) lies half on one thing and half on another (from ${Math.round(look.edge * 100)} % of its width): is the phone under it?` };
  if (look.contrast >= LOWEST_CONTRAST) return null;
  const where = look.part === null ? "it" : `part of it (from ${Math.round(look.part * 100)} % of its width)`;
  return { level: look.contrast < 2 ? "error" : "warning", what: `"${line.text}" (${line.from} s) is hard to tell from what is behind ${where}: contrast ${round(look.contrast)}, and it needs ${LOWEST_CONTRAST}` };
}

function luminance(c: Rgb): number {
  const [r, g, b] = c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a: Rgb, b: Rgb): number {
  const [l, m] = [luminance(a), luminance(b)];
  return (Math.max(l, m) + 0.05) / (Math.min(l, m) + 0.05);
}

function far(a: Rgb, b: Rgb): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function distance(a: Box, b: Box): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

/** What `inspect --json` of the engine found, as problems. A text without its font is not drawn at all. */
export function engineProblems(json: string, fonts: string[] = []): Problem[] {
  type Finding = { severity: string; message: string; first_seconds: number };
  let findings: Finding[];
  try {
    findings = (JSON.parse(json) as { findings: Finding[] }).findings;
  } catch {
    return [{ level: "error", what: `the engine could not inspect the film: ${json.trim().slice(0, 300) || "no output"}` }];
  }
  // Text at the edge is judged here, with how long it stays there.
  return findings.filter((f) => !/^text ".*" is (cut off by|outside) the canvas/s.test(f.message)).map(({ severity, message, first_seconds }) =>
    message.startsWith("No match for")
      ? { level: "error", what: `${message} Its text is missing from the film (from ${round(first_seconds)} s): copy the font's .ttf or .otf into media/, and use the family name inside it. media/ has: ${fonts.join(", ") || "no fonts"}` }
      : { level: severity === "error" ? "error" : "warning", what: `${message} (${round(first_seconds)} s)` },
  );
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}
