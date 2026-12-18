import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Beat, Concept } from "../../skills/app-launch-studio/scripts/lib/concept.ts";

export const beats: Beat[] = [
  { id: "hook", kind: "hook", seconds: 3 },
  { id: "demo", kind: "demo", scenario: "s1", seconds: 12 },
  { id: "proof", kind: "proof", scenario: "s2", seconds: 5 },
  { id: "cta", kind: "cta", seconds: 3.5 },
];

export function makeConcept(over: Partial<Concept["style"]> = {}, copy: Partial<Concept["copy"]> = {}): Concept {
  const work = mkdtempSync(join(tmpdir(), "als-compose-font-"));
  writeFileSync(join(work, "d.ttf"), "font");
  writeFileSync(join(work, "t.ttf"), "font");
  return {
    id: "c1",
    name: "C1",
    premise: "p",
    argument: "a",
    whyItFits: "w",
    audience: "u",
    risks: ["r"],
    formats: ["landscape", "portrait"],
    style: {
      structure: "hook-demo-cta",
      palette: { ground: "#ECEEEA", ink: "#15181C", accent: "#CC3621" },
      typography: { display: { family: "D", file: join(work, "d.ttf"), weight: 500, italic: false }, text: { family: "T", file: join(work, "t.ttf"), weight: 400, italic: false } },
      rhythm: "measured",
      composition: "split",
      deviceTreatment: "framed",
      motion: { device: "device-reveal", camera: "push-in", text: "kinetic-text" },
      beats,
      ...over,
    },
    copy: { headline: "Hola <b> & *mundo*", cta: "Descárgala", callouts: { proof: "Prueba" }, ...copy },
  };
}


/** A production with three valid concepts and no captures. */
export function productionFixture() {
  const root = mkdtempSync(join(tmpdir(), "als-produce-"));
  mkdirSync(join(root, "fonts"));
  writeFileSync(join(root, "fonts", "a.ttf"), "a");
  writeFileSync(join(root, "fonts", "b.ttf"), "b");
  const cfgDir = join(root, ".app-launch");
  const dir = join(cfgDir, "productions", "p1");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfgDir, "app.yaml"), "schemaVersion: 1\napp: { name: Test App }\ndemo:\n  ios: { bundleId: dev.t.app }\n  scenarios:\n    - { id: home, description: d, benefit: b, runner: command, command: [x] }\n");
  const concept = (id: string, structure: string, rhythm: string, composition: string, headline = "Hola *mundo*") => `
  - id: ${id}
    name: ${id}
    premise: p
    argument: a
    whyItFits: w
    audience: u
    risks: [r]
    style:
      structure: ${structure}
      palette: { ground: "#ECEEEA", ink: "#15181C", accent: "#CC3621", accentText: "#A82B18" }
      typography:
        display: { family: Serif, file: fonts/a.ttf, weight: 500 }
        text: { family: Sans, file: fonts/b.ttf }
      rhythm: ${rhythm}
      composition: ${composition}
      deviceTreatment: framed
      motion: { device: device-reveal, camera: push-in, text: kinetic-text }
      beats:
        - { id: hook, kind: hook, seconds: 2 }
        - { id: demo, kind: demo, scenario: home, seconds: 3 }
        - { id: cta, kind: cta, seconds: 2 }
    copy:
      headline: "${headline}"
      cta: Descárgala
`;
  const write = (headline?: string) =>
    writeFileSync(
      join(dir, "concepts.yaml"),
      `schemaVersion: 1\nconcepts:${concept("a", "hook-demo-cta", "calm", "split", headline)}${concept("b", "problem-solution", "brisk", "centered")}${concept("c", "product-reveal", "measured", "stacked")}`,
    );
  write();
  return { root, cfgDir, dir, write };
}

