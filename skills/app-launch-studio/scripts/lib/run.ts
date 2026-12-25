/**
 * Runs an external command from an argv array (never through a shell), with an explicit
 * working directory, a timeout, and the cleaned tool environment.
 *
 * Every command runs in its own process group. When the command exits, whatever it left
 * running in that group is stopped too: a step must finish its work, not leave daemons
 * behind. When this process is interrupted, what onInterrupt registered is undone and live
 * groups are stopped before it exits.
 */
import { toolEnv } from "./env.ts";

export interface RunOptions {
  cwd?: string;
  timeoutMs?: number;
  /** Extra variables, merged over this process's environment and then cleaned (paid keys removed, telemetry off). */
  env?: Record<string, string>;
}

export interface RunResult {
  /** Exit code, or null when the process was killed or could not start. */
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** Set when the executable could not be started (for example, not on PATH). */
  error?: string;
}

/** How long output may keep flowing after the command itself exited. */
const DRAIN_GRACE_MS = 500;
const KILL_ESCALATION_MS = 1000;

const liveGroups = new Set<number>();
let handlersInstalled = false;
const cleanups = new Set<() => Promise<void>>();
let interrupted = false;
/** The most an interrupted run waits for its cleanups. */
const CLEANUP_MS = 20_000;

/** Once interrupted, nothing new may start: whoever asks waits here until the process exits. */
export async function stopIfInterrupted(): Promise<void> {
  if (interrupted) await new Promise(() => {});
}

/**
 * Something that must be undone if this process is interrupted (a recording running inside a
 * daemon, a session holding the simulator). Returns how to forget it once it is done.
 */
export function onInterrupt(cleanup: () => Promise<void>): () => void {
  installCleanupHandlers();
  cleanups.add(cleanup);
  return () => void cleanups.delete(cleanup);
}

function installCleanupHandlers(): void {
  if (handlersInstalled) return;
  handlersInstalled = true;
  process.on("exit", () => {
    for (const pid of liveGroups) killGroup(pid, "SIGKILL");
  });
  for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]] as const) {
    process.on(signal, () => {
      const leave = () => {
        for (const pid of liveGroups) killGroup(pid, "SIGTERM");
        process.exit(code);
      };
      // A second signal does not wait.
      if (interrupted || cleanups.size === 0) return leave();
      interrupted = true;
      setTimeout(leave, CLEANUP_MS);
      // Newest first: a recording ends before the session it runs in.
      void (async () => {
        for (const cleanup of [...cleanups].reverse()) await cleanup().catch(() => {});
      })().then(leave);
    });
  }
}

export async function run(argv: readonly string[], options: RunOptions = {}): Promise<RunResult> {
  if (argv.length === 0) throw new Error("run() needs a command");
  installCleanupHandlers();
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn([...argv], {
      cwd: options.cwd ?? process.cwd(),
      env: toolEnv({ ...process.env, ...options.env }),
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      detached: true,
    });
  } catch (error) {
    return { code: null, stdout: "", stderr: "", timedOut: false, error: (error as Error).message };
  }
  const pid = proc.pid;
  liveGroups.add(pid);

  let timedOut = false;
  let escalation: ReturnType<typeof setTimeout> | undefined;
  const timer =
    options.timeoutMs === undefined
      ? undefined
      : setTimeout(() => {
          timedOut = true;
          killGroup(pid, "SIGTERM");
          // Escalate if something in the group ignores SIGTERM.
          escalation = setTimeout(() => killGroup(pid, "SIGKILL"), KILL_ESCALATION_MS);
        }, options.timeoutMs);

  const stdoutP = collect(proc.stdout as ReadableStream<Uint8Array>);
  const stderrP = collect(proc.stderr as ReadableStream<Uint8Array>);
  const code = await proc.exited;
  if (timer) clearTimeout(timer);

  // The command is done. Stop anything it left in its group (which may hold our pipes
  // open), then give the output a short grace period to arrive.
  killGroup(pid, "SIGTERM");
  const late = setTimeout(() => killGroup(pid, "SIGKILL"), DRAIN_GRACE_MS);
  const [stdout, stderr] = await Promise.all([stdoutP.finish(DRAIN_GRACE_MS * 2), stderrP.finish(DRAIN_GRACE_MS * 2)]);
  clearTimeout(late);
  if (escalation) clearTimeout(escalation);
  liveGroups.delete(pid);
  return { code: timedOut ? null : code, stdout, stderr, timedOut };
}

export interface Started {
  pid: number;
  /** Resolves with the exit code when the process ends. */
  exited: Promise<number>;
  /** Output so far. */
  output(): { stdout: string; stderr: string };
  /** The exit code if the process already ended on its own, else undefined. */
  exitCode(): number | undefined;
  /** Resolves true once `pattern` shows up in stdout or stderr, false if the process exits or `timeoutMs` passes first. */
  waitFor(pattern: RegExp, timeoutMs: number): Promise<boolean>;
  /**
   * Sends `signal` to the process (not its group, so a recorder can finalize), waits up to
   * `graceMs`, then kills the whole group. Resolves with the exit code, or null if killed.
   */
  stop(signal: NodeJS.Signals, graceMs: number): Promise<number | null>;
}

