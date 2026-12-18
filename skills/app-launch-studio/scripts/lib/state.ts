/**
 * `productions/<id>/state.json`: where a production stands, so any agent can resume it.
 * A plain JSON manifest, written atomically. No state machine beyond an ordered status.
 */
import { existsSync, renameSync, rmSync } from "node:fs";
import { basename, join } from "node:path";

export const STATUSES = ["CONCEPTS_READY", "SAMPLES_READY", "STYLE_APPROVED", "PRODUCING", "QUALITY_REVIEW", "DELIVERED", "FAILED"] as const;
export type Status = (typeof STATUSES)[number];

export interface Approval {
  conceptId: string;
  /** styleHash of the concept when it was approved. */
  conceptHash: string;
  approvedAt: string;
  /** Who approved, as told by the agent (e.g. "owner via chat"). */
  by: string;
}

export interface SampleRecord {
  file: string;
  contactSheet: string;
  styleHash: string;
  renderedAt: string;
  renderSeconds: number;
  /** Hash of everything the sample was rendered from (style, copy, captures, composer). */
  inputsHash?: string;
}

export interface ExportRecord {
  format: "landscape" | "portrait" | "social";
  file: string;
  styleHash: string;
  copyHash: string;
  renderedAt: string;
  renderSeconds: number;
  qa?: { passed: boolean; report: string };
  /** Hash of everything the export was rendered from; unchanged inputs are not re-rendered. */
  inputsHash?: string;
  /** sha256 of the MP4, checked before a cached export is reused. */
  fileHash?: string;
}

export interface ProductionState {
  schemaVersion: 1;
  productionId: string;
  status: Status;
  /** Current styleHash per concept id. */
  concepts: Record<string, string>;
  samples: Record<string, SampleRecord>;
  approval: Approval | null;
  /** Approvals that stopped matching their concept, kept for the record. */
  revokedApprovals: (Approval & { revokedAt: string; reason: string })[];
  exports: ExportRecord[];
  updatedAt: string;
}

export function emptyState(productionDir: string): ProductionState {
  return {
    schemaVersion: 1,
    productionId: basename(productionDir),
    status: "CONCEPTS_READY",
    concepts: {},
    samples: {},
    approval: null,
    revokedApprovals: [],
    exports: [],
    updatedAt: new Date().toISOString(),
  };
}

export async function readState(productionDir: string): Promise<ProductionState> {
  const path = join(productionDir, "state.json");
  if (!existsSync(path)) return emptyState(productionDir);
  let data: Partial<ProductionState>;
  try {
    data = (await Bun.file(path).json()) as Partial<ProductionState>;
  } catch (e) {
    throw new Error(`state.json is not valid JSON (${path}): ${(e as Error).message}. Fix or move it; nothing was changed.`);
  }
  if (data.schemaVersion !== 1) throw new Error(`unsupported state.json version ${String(data.schemaVersion)} (${path})`);
  // Fill anything an older or hand-edited file lacks.
  return { ...emptyState(productionDir), ...data } as ProductionState;
}

export async function writeState(productionDir: string, state: ProductionState): Promise<void> {
  const path = join(productionDir, "state.json");
  const tmp = `${path}.tmp-${process.pid}`;
  try {
    await Bun.write(tmp, `${JSON.stringify({ ...state, updatedAt: new Date().toISOString() }, null, 2)}\n`);
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}

/**
 * Records the current concept hashes. If the approved concept's style changed (or the
 * concept is gone), the approval is revoked and reported: it never silently carries over.
 * Returns the reason when an approval was revoked.
 */
export function syncConcepts(state: ProductionState, hashes: Record<string, string>): string | null {
  state.concepts = { ...hashes };
  for (const [id, sample] of Object.entries(state.samples)) {
    if (hashes[id] !== sample.styleHash) delete state.samples[id];
  }
  let revoked: string | null = null;
  const a = state.approval;
  if (a && hashes[a.conceptId] !== a.conceptHash) {
    revoked = hashes[a.conceptId] === undefined ? `concept "${a.conceptId}" was removed` : `the style block of "${a.conceptId}" changed after approval`;
    state.revokedApprovals.push({ ...a, revokedAt: new Date().toISOString(), reason: revoked });
    state.approval = null;
  }
  if (!state.approval) state.status = Object.keys(state.samples).length > 0 ? "SAMPLES_READY" : "CONCEPTS_READY";
  return revoked;
}
