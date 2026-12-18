import { describe, expect, test } from "bun:test";
import { describeStep, redactValues, runScene, type SceneSpec, type SceneStep, stepArgv, stepBudgetMs } from "../skills/app-launch-studio/scripts/lib/scene.ts";

const ctx = { udid: "U1", agentDevice: ["/bin/agent-device", "--udid", "{udid}"] };

describe("stepArgv", () => {
  test("maps each action to one argv, agent-device steps through the configured prefix", () => {
    const argv = (s: SceneStep) => stepArgv(s, ctx);
    expect(argv({ action: "maestro", flow: "/x/open.yaml", optional: false })).toEqual(["maestro", "test", "--platform", "ios", "--udid", "U1", "/x/open.yaml"]);
    expect(argv({ action: "tap", selector: 'id="send"', optional: false })).toEqual(["/bin/agent-device", "--udid", "U1", "press", 'id="send"']);
    expect(argv({ action: "type", text: "Taxi 45 mil", optional: false })).toEqual(["/bin/agent-device", "--udid", "U1", "type", "Taxi 45 mil"]);
    expect(argv({ action: "type", text: "x", delayMs: 40, optional: false })?.slice(-2)).toEqual(["--delay-ms", "40"]);
    expect(argv({ action: "wait", selector: 'id="d"', timeoutMs: 5000, optional: false })?.slice(3)).toEqual(["wait", 'id="d"', "5000"]);
    expect(argv({ action: "waitText", text: "Gasto creado", timeoutMs: 6000, optional: true })?.slice(3)).toEqual(["wait", "text", "Gasto creado", "6000"]);
    expect(argv({ action: "scroll", direction: "down", until: 'id="seal"', optional: false })?.slice(3)).toEqual(["scroll", "down", "--until", 'id="seal"']);
    expect(argv({ action: "pause", ms: 500, optional: false })).toBeNull();
    expect(argv({ action: "tapAt", x: 201, y: 310, optional: false })).toEqual(["/bin/agent-device", "--udid", "U1", "press", "201", "310"]);
    expect(argv({ action: "run", argv: ["npm", "run", "e2e:open", "--", "--device", "{udid}"], optional: false })).toEqual(["npm", "run", "e2e:open", "--", "--device", "U1"]);
    // replay keeps the session for later steps and gets its own work budget, inside capture's.
    expect(stepArgv({ action: "replay", script: "/x/open.ad", optional: false }, ctx, 90_000)).toEqual(["/bin/agent-device", "--udid", "U1", "replay", "/x/open.ad", "--keep-session", "--timeout", "60000"]);
  });

  test("replay keeps a usable budget when little scene time is left", () => {
    const budget = (ms: number) => Number(stepArgv({ action: "replay", script: "/a.ad", optional: false }, ctx, ms)?.at(-1));
    expect(budget(20_000)).toBe(10_000);
    expect(budget(90_000)).toBe(60_000);
    expect(budget(500)).toBe(1000);
  });

  test("env values are redacted from tool output", () => {
    expect(redactValues("login failed for s3cret-pw at host", { PW: "s3cret-pw", SHORT: "abc" })).toBe("login failed for [redacted] at host");
  });

  test("typed text is logged by length only", () => {
    expect(describeStep({ action: "type", text: "secret-ish text", optional: false })).toBe("type 15 chars");
    expect(describeStep({ action: "run", argv: ["/Users/me/private/e2e.sh", "--token-file", "/Users/me/.t"], optional: false })).toBe("run e2e.sh (2 args)");
  });
});

