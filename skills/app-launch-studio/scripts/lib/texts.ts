/**
 * The film's own text, as the engine laid it out (`texts` of assets/stage): is it on screen long
 * enough to read, clear of what the platform draws on top, big enough, and not over other text.
 * Text inside the recording is part of the picture and is not judged here.
 */
import type { Safe } from "./destinations.ts";

export interface Problem {
  /** `error` stops the render from passing; `warning` is for a person to weigh. */
  level: "error" | "warning";
  what: string;
}

type Box = [number, number, number, number];
type Rgb = [number, number, number];

export interface TextReport {
  seconds: number;
  width: number;
  height: number;
  /** Size of the SVG the film draws. */
  canvas: [number, number];
  frames: { t: number; texts: { text: string; size: number; box: Box; shown: number; opacity: number; color: Rgb | null }[] }[];
}

/** One text from when it has fully arrived until it starts to leave. */
export interface Line {
  text: string;
  from: number;
  to: number;
  /** Pixels of the film. */
  size: number;
  /** Everywhere it was while it could be read. */
  box: Box;
  color: Rgb | null;
}

/** Slower than people read subtitles (about 17 characters a second): the picture competes. */
const CHARACTERS_PER_SECOND = 15;
/** Finding the text before reading it. */
const NOTICE_SECONDS = 0.3;
/** Of the film's short side: about 10 pt on a phone. */
const SMALLEST = 0.026;

type Text = TextReport["frames"][number]["texts"][number];

/** Whole, opaque and standing still: what a viewer can read. */
function readable(report: TextReport): Set<Text> {
  const out = new Set<Text>();
  const still = Math.min(report.width, report.height) * 0.02;
  report.frames.forEach((frame, i) => {
    for (const t of frame.texts) {
      if (t.shown < 0.97 || t.opacity < 0.9) continue;
      // Against the sample before; the first one, against the next.
      const same = (n: number) => report.frames[n]?.texts.filter((o) => o.text === t.text) ?? [];
      const other = same(i - 1).length > 0 ? same(i - 1) : same(i + 1);
      if (other.length === 0 || other.some((o) => Math.hypot(o.box[0] - t.box[0], o.box[1] - t.box[1]) <= still)) out.add(t);
    }
  });
  return out;
}

/** Text that is being typed, or a number that counts: one line, not one per letter. */
function grew(before: Line, now: Text): boolean {
  const stays = Math.abs(before.box[1] - now.box[1]) < 3 && Math.abs(before.box[0] - now.box[0]) < 3;
  const shape = (s: string) => s.replace(/\d[\d.,\s]*/g, "0");
  return stays && (now.text.startsWith(before.text) || (/\d/.test(now.text) && shape(now.text) === shape(before.text)));
}

/** The texts that settle on screen, in order. A line that never settles comes out with from = to. */
export function lines(report: TextReport): Line[] {
  const step = report.frames[1] ? report.frames[1].t - report.frames[0]!.t : 0.1;
  const open = new Map<string, Line & { last: number }>();
  const done: Line[] = [];
  const read = readable(report);
  const close = (key: string) => {
    const line = open.get(key);
    if (line) done.push({ text: line.text, from: round(line.from), to: round(line.to), size: Math.round(line.size), box: line.box.map(Math.round) as Box, color: line.color });
    open.delete(key);
  };
  for (const frame of report.frames) {
    const seen = new Map<string, number>();
    for (const t of frame.texts) {
      // The same words twice in a frame are two lines (or a shadow of the first).
      const n = (seen.get(t.text) ?? 0) + 1;
      seen.set(t.text, n);
      const key = `${n}|${t.text}`;
      let line = open.get(key);
      if (!line) {
        const typed = [...open].find(([k, l]) => l.last < frame.t && !frame.texts.some((o) => o.text === l.text) && k.startsWith(`${n}|`) && grew(l, t));
        if (typed) {
          open.delete(typed[0]);
          line = { ...typed[1], text: t.text };
          open.set(key, line);
        }
      }
      if (!line) {
        open.set(key, { text: t.text, from: frame.t, to: read.has(t) ? frame.t + step : frame.t, size: t.size, box: t.box, color: t.color, last: frame.t });
        continue;
      }
      line.last = frame.t;
      if (!read.has(t)) continue;
      if (line.to <= line.from) {
        Object.assign(line, { from: frame.t, box: t.box, size: t.size, color: t.color });
      } else {
        line.box = [Math.min(line.box[0], t.box[0]), Math.min(line.box[1], t.box[1]), Math.max(line.box[2], t.box[2]), Math.max(line.box[3], t.box[3])];
      }
      line.to = frame.t + step;
    }
    for (const [key, line] of [...open]) if (line.last < frame.t) close(key);
  }
  for (const key of [...open.keys()]) close(key);
  return done.sort((a, b) => a.from - b.from || a.box[1] - b.box[1]);
}

