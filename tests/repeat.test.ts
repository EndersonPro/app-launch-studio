import { describe, expect, test } from "bun:test";
import { compareTakes, parseSsim, stepTimes, type TakeEvent } from "../skills/app-launch-studio/scripts/lib/repeat.ts";

/** A scene take: steps of the given durations, back to back, each ok unless named in `failed`. */
function take(durations: number[], failed: number[] = []): TakeEvent[] {
  const events: TakeEvent[] = [{ t: 0, event: "record.ready" }];
  let t = 1;
  durations.forEach((d, i) => {
    events.push({ t, event: "step.start", detail: `${i + 1} wait id="draft"` });
    t += d;
    events.push({ t, event: "step.end", detail: `${i + 1} ${failed.includes(i + 1) ? "failed (exit 1), optional" : "ok"}` });
    events.push({ t, event: "step.point", detail: `${i + 1} 10,20` });
  });
  return events;
}

const same = { start: 0.995, end: 0.99 };

describe("repeat check", () => {
  test("step times come from step.start and step.end; points are ignored", () => {
    expect(stepTimes(take([0.5, 2]))).toEqual([
      { index: 1, label: 'wait id="draft"', seconds: 0.5, ok: true },
      { index: 2, label: 'wait id="draft"', seconds: 2, ok: true },
    ]);
    expect(stepTimes(take([1], [1]))[0]?.ok).toBe(false);
  });

  test("the same pace and frames are stable", () => {
    const report = compareTakes({ events: take([0.4, 3, 1]), activeSeconds: 6 }, { events: take([0.7, 3.4, 1.1]), activeSeconds: 6.6 }, same);
    expect(report).toMatchObject({ stable: true, reasons: [], active: [6, 6.6] });
    expect(report.steps[1]?.seconds).toEqual([3, 3.4]);
    // Float noise from subtracting change times never reaches the report.
    expect(compareTakes({ events: [], activeSeconds: 2.1019999999999985 }, { events: [], activeSeconds: 2.083 }, same).active).toEqual([2.102, 2.083]);
  });

  test("a live wait is named with its step", () => {
    const report = compareTakes({ events: take([0.4, 1.2]), activeSeconds: 5 }, { events: take([0.4, 4.1]), activeSeconds: 8 }, same);
    expect(report.stable).toBe(false);
    expect(report.reasons).toEqual([
      'step 2 (wait id="draft") took 1.2s then 4.1s: a live wait (network, AI, loading) sets its pace',
      "the screen moved for 5s then 8s",
    ]);
  });

  test("long steps get a proportional slack", () => {
    // 20% of 10 s is 2 s: a 1.5 s difference on a long step is noise.
    expect(compareTakes({ events: take([10]), activeSeconds: null }, { events: take([11.5]), activeSeconds: null }, same).stable).toBe(true);
  });

  test("a step that fails in one take, or runs in one take only, is reported", () => {
    const flaky = compareTakes({ events: take([1, 1]), activeSeconds: null }, { events: take([1, 1], [2]), activeSeconds: null }, same);
    expect(flaky.reasons[0]).toContain("passed then failed");
    const short = compareTakes({ events: take([1, 1]), activeSeconds: null }, { events: take([1]), activeSeconds: null }, same);
    expect(short.reasons).toEqual(['step 2 (wait id="draft") ran in one take only']);
  });

  test("different first or last frames point at the reset or the data", () => {
    const report = compareTakes({ events: [], activeSeconds: 3 }, { events: [], activeSeconds: 3 }, { start: 0.9, end: 0.85 });
    expect(report.reasons).toEqual([
      "the first frame differs (similarity 0.9): the reset does not land on the same screen or data",
      "the last frame differs (similarity 0.85): data, dates or content are not fixed",
    ]);
    // Frames that could not be measured do not decide anything.
    expect(compareTakes({ events: [], activeSeconds: 3 }, { events: [], activeSeconds: 3 }, { start: null, end: null }).stable).toBe(true);
  });

  test("a command scenario compares its whole run", () => {
    const run = (s: number) => ({ events: [], activeSeconds: null, commandSeconds: s });
    expect(compareTakes(run(4), run(4.4), same).stable).toBe(true);
    expect(compareTakes(run(4), run(9), same).reasons).toEqual(["the scenario ran for 4s then 9s: a live wait (network, AI, loading) sets its pace"]);
  });

  test("reads the detail scene.ts writes", () => {
    // The format runScene marks: "<n> <step>" on start, "<n> ok" or "<n> failed (…)" on end.
    const events = [
      { t: 1, event: "step.start", detail: '1 type "Taxi al aeropuerto"' },
      { t: 3.2, event: "step.end", detail: "1 ok" },
      { t: 3.2, event: "step.start", detail: '2 wait id="e2e_draft_amount"' },
      { t: 13.2, event: "step.end", detail: "2 failed (timed out after 10s), optional" },
    ];
    expect(stepTimes(events)).toEqual([
      { index: 1, label: 'type "Taxi al aeropuerto"', seconds: 2.2, ok: true },
      { index: 2, label: 'wait id="e2e_draft_amount"', seconds: 10, ok: false },
    ]);
  });

  test("parses ffmpeg's SSIM summary", () => {
    expect(parseSsim("[Parsed_ssim_4 @ 0x1] SSIM Y:0.991 (20.4) U:0.99 V:0.99 All:0.987654 (19.1)")).toBe(0.988);
    expect(parseSsim("no summary")).toBeNull();
  });
});
