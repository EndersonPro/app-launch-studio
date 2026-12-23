/**
 * Creative concepts: `productions/<id>/concepts.yaml`.
 *
 * Each concept has a `style` block (narrative structure, palette, typography, rhythm,
 * composition, device treatment, motion, beats). Approval is bound to a hash of that block
 * only. Copy, music and the CTA live outside it, so editing them keeps the approval and the
 * captures.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { AppConfig } from "./config.ts";
import { type Issue, type Spec, validate } from "./schema.ts";
import { MOMENT_PATTERN, type MomentRef, markName } from "./marks.ts";
import { SFX_KINDS, type SfxCue } from "./sfx.ts";

export const STRUCTURES = ["hook-demo-cta", "problem-solution", "product-reveal", "benefit-proof-cta", "feature-first"] as const;
export const RHYTHMS = ["calm", "measured", "brisk"] as const;
export const COMPOSITIONS = ["split", "centered", "stacked"] as const;
export const DEVICE_TREATMENTS = ["framed", "full-bleed", "cropped-focus", "realistic"] as const;
export const BEAT_KINDS = ["hook", "demo", "proof", "cta"] as const;
/** Motion recipes implemented by the composer (see references/motion-recipes.md). */
export const RECIPES = { device: ["device-reveal", "none"], camera: ["push-in", "none"], text: ["kinetic-text", "static"], touch: ["ripple", "none"] } as const;
/** How fast the zoom camera may travel (lib/compose.ts CAMERA_SPEEDS). */
export const CAMERA_SPEEDS = ["slow", "normal", "fast"] as const;
/** Microinteractions on the film's own elements (references/creative-direction.md). */
export const MICRO = ["underline", "pluck", "cta-button", "progress", "spring"] as const;
/** Style fields compared when checking that concepts really differ. */
export const STYLE_FIELDS = ["structure", "palette", "typography", "rhythm", "composition", "deviceTreatment", "motion", "beats"] as const;

const HEX = "^#[0-9A-Fa-f]{6}$";
const ID = "^[a-z0-9][a-z0-9-]{0,62}$";

const font: Spec = {
  kind: "object",
  required: ["family", "file"],
  properties: {
    family: { kind: "string", minLength: 1 },
    file: { kind: "string", minLength: 1, description: "Font file, relative to the app root or absolute. Its license must allow use in videos." },
    weight: { kind: "number", integer: true, min: 100, max: 900, default: 400 },
    italic: { kind: "boolean", default: false },
  },
};

