#!/usr/bin/env bun
/**
 * concept: checks a production's concepts and records approvals.
 *
 *   bun scripts/concept.ts check <production-dir>
 *   bun scripts/concept.ts approve <production-dir> <concept-id> --by "<who, e.g. owner via chat>"
 *
 * The production dir is `<app.yaml folder>/productions/<id>/` and holds concepts.yaml.
 *
 * check validates concepts.yaml against app.yaml, prints each concept's style hash and how
 * many style fields differ between every pair (at least 3 are required), and updates
 * state.json. An approval whose concept style changed is revoked and reported.
 *
 * approve is the owner's decision: run it only after they chose, in their own words. It
 * needs a rendered sample of that exact style (the sample workflow).
 *
 * Exit 0 on success, 1 on a failed check, 2 on bad arguments.
 */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { differingFields, loadConcepts, styleHash, totalSeconds } from "./lib/concept.ts";
import { loadConfig } from "./lib/config.ts";
import { finish } from "./lib/output.ts";
import { readState, syncConcepts, writeState } from "./lib/state.ts";

export const MIN_DIFFERING_FIELDS = 3;
export const CONCEPT_COUNT = 3;

export async function check(productionDir: string) {
  const dir = resolve(productionDir);
  const configPath = join(dir, "..", "..", "app.yaml");
  const cfg = await loadConfig(configPath);
  if (!cfg.config) return { ok: false, error: `app.yaml not usable (${configPath}): ${cfg.errors.map((e) => `${e.path} ${e.message}`).join("; ")}` };
  const loaded = await loadConcepts(join(dir, "concepts.yaml"), cfg.config);
  if (!loaded.set) return { ok: false, errors: loaded.errors, warnings: loaded.warnings };

  const concepts = loaded.set.concepts.map((c) => ({ id: c.id, name: c.name, styleHash: styleHash(c.style), seconds: totalSeconds(c.style), structure: c.style.structure }));
  const pairs: { a: string; b: string; differing: string[] }[] = [];
  for (let i = 0; i < loaded.set.concepts.length; i++) {
    for (let j = i + 1; j < loaded.set.concepts.length; j++) {
      const a = loaded.set.concepts[i];
      const b = loaded.set.concepts[j];
      if (a && b) pairs.push({ a: a.id, b: b.id, differing: differingFields(a.style, b.style) });
    }
  }
  const tooClose = pairs.filter((p) => p.differing.length < MIN_DIFFERING_FIELDS);
  const errors = tooClose.map((p) => ({ path: "$.concepts", message: `"${p.a}" and "${p.b}" differ in only ${p.differing.length} style field(s) (${p.differing.join(", ") || "none"}); make them at least ${MIN_DIFFERING_FIELDS} apart` }));
  if (concepts.length < CONCEPT_COUNT) errors.push({ path: "$.concepts", message: `propose ${CONCEPT_COUNT} concepts (found ${concepts.length})` });

  const state = await readState(dir);
  const revoked = syncConcepts(state, Object.fromEntries(concepts.map((c) => [c.id, c.styleHash])));
  await writeState(dir, state);
  return { ok: errors.length === 0, concepts, pairs, errors, warnings: loaded.warnings, status: state.status, approval: state.approval, ...(revoked ? { approvalRevoked: revoked } : {}) };
}

export async function approve(productionDir: string, conceptId: string, by: string) {
  const dir = resolve(productionDir);
  const checked = await check(dir);
  if (!checked.ok) return { ok: false, error: "concepts do not pass check", details: checked };
  const concept = "concepts" in checked ? checked.concepts.find((c) => c.id === conceptId) : undefined;
  if (!concept) return { ok: false, error: `no concept "${conceptId}"` };
  const state = await readState(dir);
  const sample = state.samples[conceptId];
  const samplePath = sample ? resolve(dir, sample.file) : "";
  if (!sample || sample.styleHash !== concept.styleHash || !samplePath.startsWith(`${dir}/`) || !existsSync(samplePath)) {
    return { ok: false, error: `no sample of the current "${conceptId}" style; render it first (sample workflow), then show it to the owner` };
  }
  if (state.approval && state.approval.conceptId !== conceptId) {
    state.revokedApprovals.push({ ...state.approval, revokedAt: new Date().toISOString(), reason: `replaced by an approval of "${conceptId}"` });
  }
  state.approval = { conceptId, conceptHash: concept.styleHash, approvedAt: new Date().toISOString(), by };
  state.status = "STYLE_APPROVED";
  await writeState(dir, state);
  return { ok: true, approval: state.approval };
}

if (import.meta.main) {
  const [cmd, dir, id, ...rest] = process.argv.slice(2);
  if (cmd === "check" && dir && !id) {
    const r = await check(dir);
    await finish(r, r.ok ? 0 : 1);
  } else if (cmd === "approve" && dir && id && rest[0] === "--by" && rest[1] && rest.length === 2) {
    const r = await approve(dir, id, rest[1]);
    await finish(r, r.ok ? 0 : 1);
  } else {
    console.error(JSON.stringify({ error: 'usage: concept.ts check <production-dir> | concept.ts approve <production-dir> <concept-id> --by "<who>"' }));
    process.exit(2);
  }
}
