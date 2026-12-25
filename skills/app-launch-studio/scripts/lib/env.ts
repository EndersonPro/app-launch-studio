/**
 * Environment for every external tool we launch (agent-device, e2e, Cargo, ffmpeg...).
 *
 * Tools may turn a paid provider on by themselves when they find its key, so those keys never
 * reach them. This only cleans the process environment: a `.env` file in the working directory
 * can still carry them, and doctor checks for that separately.
 */

/** Keys that would let a tool spend money or send media to a third party. */
export const PAID_PROVIDER_KEYS = [
  "HEYGEN_API_KEY",
  "HEYGEN_ACCESS_TOKEN",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "ELEVENLABS_API_KEY",
  "XI_API_KEY",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "STABILITY_API_KEY",
  "REPLICATE_API_TOKEN",
  "FAL_KEY",
] as const;

export const TELEMETRY_OFF = {
  DO_NOT_TRACK: "1",
  DISABLE_TELEMETRY: "1",
} as const;

type Env = Record<string, string | undefined>;

const BLOCKED = new Set<string>(PAID_PROVIDER_KEYS);

/** True for a variable that must never reach a tool. */
export function isPaidProviderKey(key: string): boolean {
  return BLOCKED.has(key) || key.startsWith("HEYGEN_");
}

/** A copy of `base` without paid-provider keys and with telemetry disabled. */
export function toolEnv(base: Env = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined || isPaidProviderKey(key)) continue;
    env[key] = value;
  }
  return { ...env, ...TELEMETRY_OFF };
}