const styleSpec: Spec = {
  kind: "object",
  required: ["structure", "palette", "typography", "rhythm", "composition", "deviceTreatment", "motion", "beats"],
  properties: {
    structure: { kind: "string", enum: STRUCTURES },
    palette: {
      kind: "object",
      required: ["ground", "ink", "accent"],
      properties: {
        ground: { kind: "string", pattern: HEX },
        surface: { kind: "string", pattern: HEX },
        ink: { kind: "string", pattern: HEX },
        muted: { kind: "string", pattern: HEX },
        accent: { kind: "string", pattern: HEX, description: "Fills and the one focal shape." },
        accentText: { kind: "string", pattern: HEX, description: "Accent used as text, when the fill colour lacks contrast on the ground." },
      },
    },
    typography: { kind: "object", required: ["display", "text"], properties: { display: font, text: font } },
    rhythm: { kind: "string", enum: RHYTHMS },
    composition: { kind: "string", enum: COMPOSITIONS },
    deviceTreatment: { kind: "string", enum: DEVICE_TREATMENTS },
    motion: {
      kind: "object",
      required: ["device", "camera", "text"],
      properties: {
        device: { kind: "string", enum: RECIPES.device },
        camera: { kind: "string", enum: RECIPES.camera },
        text: { kind: "string", enum: RECIPES.text },
        touch: { kind: "string", enum: RECIPES.touch, description: "ripple: a soft touch mark where each tap lands (taps whose point the capture knows). Absent = none." },
        cameraSpeed: { kind: "string", enum: CAMERA_SPEEDS, description: "How fast zooms travel: slow (a lingering glide), normal (the default), fast (a quicker camera, still eased). Absent = normal." },
        micro: {
          kind: "array",
          items: { kind: "string", enum: MICRO },
          description: "Microinteractions on the film's elements: underline (the emphasized word gets an accent underline that draws in), pluck (the rule vibrates once drawn), cta-button (the CTA as a button that fills, presses and shows its arrow), progress (dots with a worm that moves at each cut), spring (the device settles with a small overshoot).",
        },
      },
    },
    beats: {
      kind: "array",
      minItems: 2,
      uniqueBy: "id",
      items: {
        kind: "object",
        required: ["id", "kind", "seconds"],
        properties: {
          id: { kind: "string", pattern: ID },
          kind: { kind: "string", enum: BEAT_KINDS },
          scenario: { kind: "string", pattern: ID, description: "Capture shown in this beat (demo and proof beats)." },
          seconds: { kind: "number", min: 0.5, max: 30 },
          anchor: { kind: "string", enum: ["end", "start"], default: "end", description: "Which end of the capture's action a shorter beat keeps: end (the result) or start (the interaction)." },
          offset: { kind: "number", min: 0, max: 60, default: 0, description: "With anchor start: seconds into the action where the beat begins (skip a slow opening)." },
          holdEnd: { kind: "number", min: 0, max: 10, description: "Seconds at the end of the beat that hold the capture's end frame (the result), so it can be read. A zoom during the hold moves over the still." },
          focusY: { kind: "number", min: 0, max: 1, description: "Deprecated and ignored: the phone always shows whole. Use zooms to get close to a point." },
          zooms: {
            kind: "array",
            description: "Camera moves into the screen while this beat plays. Times are a mark of the capture's scene (send, send+0.4, draft-0.2) or seconds of the capture, so a zoom follows the action whatever part of the capture the beat shows.",
            items: {
              kind: "object",
              required: ["at", "until", "scale"],
              properties: {
                at: { kind: "moment", min: 0, max: 600, pattern: MOMENT_PATTERN, description: "Where the move in starts: a mark (send, send-0.3) or capture seconds." },
                until: { kind: "moment", min: 0, max: 600, pattern: MOMENT_PATTERN, description: "Where the move out starts: a mark or capture seconds." },
                scale: { kind: "number", min: 1.1, max: 4 },
                tight: {
                  kind: "boolean",
                  description: "A detail shot: the zoom may go past the frame's width, so only the interaction fills the frame and the phone's sides leave it for a moment. Keep it short (under 3 capture seconds) and the scale near 2.5 or less in vertical, where more enlarges the recording past its pixels.",
                },
                x: { kind: "number", min: 0, max: 1, default: 0.5, description: "Point to bring to the centre, 0 = left edge of the recording, 1 = right." },
                y: { kind: "number", min: 0, max: 1, default: 0.5, description: "0 = top of the recording, 1 = bottom." },
              },
            },
          },
        },
      },
    },
  },
};

