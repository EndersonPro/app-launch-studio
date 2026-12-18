/**
 * Integration: produce renders both formats with the real HyperFrames CLI from a synthetic
 * capture, passes QA, re-renders on a copy change without touching the capture, and keeps
 * the approval. Run with `bun run test:integration` (needs ffmpeg, npx and the cached
 * HyperFrames CLI and Chrome; GSAP is fetched once if missing).
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../../skills/app-launch-studio/scripts/concept.ts";
import { produce } from "../../skills/app-launch-studio/scripts/produce.ts";
import { readState, writeState } from "../../skills/app-launch-studio/scripts/lib/state.ts";
import { run } from "../../skills/app-launch-studio/scripts/lib/run.ts";
import { productionFixture } from "../helpers/fixtures.ts";

const hasTools = Bun.which("ffmpeg") !== null && Bun.which("npx") !== null;

describe.skipIf(!hasTools)("produce end to end", () => {
  test("landscape and portrait pass QA; a copy edit re-renders without recapture", async () => {
    const { cfgDir, dir, write } = productionFixture();
    // A capture as capture.ts would leave it.
    const cap = join(cfgDir, "captures", "home");
    mkdirSync(cap, { recursive: true });
    expect((await run(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=402x874:r=30:d=6", "-pix_fmt", "yuv420p", join(cap, "raw.mp4")])).code).toBe(0);
    expect((await run(["ffmpeg", "-loglevel", "error", "-y", "-sseof", "-0.1", "-i", join(cap, "raw.mp4"), "-frames:v", "1", join(cap, "end.png")])).code).toBe(0);
    await Bun.write(join(cap, "manifest.json"), JSON.stringify({ status: "ok", file: "raw.mp4", cacheKey: "k1", video: { width: 402, height: 874 }, window: { trimIn: 1, trimOut: 5 } }));
    const rawStamp = statSync(join(cap, "raw.mp4")).mtimeMs;

    const checked = (await check(dir)) as { concepts: { id: string; styleHash: string }[] };
    const state = await readState(dir);
    state.approval = { conceptId: "a", conceptHash: checked.concepts[0]?.styleHash as string, approvedAt: "t", by: "integration test" };
    await writeState(dir, state);

    const statuses = (r: Awaited<ReturnType<typeof produce>>) => ("exports" in r ? (r.exports as { status: string }[]).map((e) => e.status) : [r.error]);

    const first = await produce(dir);
    expect(first).toMatchObject({ ok: true, status: "QUALITY_REVIEW" });
    expect(statuses(first)).toEqual(["ok", "ok", "ok"]); // landscape, portrait, social
    const qaChecks = "exports" in first ? (first.exports as { qa: { name: string; passed: boolean }[] }[])[1]?.qa : [];
    expect(qaChecks?.map((c) => `${c.name}:${c.passed}`)).toEqual(["resolution:true", "duration:true", "frame rate:true", "codec:true", "black:true", "frozen:true"]);

    expect(statuses(await produce(dir))).toEqual(["cached", "cached", "cached"]);

    // A tampered export is not served from cache.
    writeFileSync(join(dir, "exports", "a-portrait.mp4"), "broken");
    expect(statuses(await produce(dir))).toEqual(["cached", "ok", "cached"]);

    write("Otro *titular*"); // copy only
    const again = await produce(dir);
    expect(again).toMatchObject({ ok: true, approval: { conceptId: "a" } });
    expect(statuses(again)).toEqual(["ok", "ok", "ok"]);
    expect(statSync(join(cap, "raw.mp4")).mtimeMs).toBe(rawStamp);

    // Sound effects are audio, not style: same approval, new render, and QA hears them.
    const yaml = await Bun.file(join(dir, "concepts.yaml")).text();
    await Bun.write(join(dir, "concepts.yaml"), yaml.replace("      cta: Descárgala\n", "      cta: Descárgala\n    audio:\n      sfx:\n        - { kind: tap, scenario: home, at: 2 }\n        - { kind: whoosh, beat: cta }\n"));
    const withSfx = await produce(dir);
    expect(withSfx).toMatchObject({ ok: true, approval: { conceptId: "a" } });
    expect(statuses(withSfx)).toEqual(["ok", "ok", "ok"]);
    const audioCheck = "exports" in withSfx ? (withSfx.exports as { qa: { name: string; passed: boolean }[] }[])[0]?.qa.find((c) => c.name === "audio") : undefined;
    expect(audioCheck?.passed).toBe(true);
  }, 300_000);
});

describe.skipIf(!hasTools)("qa audio check", () => {
  test("a requested soundtrack must be present and audible", async () => {
    const { audioLevel } = await import("../../skills/app-launch-studio/scripts/lib/qa.ts");
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const work = mkdtempSync(join(tmpdir(), "als-audio-"));
    const silentVideo = join(work, "v.mp4");
    const withTone = join(work, "t.mp4");
    expect((await run(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=gray:s=64x64:d=1", "-pix_fmt", "yuv420p", silentVideo])).code).toBe(0);
    expect((await run(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=gray:s=64x64:d=1", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-pix_fmt", "yuv420p", "-shortest", withTone])).code).toBe(0);
    expect(await audioLevel(silentVideo)).toBeNull();
    expect((await audioLevel(withTone))?.max ?? -999).toBeGreaterThan(-30);
  });
});