describe("runScene", () => {
  const spec = (steps: SceneStep[], timeoutSeconds = 60): SceneSpec => ({ steps, cwd: "/tmp", timeoutSeconds, env: {} });
  const fake = (fail: (argv: string[]) => boolean = () => false) => {
    const calls: { argv: string[]; env: Record<string, string> | undefined; timeoutMs: number | undefined }[] = [];
    const exec = (async (argv: string[], opts: { env?: Record<string, string>; timeoutMs?: number } = {}) => {
      calls.push({ argv, env: opts.env, timeoutMs: opts.timeoutMs });
      return fail(argv) ? { code: 1, stdout: "", stderr: "Selector did not match", timedOut: false } : { code: 0, stdout: "", stderr: "", timedOut: false };
    }) as unknown as typeof import("../skills/app-launch-studio/scripts/lib/run.ts").run;
    return { calls, exec };
  };
  const marks: string[] = [];
  const base = { ...ctx, env: { MAESTRO_SEED_EMAIL: "a@seed.test" }, mark: (e: string, d?: string) => marks.push(`${e} ${d ?? ""}`) };

  test("runs steps in order, marks each, gives Maestro the scenario env, pauses locally", async () => {
    const { calls, exec } = fake();
    const slept: number[] = [];
    marks.length = 0;
    const r = await runScene(
      spec([
        { action: "maestro", flow: "/x/open.yaml", optional: false },
        { action: "type", text: "Hola", optional: false },
        { action: "pause", ms: 700, optional: false },
        { action: "tap", selector: 'id="send"', optional: false },
      ]),
      base,
      exec,
      async (ms) => {
        slept.push(ms);
      },
    );
    expect(r).toMatchObject({ code: 0, timedOut: false });
    expect(calls.map((c) => c.argv[c.argv[0] === "maestro" ? 1 : 3])).toEqual(["test", "type", "press"]);
    expect(calls[0]?.env).toEqual({ MAESTRO_SEED_EMAIL: "a@seed.test", SIMULATOR_UDID: "U1" });
    expect(calls[1]?.env).toEqual({});
    expect(slept).toEqual([700]);
    expect(marks).toEqual(["step.start 1 maestro /x/open.yaml", "step.end 1 ok", "step.start 2 type 4 chars", "step.end 2 ok", "step.start 3 pause 700 ms", "step.end 3 ok", 'step.start 4 tap id="send"', "step.end 4 ok"]);
  });

  test("a failing step stops the scene unless it is optional", async () => {
    const failsWait = fake((argv) => argv.includes("wait"));
    const stopped = await runScene(spec([{ action: "wait", selector: 'id="x"', timeoutMs: 100, optional: false }, { action: "tap", selector: "y", optional: false }]), base, failsWait.exec);
    expect(stopped.code).toBe(1);
    expect(stopped.stderr).toContain('step 1 (wait id="x") failed, exit 1: Selector did not match');
    expect(failsWait.calls.length).toBe(1);

    const carriesOn = fake((argv) => argv.includes("wait"));
    const ok = await runScene(spec([{ action: "waitText", text: "Gasto creado", timeoutMs: 100, optional: true }, { action: "tap", selector: "y", optional: false }]), base, carriesOn.exec);
    expect(ok.code).toBe(0);
    expect(carriesOn.calls.length).toBe(2);
  });

  test("the scene timeout bounds every step and stops before the next, naming it", async () => {
    const { calls, exec } = fake();
    const r = await runScene(spec([{ action: "wait", selector: "x", timeoutMs: 120_000, optional: false }], 2), base, exec);
    expect(r.code).toBe(0);
    expect(calls[0]?.timeoutMs).toBeLessThanOrEqual(2000);
    const late = await runScene(spec([{ action: "tap", selector: "x", optional: false }], 0), base, exec);
    expect(late.code).toBeNull();
    expect(late.stderr).toContain("ran out of its 0s before step 1 (tap x)");
  });

  test("step budgets: Maestro gets the whole scene, typing scales with the text, waits with their timeout", async () => {
    expect(stepBudgetMs({ action: "maestro", flow: "f", optional: false })).toBe(Number.POSITIVE_INFINITY);
    expect(stepBudgetMs({ action: "type", text: "x".repeat(100), delayMs: 500, optional: false })).toBe(100 * 850 + 30_000);
    expect(stepBudgetMs({ action: "wait", selector: "s", timeoutMs: 20_000, optional: false })).toBe(50_000);
    const { calls, exec } = fake();
    await runScene(spec([{ action: "maestro", flow: "/f.yaml", optional: false }], 120), base, exec);
    expect(calls[0]?.timeoutMs).toBeGreaterThan(110_000);
  });

  test("run steps get the scenario env and the whole scene; replay gets no env and a budget that fits", async () => {
    const { calls, exec } = fake();
    await runScene(spec([{ action: "run", argv: ["./e2e.sh"], optional: false }, { action: "replay", script: "/x/a.ad", optional: false }], 100), base, exec);
    expect(calls[0]?.env).toEqual({ MAESTRO_SEED_EMAIL: "a@seed.test", SIMULATOR_UDID: "U1" });
    expect(calls[0]?.timeoutMs).toBeGreaterThan(90_000);
    expect(calls[1]?.env).toEqual({});
    const budget = Number(calls[1]?.argv.at(-1));
    expect(budget).toBeLessThanOrEqual(Math.round((calls[1]?.timeoutMs ?? 0) - 30_000));
    expect(budget).toBeGreaterThan(60_000);
  });

  test("failures say why: a step's own timeout, or a tool that could not start", async () => {
    const timedOut = (async () => ({ code: null, stdout: "", stderr: "", timedOut: true })) as unknown as Parameters<typeof runScene>[2];
    const r1 = await runScene(spec([{ action: "tap", selector: "x", optional: false }]), base, timedOut);
    expect(r1.stderr).toMatch(/step 1 \(tap x\) failed, timed out after 30s/);
    const missing = (async () => ({ code: null, stdout: "", stderr: "", timedOut: false, error: "ENOENT: maestro" })) as unknown as Parameters<typeof runScene>[2];
    const r2 = await runScene(spec([{ action: "maestro", flow: "/f.yaml", optional: false }]), base, missing);
    expect(r2.stderr).toContain("could not start: ENOENT: maestro");
    expect(r2.code).toBe(1);
  });
});
