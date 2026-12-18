import { describe, expect, test } from "bun:test";
import { PAID_PROVIDER_KEYS, TELEMETRY_OFF, toolEnv } from "../skills/app-launch-studio/scripts/lib/env.ts";

describe("toolEnv", () => {
  test("removes paid-provider keys, including any HEYGEN_* variable", () => {
    const base: Record<string, string> = { PATH: "/usr/bin", HEYGEN_SOMETHING_NEW: "x" };
    for (const key of PAID_PROVIDER_KEYS) base[key] = "secret";
    const env = toolEnv(base);
    for (const key of PAID_PROVIDER_KEYS) expect(env[key]).toBeUndefined();
    expect(env.HEYGEN_SOMETHING_NEW).toBeUndefined();
    expect(env.PATH).toBe("/usr/bin");
  });

  test("forces telemetry off even when the caller set it on", () => {
    const env = toolEnv({ DO_NOT_TRACK: "0", HYPERFRAMES_NO_TELEMETRY: "0" });
    expect(env).toMatchObject(TELEMETRY_OFF);
  });

  test("does not mutate its input", () => {
    const base = { GEMINI_API_KEY: "secret" };
    toolEnv(base);
    expect(base.GEMINI_API_KEY).toBe("secret");
  });
});
