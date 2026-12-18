/**
 * Checks a skill directory against the Agent Skills spec (agentskills.io) plus our own
 * rule that every path SKILL.md points at exists. Returns a list of problems.
 */
import { existsSync } from "node:fs";
import { basename, join } from "node:path";

const ALLOWED_KEYS = new Set(["name", "description", "license", "compatibility", "metadata", "allowed-tools"]);
const NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
/** Folders inside the skill whose paths SKILL.md may reference. */
const SKILL_DIRS = ["scripts", "references", "workflows", "assets"];

export interface SkillDoc {
  frontmatter: Record<string, unknown>;
  body: string;
}

export function parseSkill(text: string): SkillDoc {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!match) throw new Error("SKILL.md must start with a --- frontmatter block");
  const parsed: unknown = Bun.YAML.parse(match[1] ?? "");
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("frontmatter must be a YAML mapping");
  }
  return { frontmatter: parsed as Record<string, unknown>, body: match[2] ?? "" };
}

/** Relative paths SKILL.md references, from markdown links and `code` spans. */
export function referencedPaths(body: string): string[] {
  const paths = new Set<string>();
  for (const m of body.matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
    const target = m[1] ?? "";
    if (!/^[a-z]+:/i.test(target)) paths.add(target);
  }
  for (const m of body.matchAll(/`([^`\s]+)`/g)) {
    const target = m[1] ?? "";
    if (SKILL_DIRS.some((dir) => target.startsWith(`${dir}/`)) && !target.includes("<")) paths.add(target);
  }
  return [...paths];
}

export function validateSkillDir(dir: string, text: string): string[] {
  const problems: string[] = [];
  let doc: SkillDoc;
  try {
    doc = parseSkill(text);
  } catch (error) {
    return [(error as Error).message];
  }
  const { frontmatter: fm, body } = doc;

  for (const key of Object.keys(fm)) {
    if (!ALLOWED_KEYS.has(key)) problems.push(`unknown frontmatter key: ${key}`);
  }
  const name = fm.name;
  if (typeof name !== "string" || name.length < 1 || name.length > 64 || !NAME_RE.test(name)) {
    problems.push("name must be 1-64 chars of lowercase letters, digits and single hyphens");
  } else if (name !== basename(dir)) {
    problems.push(`name "${name}" must match the directory "${basename(dir)}"`);
  }
  const description = fm.description;
  if (typeof description !== "string" || description.trim().length === 0 || description.length > 1024) {
    problems.push("description must be a non-empty string of at most 1024 chars");
  }
  if (fm.compatibility !== undefined && (typeof fm.compatibility !== "string" || fm.compatibility.length > 500)) {
    problems.push("compatibility must be a string of at most 500 chars");
  }
  const lines = text.split("\n").length;
  if (lines >= 500) problems.push(`SKILL.md has ${lines} lines; keep it under 500`);

  for (const path of referencedPaths(body)) {
    if (!existsSync(join(dir, path))) problems.push(`referenced path does not exist: ${path}`);
  }
  return problems;
}
