import { describe, expect, test } from "bun:test";
import type { TimedBeat } from "../skills/app-launch-studio/scripts/lib/compose.ts";
import { MIN_KEY_GAP, mixWav, planSfx, prng, SAMPLE_RATE, sfxHash, synth, thin } from "../skills/app-launch-studio/scripts/lib/sfx.ts";

describe("synthesis", () => {
  test("is deterministic", () => {
    const a = prng(3);
    const b = prng(3);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
    expect(synth("typing", 2)).toEqual(synth("typing", 2));
    expect(synth("typing", 1)).not.toEqual(synth("typing", 2));
    expect(mixWav([{ kind: "tap", time: 0.5, variant: 0, gain: 0.6 }], 1)).toEqual(mixWav([{ kind: "tap", time: 0.5, variant: 0, gain: 0.6 }], 1));
  });

  test("sounds are short and bounded", () => {
    for (const kind of ["typing", "tap", "whoosh"] as const) {
      const s = synth(kind, 0);
      expect(s.length).toBeGreaterThan(0);
      expect(s.length).toBeLessThanOrEqual(0.7 * SAMPLE_RATE);
      expect(Math.max(...s.map(Math.abs))).toBeLessThan(2);
      expect(Math.max(...s.map(Math.abs))).toBeGreaterThan(0.05);
    }
  });

  test("mixWav writes a mono 16-bit PCM WAV of the right length, silent where nothing plays", () => {
    const wav = mixWav([{ kind: "typing", time: 1, variant: 0, gain: 1 }], 2);
    const view = new DataView(wav.buffer);
    expect(new TextDecoder().decode(wav.slice(0, 4))).toBe("RIFF");
    expect(new TextDecoder().decode(wav.slice(8, 16))).toBe("WAVEfmt ");
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(SAMPLE_RATE);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(2 * SAMPLE_RATE * 2);
    expect(wav.length).toBe(44 + 2 * SAMPLE_RATE * 2);
    const sample = (t: number) => view.getInt16(44 + Math.round(t * SAMPLE_RATE) * 2, true);
    expect(sample(0.5)).toBe(0);
    expect(Math.abs(sample(1.001))).toBeGreaterThan(0);
  });

  test("events past the end are cut, not written past the buffer", () => {
    const wav = mixWav([{ kind: "whoosh", time: 0.9, variant: 0, gain: 1 }], 1);
    expect(wav.length).toBe(44 + SAMPLE_RATE * 2);
  });
});

describe("thin", () => {
  test("keeps clicks at least MIN_KEY_GAP apart", () => {
    const times = Array.from({ length: 30 }, (_, i) => 10 + i / 30);
    const out = thin(times);
    for (let i = 1; i < out.length; i++) expect((out[i] as number) - (out[i - 1] as number)).toBeGreaterThanOrEqual(MIN_KEY_GAP - 1e-9);
    expect(out[0]).toBe(10);
    expect(thin([3, 1, 2])).toEqual([1, 2, 3]);
  });
});

