import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { referencedPaths, validateSkillDir } from "./helpers/skill-spec.ts";

const SKILL_DIR = join(import.meta.dir, "..", "skills", "app-launch-studio");

describe("app-launch-studio SKILL.md", () => {
  test("follows the Agent Skills spec and every referenced path exists", async () => {
    const text = await Bun.file(join(SKILL_DIR, "SKILL.md")).text();
    expect(validateSkillDir(SKILL_DIR, text)).toEqual([]);
  });
});

describe("validateSkillDir", () => {
  function skill(name: string, frontmatter: string, body = "") {
    const dir = join(mkdtempSync(join(tmpdir(), "als-skill-")), name);
    mkdirSync(dir);
    return { dir, text: `---\n${frontmatter}\n---\n${body}` };
  }

  test("accepts a minimal valid skill", () => {
    const { dir, text } = skill("demo", "name: demo\ndescription: Does a thing.");
    expect(validateSkillDir(dir, text)).toEqual([]);
  });

  test("rejects a missing frontmatter block", () => {
    expect(validateSkillDir("/tmp/demo", "# no frontmatter")).toHaveLength(1);
  });

  test("rejects bad names and a name that differs from the directory", () => {
    const upper = skill("Demo", "name: Demo\ndescription: x");
    expect(validateSkillDir(upper.dir, upper.text).join()).toContain("lowercase");
    const doubleHyphen = skill("a--b", "name: a--b\ndescription: x");
    expect(validateSkillDir(doubleHyphen.dir, doubleHyphen.text).join()).toContain("lowercase");
    const mismatch = skill("demo", "name: other\ndescription: x");
    expect(validateSkillDir(mismatch.dir, mismatch.text).join()).toContain("must match the directory");
  });

  test("rejects empty or oversized descriptions and unknown keys", () => {
    const long = skill("demo", `name: demo\ndescription: ${"x".repeat(1025)}`);
    expect(validateSkillDir(long.dir, long.text).join()).toContain("description");
    const empty = skill("demo", 'name: demo\ndescription: ""');
    expect(validateSkillDir(empty.dir, empty.text).join()).toContain("description");
    const extra = skill("demo", "name: demo\ndescription: x\nversion: 1");
    expect(validateSkillDir(extra.dir, extra.text)).toEqual(["unknown frontmatter key: version"]);
  });

  test("rejects SKILL.md files of 500 lines or more", () => {
    const big = skill("demo", "name: demo\ndescription: x", "line\n".repeat(500));
    expect(validateSkillDir(big.dir, big.text).join()).toContain("under 500");
  });

  test("reports referenced files that do not exist, and accepts ones that do", () => {
    const { dir, text } = skill("demo", "name: demo\ndescription: x", "See [guide](workflows/a.md) and `scripts/run.ts`.");
    expect(validateSkillDir(dir, text)).toEqual([
      "referenced path does not exist: workflows/a.md",
      "referenced path does not exist: scripts/run.ts",
    ]);
    mkdirSync(join(dir, "workflows"));
    mkdirSync(join(dir, "scripts"));
    writeFileSync(join(dir, "workflows", "a.md"), "");
    writeFileSync(join(dir, "scripts", "run.ts"), "");
    expect(validateSkillDir(dir, text)).toEqual([]);
  });
});

describe("referencedPaths", () => {
  test("ignores URLs, anchors, placeholders and paths outside the skill folders", () => {
    const body = "[x](https://a.dev) [y](#top) `scripts/<name>.ts` `.app-launch/app.yaml` [z](references/r.md#s)";
    expect(referencedPaths(body)).toEqual(["references/r.md"]);
  });
});
