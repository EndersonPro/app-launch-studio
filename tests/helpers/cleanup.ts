/**
 * Preloaded by bun test (bunfig.toml): removes the temp dirs this test run created
 * (`als-*` under the OS temp dir), so repeated runs do not fill the disk. Dirs that
 * existed before the run, or belong to other processes, are left alone.
 */
import { afterAll } from "bun:test";
import { readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const started = Date.now() - 1000;
const root = tmpdir();
const before = new Set(readdirSync(root).filter((n) => n.startsWith("als-")));

afterAll(() => {
  if (process.env.ALS_KEEP_TEST_TMP) return;
  for (const name of readdirSync(root)) {
    if (!name.startsWith("als-") || before.has(name)) continue;
    const path = join(root, name);
    try {
      if (statSync(path).ctimeMs >= started) rmSync(path, { recursive: true, force: true });
    } catch {
      // Gone already, or not ours to remove.
    }
  }
});