describe("planSfx", () => {
  // Capture action 10..20 s; the demo beat (6 s, anchor start, offset 2) shows 12..18 at film 3..9.
  const captures = { s1: { file: "/x/s1.mp4", width: 100, height: 200, trimIn: 10, trimOut: 20 } };
  const timeline: TimedBeat[] = [
    { beat: { id: "hook", kind: "hook", seconds: 3 }, start: 0, duration: 3 },
    { beat: { id: "demo", kind: "demo", scenario: "s1", seconds: 6, anchor: "start", offset: 2 }, start: 3, duration: 6 },
    { beat: { id: "cta", kind: "cta", seconds: 2 }, start: 9, duration: 2 },
  ];

  test("maps detected keystrokes from capture time to film time, thinned", async () => {
    const calls: unknown[] = [];
    const detect = async (file: string, from: number, to: number, band?: number[]) => {
      calls.push([file, from, to, band]);
      return [13, 13.02, 13.1, 13.2, 19]; // 19 is outside what the beat shows
    };
    const { events, warnings } = await planSfx([{ kind: "typing", scenario: "s1", at: 12.5, until: 19.5, band: [0.4, 0.6] }], timeline, captures, detect);
    expect(warnings).toEqual([]);
    expect(calls).toEqual([["/x/s1.mp4", 12.5, 19.5, [0.4, 0.6]]]);
    expect(events.map((e) => e.time)).toEqual([4, 4.1, 4.2]);
    expect(events.every((e) => e.kind === "typing" && e.gain > 0 && e.gain <= 0.6)).toBe(true);
  });

  test("falls back to an even patter when nothing is detected", async () => {
    const { events, warnings } = await planSfx([{ kind: "typing", scenario: "s1", at: 13, until: 13.5 }], timeline, captures, async () => []);
    expect(events.length).toBe(6);
    expect(warnings.join()).toContain("no change detected in band [0, 1]");
    expect(events[0]?.time).toBe(4);
  });

  test("taps follow the capture, whooshes lead into a beat's cut, cues outside the film are dropped", async () => {
    const { events, warnings } = await planSfx(
      [
        { kind: "whoosh", beat: "hook" }, // opens the film: nothing to lead into
        { kind: "tap", scenario: "s1", at: 14, volume: 1 },
        { kind: "tap", scenario: "s1", at: 11 }, // before the segment
        { kind: "whoosh", beat: "cta" },
        { kind: "whoosh", beat: "nope" },
        { kind: "tap", scenario: "other", at: 1 },
      ],
      timeline,
      captures,
      async () => [],
    );
    expect(events.map((e) => [e.kind, e.time, e.gain])).toEqual([
      ["tap", 5, 1],
      ["whoosh", 8.9, 0.6], // 0.1 s ahead: it swells through the cross-fade
    ]);
    expect(warnings.join()).toContain('whoosh on beat "hook": it opens the film');
  });

  test("sounds follow the dead-time cuts like the picture", async () => {
    const cut = { s1: { ...captures.s1, cuts: [{ from: 12.5, to: 13.5 }] } };
    const { events } = await planSfx([{ kind: "tap", scenario: "s1", at: 14 }, { kind: "tap", scenario: "s1", at: 13 }], timeline, cut, async () => []);
    // Beat shows tight 12..18 at film 3..9; raw 14 = tight 13 = film 4; raw 13 is inside the cut: never on screen, silent.
    expect(events.map((e) => e.time)).toEqual([4]);
    // A typing patter across a cut does not pile its clicks at the cut point.
    const typing = await planSfx([{ kind: "typing", scenario: "s1", at: 12, until: 14 }], timeline, cut, async () => []);
    const times = typing.events.map((e) => e.time);
    for (let i = 1; i < times.length; i++) expect((times[i] as number) - (times[i - 1] as number)).toBeGreaterThanOrEqual(0.07 - 1e-9);
    expect(times.every((t) => t < 3.5 - 1e-9 || t >= 3.5)).toBe(true);
  });

  test("nothing sounds over a held end frame", async () => {
    // Capture action 10..14 s; a 6 s beat plays 4 s and holds the end frame for 2 s (film 3..7, hold 7..9).
    const held = { s1: { file: "/x/s1.mp4", width: 100, height: 200, trimIn: 10, trimOut: 14, endFrame: "/x/end.png" } };
    const hold: TimedBeat[] = [{ beat: { id: "demo", kind: "demo", scenario: "s1", seconds: 6 }, start: 3, duration: 6 }];
    const { events } = await planSfx([{ kind: "typing", scenario: "s1", at: 13.5, until: 20 }], hold, held, async () => [13.5, 13.9, 15, 16]);
    expect(events.map((e) => e.time)).toEqual([6.5, 6.9]);
  });

  test("sfxHash changes with the events", () => {
    const a = sfxHash([{ kind: "tap", time: 1, variant: 0, gain: 0.6 }]);
    expect(sfxHash([{ kind: "tap", time: 1, variant: 0, gain: 0.6 }])).toBe(a);
    expect(sfxHash([{ kind: "tap", time: 1.1, variant: 0, gain: 0.6 }])).not.toBe(a);
    expect(sfxHash([])).not.toBe(a);
  });
});