export const CONCEPTS_SPEC: Spec = {
  kind: "object",
  required: ["schemaVersion", "concepts"],
  properties: {
    schemaVersion: { kind: "number", integer: true, min: 1, max: 1 },
    productionType: { kind: "string", enum: ["launch-film"], default: "launch-film" },
    copyRules: {
      kind: "object",
      description: "Rules from PRODUCT.md that every concept's copy must follow.",
      properties: {
        forbidden: {
          kind: "array",
          items: {
            kind: "object",
            required: ["pattern", "reason"],
            properties: { pattern: { kind: "string", minLength: 1, description: "JavaScript regular expression, matched case-insensitively." }, reason: { kind: "string", minLength: 1 } },
          },
        },
      },
    },
    concepts: {
      kind: "array",
      minItems: 1,
      uniqueBy: "id",
      items: {
        kind: "object",
        required: ["id", "name", "premise", "argument", "whyItFits", "audience", "risks", "style", "copy"],
        properties: {
          id: { kind: "string", pattern: ID },
          name: { kind: "string", minLength: 1 },
          premise: { kind: "string", minLength: 1 },
          argument: { kind: "string", minLength: 1, description: "The commercial argument." },
          whyItFits: { kind: "string", minLength: 1 },
          audience: { kind: "string", minLength: 1 },
          hookIdea: { kind: "string", minLength: 1 },
          captureTreatment: { kind: "string", minLength: 1 },
          soundDirection: { kind: "string", minLength: 1 },
          references: { kind: "array", items: { kind: "string", minLength: 1 } },
          risks: { kind: "array", minItems: 1, items: { kind: "string", minLength: 1 } },
          formats: { kind: "array", items: { kind: "string", enum: ["landscape", "portrait", "social"] }, default: ["landscape", "portrait", "social"] },
          style: styleSpec,
          copy: {
            kind: "object",
            required: ["headline", "cta"],
            properties: {
              kicker: { kind: "string", minLength: 1 },
              headline: { kind: "string", minLength: 1, description: "Use *word* for the one emphasized word." },
              supporting: { kind: "string", minLength: 1 },
              callouts: { kind: "record", keyPattern: ID, values: { kind: "string", minLength: 1 }, description: "Text per beat id." },
              cta: { kind: "string", minLength: 1 },
              ctaDetail: { kind: "string", minLength: 1 },
            },
          },
          audio: {
            kind: "object",
            properties: {
              music: { kind: "string", minLength: 1, description: "Path to a licensed track, or omit for silence." },
              sfx: {
                kind: "array",
                description: "Synthesized sound effects (scripts/lib/sfx.ts). typing: scenario, at, until (marks or capture seconds), optional band [top, bottom] of the text field. tap: scenario, at. whoosh: beat (into its cut), or scenario and at.",
                items: {
                  kind: "object",
                  required: ["kind"],
                  properties: {
                    kind: { kind: "string", enum: SFX_KINDS },
                    scenario: { kind: "string", pattern: ID },
                    beat: { kind: "string", pattern: ID },
                    at: { kind: "moment", min: 0, max: 600, pattern: MOMENT_PATTERN },
                    until: { kind: "moment", min: 0, max: 600, pattern: MOMENT_PATTERN },
                    band: { kind: "array", minItems: 2, maxItems: 2, items: { kind: "number", min: 0, max: 1 } },
                    volume: { kind: "number", min: 0, max: 1, default: 0.6 },
                  },
                },
              },
              notes: { kind: "string", minLength: 1 },
            },
          },
        },
      },
    },
  },
};

export type Structure = (typeof STRUCTURES)[number];

export interface FontRef {
  family: string;
  /** Absolute path after loading. */
  file: string;
  weight: number;
  italic: boolean;
}

export interface Beat {
  id: string;
  kind: (typeof BEAT_KINDS)[number];
  scenario?: string;
  seconds: number;
  anchor?: "end" | "start";
  offset?: number;
  focusY?: number;
  holdEnd?: number;
  zooms?: Zoom[];
}

export interface Zoom {
  /** Capture seconds, or a mark until resolved (resolveMoments). */
  at: MomentRef;
  until: MomentRef;
  scale: number;
  x: number;
  y: number;
  /** Lifts the frame-width cap: a detail shot. */
  tight?: boolean;
}

export interface Style {
  structure: Structure;
  palette: { ground: string; surface?: string; ink: string; muted?: string; accent: string; accentText?: string };
  typography: { display: FontRef; text: FontRef };
  rhythm: (typeof RHYTHMS)[number];
  composition: (typeof COMPOSITIONS)[number];
  deviceTreatment: (typeof DEVICE_TREATMENTS)[number];
  motion: { device: string; camera: string; text: string; touch?: string; cameraSpeed?: (typeof CAMERA_SPEEDS)[number]; micro?: (typeof MICRO)[number][] };
  beats: Beat[];
}