export function textProblems(report: TextReport, safe: Safe, safeLevel: Problem["level"]): Problem[] {
  const all = lines(report);
  const settled = all.filter((l) => l.to > l.from);
  const out: Problem[] = all.filter((l) => l.to <= l.from).map((l) => ({ level: "warning", what: `"${l.text}" (${l.from} s) never stays whole and opaque` }));

  for (const l of settled) {
    // Lines carry room for accents and descenders: judge where the letters are.
    const [x0, y0, x1, y1] = letters(l.box);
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
  for (const l of settled) {
    if (grouped.has(l)) continue;
    const group = settled.filter((o) => !grouped.has(o) && Math.abs(o.from - l.from) <= 0.7 && Math.min(o.to, l.to) > Math.max(o.from, l.from));
    for (const o of group) grouped.add(o);
    const text = group.map((o) => o.text).join(" / ");
    const there = Math.max(...group.map((o) => o.to)) - Math.min(...group.map((o) => o.from));
    const need = NOTICE_SECONDS + text.replace(/\s+/g, "").length / CHARACTERS_PER_SECOND;
    if (there < need - 0.05) out.push({ level: "warning", what: `"${text}" stays ${round(there)} s; reading it takes about ${round(need)}` });
  }

  // Frame by frame: two lines that slide in together only seem to cross when their paths are added up.
  const read = readable(report);
  const crossed = new Map<string, { from: number; frames: number }>();
  for (const frame of report.frames) {
    const there = frame.texts.filter((t) => read.has(t));
    for (const [i, a] of there.entries()) {
      for (const b of there.slice(i + 1)) {
        const [p, q] = [letters(a.box), letters(b.box)];
        if (a.text === b.text || Math.min(p[2], q[2]) <= Math.max(p[0], q[0]) || Math.min(p[3], q[3]) <= Math.max(p[1], q[1])) continue;
        const key = `"${a.text}" and "${b.text}"`;
        const seen = crossed.get(key) ?? { from: frame.t, frames: 0 };
        crossed.set(key, { ...seen, frames: seen.frames + 1 });
      }
    }
  }
  for (const [pair, { from, frames }] of crossed) if (frames > 1) out.push({ level: "error", what: `${pair} overlap at ${round(from)} s` });
  return out;
}

/** Large text needs 3:1 (WCAG); under 2 it is all but gone. */
const LOWEST_CONTRAST = 3;

/** Where to look at each line: the middle of its time, where it was then. */
export function looks(report: TextReport): { line: Line; t: number; box: Box }[] {
  const read = readable(report);
  return lines(report).flatMap((line) => {
    if (line.to <= line.from || !line.color) return [];
    const middle = (line.from + line.to) / 2;
    const near = report.frames.filter((f) => f.texts.some((t) => t.text === line.text && read.has(t))).sort((a, b) => Math.abs(a.t - middle) - Math.abs(b.t - middle))[0];
    const there = near?.texts.find((t) => t.text === line.text && read.has(t));
    return near && there ? [{ line, t: near.t, box: letters(there.box) }] : [];
  });
}

/**
 * `pixels` is the picture (rgb24, `width` across) where the letters are. What is not their colour is the
 * ground. Judged whole and then piece by piece: a line may run onto something of its own colour.
 */
export function contrastProblem(line: Line, pixels: Uint8Array, width: number): Problem | null {
  const height = Math.floor(pixels.length / 3 / width);
  if (!line.color || height < 1) return null;
  const own = luminance(line.color);
  const ratios = Float32Array.from({ length: width * height }, (_, i) => {
    const l = luminance([pixels[i * 3]!, pixels[i * 3 + 1]!, pixels[i * 3 + 2]!]);
    return (Math.max(l, own) + 0.05) / (Math.min(l, own) + 0.05);
  });
  const between = (from: number, to: number): number => {
    const all = ratios.filter((_, i) => i % width >= from && i % width < to);
    // The heaviest letters leave a tenth of their box free: with less, the ground is their colour.
    const ground = all.filter((r) => r > 1.15).sort();
    return ground.length < all.length * 0.05 ? 1 : ground[Math.floor(ground.length / 2)]!;
  };
  const say = (ratio: number, where: string): Problem => ({ level: ratio < 2 ? "error" : "warning", what: `"${line.text}" (${line.from} s) is hard to tell from what is behind ${where}: contrast ${round(ratio)}, and it needs ${LOWEST_CONTRAST}` });
  const whole = between(0, width);
  if (whole < LOWEST_CONTRAST) return say(whole, "it");
  // Wide enough to hold more than one stroke of a letter.
  const piece = Math.max(8, Math.round(height * 0.8));
  for (let from = 0; from + piece <= width; from += Math.max(4, Math.floor(piece / 2))) {
    const ratio = between(from, from + piece);
    if (ratio < 2) return say(ratio, `part of it (from ${Math.round((from / width) * 100)} % of its width)`);
  }
  return null;
}

function luminance(c: Rgb): number {
  const [r, g, b] = c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** What `inspect --json` of the engine found, as problems. A text without its font is not drawn at all. */
export function engineProblems(json: string): Problem[] {
  type Finding = { severity: string; message: string; first_seconds: number };
  let findings: Finding[];
  try {
    findings = (JSON.parse(json) as { findings: Finding[] }).findings;
  } catch {
    return [{ level: "error", what: `the engine could not inspect the film: ${json.trim().slice(0, 300) || "no output"}` }];
  }
  return findings.map(({ severity, message, first_seconds }) =>
    message.startsWith("No match for")
      ? { level: "error", what: `${message} Its text is missing from the film (from ${round(first_seconds)} s): copy the font's .ttf or .otf into media/, and use the family name inside it` }
      : { level: severity === "error" ? "error" : "warning", what: `${message} (${round(first_seconds)} s)` },
  );
}

function letters([x0, y0, x1, y1]: Box): Box {
  const h = y1 - y0;
  return [x0, y0 + h * 0.2, x1, y1 - h * 0.2];
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}