/** Starts a long-running command (a recorder, for example) under the same rules as run(). */
export function start(argv: readonly string[], options: Omit<RunOptions, "timeoutMs"> = {}): Started {
  if (argv.length === 0) throw new Error("start() needs a command");
  installCleanupHandlers();
  const proc = Bun.spawn([...argv], {
    cwd: options.cwd ?? process.cwd(),
    env: toolEnv({ ...process.env, ...options.env }),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    detached: true,
  });
  const pid = proc.pid;
  liveGroups.add(pid);
  let stdout = "";
  let stderr = "";
  const listeners = new Set<() => void>();
  const pump = async (stream: ReadableStream<Uint8Array>, onText: (t: string) => void) => {
    const decoder = new TextDecoder();
    try {
      for await (const chunk of stream) {
        onText(decoder.decode(chunk, { stream: true }));
        for (const l of listeners) l();
      }
    } catch {
      // Stream torn down.
    }
  };
  void pump(proc.stdout as ReadableStream<Uint8Array>, (t) => (stdout += t));
  void pump(proc.stderr as ReadableStream<Uint8Array>, (t) => (stderr += t));
  let exitCode: number | undefined;
  const exited = proc.exited.then((code) => {
    exitCode = code;
    liveGroups.delete(pid);
    for (const l of listeners) l();
    return code;
  });

  return {
    pid,
    exited,
    output: () => ({ stdout, stderr }),
    exitCode: () => exitCode,
    waitFor(pattern, timeoutMs) {
      return new Promise((resolve) => {
        const check = () => {
          if (pattern.test(stdout) || pattern.test(stderr)) return done(true);
          if (exitCode !== undefined) return done(false);
        };
        const timer = setTimeout(() => done(false), timeoutMs);
        const done = (value: boolean) => {
          clearTimeout(timer);
          listeners.delete(check);
          resolve(value);
        };
        listeners.add(check);
        check();
      });
    },
    async stop(signal, graceMs) {
      if (exitCode !== undefined) return exitCode;
      try {
        process.kill(pid, signal);
      } catch {
        // Already gone.
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const result = await Promise.race([exited, new Promise<null>((r) => (timer = setTimeout(() => r(null), graceMs)))]);
      if (timer) clearTimeout(timer);
      // Stop anything the process left in its group (and the process itself if it ignored the signal).
      killGroup(pid, "SIGKILL");
      liveGroups.delete(pid);
      return result;
    },
  };
}

/** Reads a stream in the background; `finish` returns what arrived, waiting at most `graceMs` for the end. */
function collect(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  const done = (async () => {
    try {
      for (;;) {
        const { value, done: end } = await reader.read();
        if (end) break;
        text += decoder.decode(value, { stream: true });
      }
    } catch {
      // Stream torn down: keep what we have.
    }
  })();
  return {
    async finish(graceMs: number): Promise<string> {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([done, new Promise((r) => (timer = setTimeout(r, graceMs)))]);
      if (timer) clearTimeout(timer);
      reader.cancel().catch(() => {});
      return text + decoder.decode();
    },
  };
}

/** Signals a whole process group; a group that already exited is not an error. */
export function killGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // ESRCH: nothing left to stop.
  }
}

/** Compares dotted numeric versions: -1, 0 or 1. Missing parts count as 0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** First x.y or x.y.z version in a string, or null. */
export function extractVersion(text: string): string | null {
  return /(\d+\.\d+(?:\.\d+)?)/.exec(text)?.[1] ?? null;
}

/** Replaces env values (4+ chars) in tool output, so a script that echoes a secret does not leak it into errors. */
export function redactValues(text: string, env: Record<string, string>): string {
  let out = text;
  for (const v of Object.values(env).sort((a, b) => b.length - a.length)) if (v.length >= 4) out = out.split(v).join("[redacted]");
  return out;
}

/** A line naming a failure (not "0 failed", "0 errors" or a passing summary). */
const FAILURE_LINE = /\bFAILED\b|\b[A-Za-z]*Error:|\berror:|Assertion|\bfailed\b/;
const NOT_FAILURE = /\b0 (failed|errors?)\b/i;
/** Longest line kept from tool output in a message. */
const MAX_LINE = 300;

/**
 * The last `n` lines of tool output that say something: ANSI escapes, box drawing, rules
 * and blank lines are dropped, long lines are cut, and the last line naming a failure leads
 * when the tail does not already hold it (tools print advice after the error).
 */
export function meaningfulTail(text: string, n: number): string {
  const lines = text
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
    .split(/\r?\n|\r/)
    // Boxed text is a banner (Maestro's cloud ad), not the error: drop the whole box.
    .filter((l) => !/^\s*[│┃║╭╮╰╯┏┓┗┛╔╗╚╝]/.test(l))
    .map((l) => l.replace(/[─━═]/g, "").trim())
    .filter((l) => /[\p{L}\p{N}]/u.test(l))
    // Said on stdout and again on stderr: once is enough.
    .filter((l, i, all) => all.lastIndexOf(l) === i)
    .map((l) => (l.length > MAX_LINE ? `${l.slice(0, MAX_LINE)}…` : l));
  const tail = lines.slice(-n);
  const failure = lines.findLast((l) => FAILURE_LINE.test(l) && !NOT_FAILURE.test(l));
  return (failure && !tail.includes(failure) ? [failure, ...tail] : tail).join(" | ");
}