export interface Concept {
  id: string;
  name: string;
  premise: string;
  argument: string;
  whyItFits: string;
  audience: string;
  hookIdea?: string;
  captureTreatment?: string;
  soundDirection?: string;
  references?: string[];
  risks: string[];
  formats: ("landscape" | "portrait" | "social")[];
  style: Style;
  copy: { kicker?: string; headline: string; supporting?: string; callouts?: Record<string, string>; cta: string; ctaDetail?: string };
  audio?: { music?: string; notes?: string; sfx?: SfxCue[] };
}

export interface ConceptSet {
  path: string;
  productionType: "launch-film";
  copyRules: { forbidden: { pattern: string; reason: string }[] };
  concepts: Concept[];
}

/** Beat kinds each structure needs, and how it must start. */
const STRUCTURE_RULES: Record<Structure, { first: Beat["kind"]; needs: Beat["kind"][] }> = {
  "hook-demo-cta": { first: "hook", needs: ["hook", "demo", "cta"] },
  "problem-solution": { first: "hook", needs: ["hook", "demo", "cta"] },
  "product-reveal": { first: "hook", needs: ["hook", "demo", "cta"] },
  "benefit-proof-cta": { first: "hook", needs: ["hook", "demo", "proof", "cta"] },
  "feature-first": { first: "demo", needs: ["demo", "cta"] },
};

// ---------------------------------------------------------------- hashing and comparison

/** JSON with sorted keys, so the hash does not depend on key order in the YAML. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

const fontHashes = new Map<string, string>();

/** Content hash of a font file (cached per path); "missing" when unreadable. */
function fontHash(path: string): string {
  const cached = fontHashes.get(path);
  if (cached) return cached;
  let h = "missing";
  try {
    h = new Bun.CryptoHasher("sha256").update(readFileSync(path)).digest("hex");
  } catch {
    // Reported by validation.
  }
  fontHashes.set(path, h);
  return h;
}

/**
 * Hash of the style block. Fonts count by content, not by path (moving the repo keeps an
 * approval; swapping the font file does not). Colours are compared in lowercase.
 */
export function styleHash(style: Style): string {
  const portable = {
    ...style,
    // focusY is ignored by the composer: it must not decide whether an approval holds.
    beats: style.beats.map(({ focusY: _f, ...b }) => (b.zooms ? { ...b, zooms: normalZooms(b.zooms) } : b)),
    // No touch marks, said or not, is one look: `touch: none` must not revoke an approval.
    motion: motionKey(style.motion),
    palette: Object.fromEntries(Object.entries(style.palette).map(([k, v]) => [k, v.toLowerCase()])),
    typography: Object.fromEntries(
      Object.entries(style.typography).map(([k, f]) => [k, { family: f.family, font: fontHash(f.file), weight: f.weight, italic: f.italic }]),
    ),
  };
  return new Bun.CryptoHasher("sha256").update(canonicalJson(portable)).digest("hex");
}

/** `tight: false` and no `tight` are the same zoom: neither may revoke an approval. */
export function normalZooms(zooms: Zoom[]): Zoom[] {
  return zooms.map(({ tight, ...z }) => (tight ? { ...z, tight: true } : z));
}

function motionKey(motion: Style["motion"]): Style["motion"] {
  const { touch, micro, cameraSpeed, ...rest } = motion;
  return {
    ...rest,
    ...(touch && touch !== "none" ? { touch } : {}),
    // The default speed, said or not, is one look.
    ...(cameraSpeed && cameraSpeed !== "normal" ? { cameraSpeed } : {}),
    // A set: order and an empty list do not change the look.
    ...(micro?.length ? { micro: [...new Set(micro)].sort() } : {}),
  };
}

/** Euclidean distance between two #RRGGBB colours, 0..441. */
export function colorDistance(a: string, b: string): number {
  const [r1, g1, b1] = rgb(a);
  const [r2, g2, b2] = rgb(b);
  return Math.hypot(r1 - r2, g1 - g2, b1 - b2);
}

function rgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** WCAG contrast ratio between two #RRGGBB colours. */
export function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = rgb(hex).map((c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Colours closer than this count as the same for distinctness. */
const SAME_COLOR = 40;

/**
 * Style fields that differ in substance between two concepts. A palette differs when the
 * ground or the accent moves visibly; beats differ in their sequence (kinds and scenarios),
 * not in seconds; typography in families, weights or italics.
 */
export function differingFields(a: Style, b: Style): string[] {
  const same: Record<(typeof STYLE_FIELDS)[number], boolean> = {
    structure: a.structure === b.structure,
    palette: colorDistance(a.palette.ground, b.palette.ground) < SAME_COLOR && colorDistance(a.palette.accent, b.palette.accent) < SAME_COLOR,
    typography: canonicalJson(fontsOnly(a)) === canonicalJson(fontsOnly(b)),
    rhythm: a.rhythm === b.rhythm,
    composition: a.composition === b.composition,
    deviceTreatment: a.deviceTreatment === b.deviceTreatment,
    motion: canonicalJson(motionKey(a.motion)) === canonicalJson(motionKey(b.motion)),
    beats: canonicalJson(a.beats.map((x) => [x.kind, x.scenario ?? null])) === canonicalJson(b.beats.map((x) => [x.kind, x.scenario ?? null])),
  };
  return STYLE_FIELDS.filter((f) => !same[f]);
}

function fontsOnly(s: Style) {
  return { display: [s.typography.display.family, s.typography.display.weight, s.typography.display.italic], text: [s.typography.text.family, s.typography.text.weight] };
}

/** Every piece of on-screen copy, with its path. */
function copyStrings(c: Concept, at: string): [string, string][] {
  const out: [string, string][] = [];
  for (const k of ["kicker", "headline", "supporting", "cta", "ctaDetail"] as const) {
    const v = c.copy[k];
    if (v) out.push([`${at}.copy.${k}`, v]);
  }
  for (const [id, v] of Object.entries(c.copy.callouts ?? {})) out.push([`${at}.copy.callouts.${id}`, v]);
  return out;
}

/** Capture windows (seconds of action) by scenario id, read from captures/<id>/manifest.json. */
export function captureWindows(configDir: string, ids: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const id of ids) {
    try {
      const m = JSON.parse(readFileSync(join(configDir, "captures", id, "manifest.json"), "utf8")) as { status?: string; window?: { trimIn: number; trimOut: number } };
      if (m.status === "ok" && m.window) out[id] = Math.round((m.window.trimOut - m.window.trimIn) * 100) / 100;
    } catch {
      // Not captured yet.
    }
  }
  return out;
}

// ---------------------------------------------------------------- loading

export function parseConcepts(text: string, path: string, config?: AppConfig): { set?: ConceptSet; errors: Issue[]; warnings: Issue[] } {
  let data: unknown;
  try {
    data = Bun.YAML.parse(text);
  } catch (error) {
    return { errors: [{ path: "$", message: `invalid YAML: ${(error as Error).message}` }], warnings: [] };
  }
  const { value, issues } = validate(CONCEPTS_SPEC, data);
  if (issues.length > 0) return { errors: issues, warnings: [] };
  const raw = value as { productionType: "launch-film"; copyRules?: { forbidden?: { pattern: string; reason: string }[] }; concepts: Concept[] };
  const errors: Issue[] = [];
  const warnings: Issue[] = [];
  const appRoot = config?.app.root ?? dirname(path);
  const scenarioIds = new Set(config?.demo.scenarios.map((s) => s.id) ?? []);
  const windows = config ? captureWindows(config.configDir, [...scenarioIds]) : {};
  // Marks each scene declares (app.yaml steps[].mark): a concept may only name those.
  const sceneMarks = new Map((config?.demo.scenarios ?? []).map((s) => [s.id, (s.scene?.steps ?? []).map((st) => st.mark).filter((m): m is string => !!m)]));
  // An e2e test names its own marks: they are known once it has filmed.
  const notFilmed = new Set<string>();
  for (const s of config?.demo.scenarios ?? []) {
    if (s.runner !== "e2e" || !config) continue;
    try {
      const filmed = JSON.parse(readFileSync(join(config.configDir, "captures", s.id, "e2e.json"), "utf8")) as { steps: { mark?: string }[] };
      sceneMarks.set(s.id, filmed.steps.map((st) => st.mark).filter((m): m is string => !!m));
    } catch {
      notFilmed.add(s.id);
    }
  }
  const unknownMark = (ref: MomentRef, scenario: string): string | null => {
    const name = markName(ref);
    if (name === null || !config) return null;
    const known = sceneMarks.get(scenario) ?? [];
    if (known.includes(name) || notFilmed.has(scenario)) return null;
    return known.length ? `"${name}" is not a mark of ${scenario} (marks: ${known.join(", ")})` : `${scenario} has no marks: add mark: ${name} to the step in app.yaml (or film.mark in the e2e test), or use seconds`;
  };
  const forbidden: { re: RegExp; reason: string; pattern: string }[] = [];
  (raw.copyRules?.forbidden ?? []).forEach((rule, i) => {
    try {
      forbidden.push({ re: new RegExp(rule.pattern, "iu"), reason: rule.reason, pattern: rule.pattern });
    } catch (e) {
      errors.push({ path: `$.copyRules.forbidden[${i}].pattern`, message: `invalid regular expression: ${(e as Error).message}` });
    }
  });

  raw.concepts.forEach((c, i) => {
    const at = `$.concepts[${i}]`;
    for (const key of ["display", "text"] as const) {
      const f = c.style.typography[key];
      const expanded = f.file.startsWith("~/") ? join(homedir(), f.file.slice(2)) : f.file;
      f.file = isAbsolute(expanded) ? expanded : resolve(appRoot, expanded);
      if (!existsSync(f.file)) errors.push({ path: `${at}.style.typography.${key}.file`, message: `font not found: ${f.file}` });
    }
    c.style.beats.forEach((b, j) => {
      const bp = `${at}.style.beats[${j}]`;
      if ((b.kind === "demo" || b.kind === "proof") && !b.scenario) errors.push({ path: `${bp}.scenario`, message: `a ${b.kind} beat needs a scenario` });
      if (b.scenario && config && !scenarioIds.has(b.scenario)) errors.push({ path: `${bp}.scenario`, message: `unknown scenario "${b.scenario}" (app.yaml has: ${[...scenarioIds].join(", ")})` });
      if (b.focusY !== undefined) warnings.push({ path: `${bp}.focusY`, message: "ignored: the phone always shows whole at its real proportions; use zooms to get close" });
      if (b.zooms?.length && !b.scenario) errors.push({ path: `${bp}.zooms`, message: "zooms need a beat with a scenario" });
      (b.zooms ?? []).forEach((z, k) => {
        // Marks are checked here by name; their order once resolved, against the capture.
        if (typeof z.at === "number" && typeof z.until === "number" && z.until <= z.at) errors.push({ path: `${bp}.zooms[${k}].until`, message: "must be after at" });
        const prev = b.zooms?.[k - 1];
        if (prev && typeof z.at === "number" && typeof prev.until === "number" && z.at < prev.until) errors.push({ path: `${bp}.zooms[${k}].at`, message: "zooms must be in order and must not overlap" });
        for (const key of ["at", "until"] as const) {
          const err = b.scenario ? unknownMark(z[key], b.scenario) : null;
          if (err) errors.push({ path: `${bp}.zooms[${k}].${key}`, message: err });
        }
      });
    });
    (c.audio?.sfx ?? []).forEach((cue, k) => {
      const sp = `${at}.audio.sfx[${k}]`;
      if (!!cue.beat === !!cue.scenario) errors.push({ path: sp, message: "give either beat or scenario" });
      if (cue.beat && !c.style.beats.some((b) => b.id === cue.beat)) errors.push({ path: `${sp}.beat`, message: `no beat "${cue.beat}"` });
      if (cue.beat && cue.kind !== "whoosh") errors.push({ path: `${sp}.beat`, message: `only a whoosh goes on a beat's cut; a ${cue.kind} needs scenario and at` });
      if (cue.beat && c.style.beats[0]?.id === cue.beat) warnings.push({ path: `${sp}.beat`, message: "the first beat has no cut before it: this whoosh will not sound" });
      if (cue.scenario) {
        if (cue.at === undefined) errors.push({ path: `${sp}.at`, message: "a scenario cue needs at (seconds of the capture)" });
        if (!c.style.beats.some((b) => b.scenario === cue.scenario)) warnings.push({ path: `${sp}.scenario`, message: `no beat shows "${cue.scenario}": the cue will not sound` });
      }
      if (cue.kind === "typing" && (!cue.scenario || cue.until === undefined || cue.at === undefined || (typeof cue.at === "number" && typeof cue.until === "number" && cue.until <= cue.at))) {
        errors.push({ path: sp, message: "typing needs scenario, at and until (after at)" });
      }
      for (const key of ["at", "until"] as const) {
        const ref = cue[key];
        const err = cue.scenario && ref !== undefined ? unknownMark(ref, cue.scenario) : null;
        if (err) errors.push({ path: `${sp}.${key}`, message: err });
        if (cue.beat && ref !== undefined) warnings.push({ path: `${sp}.${key}`, message: "ignored: a beat cue sounds at the cut; at and until are for scenario cues" });
      }
      if (cue.band && (cue.band[1] ?? 0) <= (cue.band[0] ?? 0)) errors.push({ path: `${sp}.band`, message: "band is [top, bottom] with top < bottom" });
    });
    if (!c.style.beats.some((b) => b.kind === "demo")) errors.push({ path: `${at}.style.beats`, message: "needs at least one demo beat: the real product must be on screen" });
    const rule = STRUCTURE_RULES[c.style.structure];
    if (c.style.beats[0]?.kind !== rule.first) errors.push({ path: `${at}.style.beats`, message: `${c.style.structure} starts with a ${rule.first} beat` });
    for (const kind of rule.needs) {
      if (!c.style.beats.some((b) => b.kind === kind)) errors.push({ path: `${at}.style.beats`, message: `${c.style.structure} needs a ${kind} beat` });
    }
    if (c.style.beats.at(-1)?.kind !== "cta") errors.push({ path: `${at}.style.beats`, message: "must end on a cta beat" });
    c.style.beats.forEach((b, j) => {
      const plays = b.seconds - (b.holdEnd ?? 0);
      if ((b.holdEnd ?? 0) > 0 && !b.scenario) errors.push({ path: `${at}.style.beats[${j}].holdEnd`, message: "holdEnd needs a beat with a scenario" });
      if ((b.holdEnd ?? 0) > 0 && plays < 0.5) errors.push({ path: `${at}.style.beats[${j}].holdEnd`, message: `leaves ${Math.round(plays * 10) / 10}s of the recording; keep at least 0.5s` });
      const win = b.scenario ? windows[b.scenario] : undefined;
      if (win === undefined) return;
      if ((b.holdEnd ?? 0) > 0) {
        if (plays > win + 0.05) {
          warnings.push({ path: `${at}.style.beats[${j}].holdEnd`, message: `the beat still plays ${Math.round(plays * 10) / 10}s, longer than the ${win}s of action: it will hold longer than holdEnd` });
          return;
        }
        // Same rule as beatSegment: with anchor start the shot must reach the end of the action.
        if (b.anchor === "start" && (b.offset ?? 0) + plays < win - 0.05) {
          warnings.push({ path: `${at}.style.beats[${j}].holdEnd`, message: `with anchor start and offset ${b.offset ?? 0}, ${Math.round(plays * 10) / 10}s of play stops before the end of the ${win}s action: holdEnd will not apply` });
        } else {
          return;
        }
      }
      if (b.seconds > win + 0.05) warnings.push({ path: `${at}.style.beats[${j}].seconds`, message: `${b.seconds}s is longer than the ${win}s of action in "${b.scenario}" (before dead-time cuts, which shorten it): the shot will hold on the last frame` });
      else if (win - b.seconds > 1.5) warnings.push({ path: `${at}.style.beats[${j}].seconds`, message: `drops ${Math.round((win - b.seconds) * 10) / 10}s of the ${win}s of action in "${b.scenario}" (anchor ${b.anchor ?? "end"}: the ${b.anchor === "start" ? "end" : "start"} is cut)` });
    });
    const micro = c.style.motion.micro ?? [];
    if (new Set(micro).size !== micro.length) errors.push({ path: `${at}.style.motion.micro`, message: "lists a microinteraction twice" });
    if (micro.includes("underline") && ![c.copy.headline, c.copy.kicker ?? "", ...Object.values(c.copy.callouts ?? {})].some((x) => x.includes("*"))) {
      warnings.push({ path: `${at}.style.motion.micro`, message: "underline draws under the *emphasized* word, and the copy has none" });
    }
    if (micro.includes("spring") && c.style.motion.device !== "device-reveal") {
      warnings.push({ path: `${at}.style.motion.micro`, message: "spring shapes the device reveal; with motion.device none it does nothing" });
    }
    const p = c.style.palette;
    if (contrast(p.ink, p.ground) < 4.5) errors.push({ path: `${at}.style.palette.ink`, message: `ink on ground is ${contrast(p.ink, p.ground).toFixed(2)}:1; text needs 4.5:1` });
    const accentText = p.accentText ?? p.accent;
    if (contrast(accentText, p.ground) < 4.5) warnings.push({ path: `${at}.style.palette.${p.accentText ? "accentText" : "accent"}`, message: `accent text on ground is ${contrast(accentText, p.ground).toFixed(2)}:1 (below 4.5:1); set accentText or keep accent text large` });
    const headline = c.copy.headline.replaceAll("*", "");
    if (headline.split(/\s+/).filter(Boolean).length > 7) warnings.push({ path: `${at}.copy.headline`, message: "more than 7 words" });
    if ((c.copy.headline.match(/\*[^*]+\*/g) ?? []).length > 1) errors.push({ path: `${at}.copy.headline`, message: "at most one *emphasized* word" });
    if (c.style.typography.display.italic && c.copy.headline.includes("*")) warnings.push({ path: `${at}.copy.headline`, message: "the display face is already italic: the emphasis will not show" });
    for (const [where, text] of copyStrings(c, at)) {
      for (const f of forbidden) if (f.re.test(text)) errors.push({ path: where, message: `"${text}" breaks a copy rule: ${f.reason}` });
    }
    for (const beatId of Object.keys(c.copy.callouts ?? {})) {
      if (!c.style.beats.some((b) => b.id === beatId)) errors.push({ path: `${at}.copy.callouts.${beatId}`, message: "no beat with this id" });
    }
    if (c.audio?.music) {
      const music = isAbsolute(c.audio.music) ? c.audio.music : resolve(dirname(path), c.audio.music);
      if (!existsSync(music)) errors.push({ path: `${at}.audio.music`, message: `not found: ${music}` });
      c.audio.music = music; // absolute from here on (relative paths are from concepts.yaml)
    }
    if (c.style.palette.accent.toLowerCase() === c.style.palette.ground.toLowerCase()) errors.push({ path: `${at}.style.palette`, message: "accent equals ground" });
  });

  if (errors.length > 0) return { errors, warnings };
  return { set: { path, productionType: raw.productionType, copyRules: { forbidden: raw.copyRules?.forbidden ?? [] }, concepts: raw.concepts }, errors, warnings };
}

export async function loadConcepts(path: string, config?: AppConfig) {
  let text: string;
  try {
    text = await Bun.file(path).text();
  } catch {
    return { errors: [{ path: "$", message: `cannot read ${path}` }], warnings: [] };
  }
  return parseConcepts(text, resolve(path), config);
}

/** Total seconds of a concept's beats. */
export function totalSeconds(style: Style): number {
  return Math.round(style.beats.reduce((t, b) => t + b.seconds, 0) * 100) / 100;
}
