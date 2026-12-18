import { describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareVersions, extractVersion, run } from "../skills/app-launch-studio/scripts/lib/run.ts";

describe("run", () => {
  test("captures stdout and the exit code without a shell", async () => {
    const r = await run(["sh", "-c", "echo out; echo err >&2; exit 3"]);
    expect(r).toMatchObject({ code: 3, stdout: "out\n", stderr: "err\n", timedOut: false });
    // Arguments are passed verbatim, so shell syntax in them stays literal.
    const literal = await run(["echo", "$(whoami); rm -rf /"]);
    expect(literal.stdout).toBe("$(whoami); rm -rf /\n");
  });

  test("runs in the given working directory", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "als-run-")));
    expect((await run(["pwd"], { cwd: dir })).stdout.trim()).toBe(dir);
  });

  test("kills the process on timeout", async () => {
    const started = performance.now();
    const r = await run(["sleep", "10"], { timeoutMs: 150 });
    expect(r.timedOut).toBe(true);
    expect(r.code).toBeNull();
    expect(performance.now() - started).toBeLessThan(2000);
  });

  test("escalates to SIGKILL and stops the children a command started", async () => {
    const marker = `als-orphan-${process.pid}-${Date.now()}`;
    const started = performance.now();
    // The shell ignores SIGTERM and its child keeps the output pipe open.
    const r = await run(["sh", "-c", `trap '' TERM; exec -a ${marker} sleep 30 & sleep 30`], { timeoutMs: 100 });
    expect(r.timedOut).toBe(true);
    expect(performance.now() - started).toBeLessThan(3000);
    const left = await run(["pgrep", "-f", marker]);
    expect(left.stdout.trim()).toBe("");
  });

  test("returns the exit code when a background child holds the output pipe", async () => {
    const marker = `als-bg-${process.pid}-${Date.now()}`;
    const started = performance.now();
    const r = await run(["sh", "-c", `exec -a ${marker} sleep 30 & echo done`], { timeoutMs: 5000 });
    expect(r).toMatchObject({ code: 0, timedOut: false, stdout: "done\n" });
    expect(performance.now() - started).toBeLessThan(2500);
    // What the command left behind is stopped with it.
    expect((await run(["pgrep", "-f", marker])).stdout.trim()).toBe("");
  });

  test("stops running children when the parent process is terminated", async () => {
    const marker = `als-parent-${process.pid}-${Date.now()}`;
    const runPath = join(import.meta.dir, "..", "skills", "app-launch-studio", "scripts", "lib", "run.ts");
    const script = `import { run } from ${JSON.stringify(runPath)}; console.log("ready"); await run(["sh", "-c", "exec -a ${marker} sleep 30"]);`;
    const parent = Bun.spawn(["bun", "-e", script], { stdout: "pipe", stderr: "ignore" });
    const reader = (parent.stdout as ReadableStream<Uint8Array>).getReader();
    await reader.read(); // "ready"
    for (let i = 0; i < 40 && (await run(["pgrep", "-f", marker])).stdout.trim() === ""; i++) await Bun.sleep(25);
    expect((await run(["pgrep", "-f", marker])).stdout.trim()).not.toBe("");
    parent.kill("SIGTERM");
    expect(await parent.exited).toBe(143);
    await Bun.sleep(100);
    expect((await run(["pgrep", "-f", marker])).stdout.trim()).toBe("");
  });

  test("merges extra env over the cleaned environment, never letting paid keys through", async () => {
    const r = await run(["sh", "-c", 'echo "[$GEMINI_API_KEY][$HEYGEN_X][$DO_NOT_TRACK][$EXTRA][${PATH:+path}]"'], {
      env: { GEMINI_API_KEY: "x", HEYGEN_X: "y", DO_NOT_TRACK: "0", EXTRA: "ok" },
    });
    expect(r.stdout.trim()).toBe("[][][1][ok][path]");
  });

  test("reports a missing executable instead of throwing", async () => {
    const r = await run(["als-definitely-not-a-command"]);
    expect(r.code).toBeNull();
    expect(r.error).toBeString();
  });

  test("hands tools the cleaned environment by default", async () => {
    const before = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = "secret";
    try {
      const r = await run(["sh", "-c", 'echo "[$GEMINI_API_KEY][$DO_NOT_TRACK]"']);
      expect(r.stdout.trim()).toBe("[][1]");
    } finally {
      if (before === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = before;
    }
  });
});

describe("versions", () => {
  test("compareVersions handles different lengths", () => {
    expect(compareVersions("22.19.0", "22.19")).toBe(0);
    expect(compareVersions("22.18.9", "22.19.0")).toBe(-1);
    expect(compareVersions("24.0.0", "22.19.0")).toBe(1);
    expect(compareVersions("1.4.10", "1.4.5")).toBe(1);
  });

  test("extractVersion finds the first version in tool output", () => {
    expect(extractVersion("v24.18.0\n")).toBe("24.18.0");
    expect(extractVersion("ffmpeg version 9.0.1 Copyright (c) 2000-2026")).toBe("9.0.1");
    expect(extractVersion("Xcode 27.2\nBuild version 27B52")).toBe("27.2");
    expect(extractVersion("no version here")).toBeNull();
  });
});
