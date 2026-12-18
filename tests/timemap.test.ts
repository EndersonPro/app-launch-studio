import { describe, expect, test } from "bun:test";
import { cutsFor, rawPieces, removedSeconds, stillsFrom, toRaw, toTight } from "../skills/app-launch-studio/scripts/lib/timemap.ts";

describe("stills and cuts", () => {
  test("stills are the gaps between visual changes inside the window", () => {
    expect(stillsFrom([11, 11.1, 13, 13.2, 17, 30], { from: 10, to: 20 }, 0.5)).toEqual([
      { from: 10, to: 11 },
      { from: 11.1, to: 13 },
      { from: 13.2, to: 17 },
      { from: 17, to: 20 },
    ]);
  });

  test("cuts keep maxStill of each inner still, half on each side, and leave the window edges alone", () => {
    const stills = [
      { from: 10, to: 11 },
      { from: 11.1, to: 13 },
      { from: 13.2, to: 17 },
      { from: 17, to: 20 },
    ];
    expect(cutsFor(stills, 1, { from: 10, to: 20 })).toEqual([
      { from: 11.6, to: 12.5 },
      { from: 13.7, to: 16.5 },
    ]);
    // Stills touching either window edge are never cut, however long.
    expect(cutsFor([{ from: 10, to: 15 }, { from: 16, to: 20 }], 1, { from: 10, to: 20 })).toEqual([]);
    // A still that is only a little over maxStill is not worth a cut.
    expect(cutsFor([{ from: 12, to: 13.2 }], 1, { from: 10, to: 20 })).toEqual([]);
  });
});

describe("time map", () => {
  const cuts = [
    { from: 12, to: 13 },
    { from: 15, to: 17 },
  ];

  test("raw to tight and back", () => {
    expect(toTight(cuts, 11)).toBe(11);
    expect(toTight(cuts, 12.5)).toBe(12); // inside a cut: the cut point
    expect(toTight(cuts, 14)).toBe(13);
    expect(toTight(cuts, 18)).toBe(15);
    expect(toRaw(cuts, 13)).toBe(14);
    expect(toRaw(cuts, 15)).toBe(18);
    expect(toRaw(cuts, 12)).toBe(13);
    for (const t of [10, 11.5, 13.2, 14.9, 17.5, 20]) expect(toRaw(cuts, toTight(cuts, t))).toBe(t);
    expect(removedSeconds(cuts)).toBe(3);
    expect(toTight(undefined, 5)).toBe(5);
  });

  test("rawPieces splits a tight span at the cuts", () => {
    // Tight 11..16 = raw 11..12, 13..15, 17..18.
    expect(rawPieces(cuts, 11, 5)).toEqual([
      { raw: 11, tight: 11, length: 1 },
      { raw: 13, tight: 12, length: 2 },
      { raw: 17, tight: 14, length: 2 },
    ]);
    expect(rawPieces([], 3, 2)).toEqual([{ raw: 3, tight: 3, length: 2 }]);
    // A span starting a hair before a cut point gives no sliver clip: it folds into the next piece.
    const sliver = rawPieces(cuts, 11.995, 2);
    expect(sliver.every((p) => p.length >= 0.02)).toBe(true);
    expect(sliver.reduce((s, p) => s + p.length, 0)).toBeCloseTo(2, 6);
    expect(sliver).toEqual([{ raw: 12.995, tight: 11.995, length: 2 }]);
    // The pieces always add up to the span.
    const pieces = rawPieces(cuts, 10.5, 7.25);
    expect(pieces.reduce((s, p) => s + p.length, 0)).toBeCloseTo(7.25, 6);
  });
});

describe("change detection output", () => {
  test("parseChangeScores pairs each frame time with its scene score", async () => {
    const { parseChangeScores, CHANGE_SCORE } = await import("../skills/app-launch-studio/scripts/lib/media.ts");
    const text = "frame:0    pts:0       pts_time:0\nlavfi.scene_score=0.000000\nframe:1    pts:1101    pts_time:9.068333\nlavfi.scene_score=0.011395\nframe:2    pts:1102    pts_time:9.085\nlavfi.scene_score=0.000001\n";
    const frames = parseChangeScores(text);
    expect(frames).toEqual([
      { t: 0, score: 0 },
      { t: 9.068333, score: 0.011395 },
      { t: 9.085, score: 0.000001 },
    ]);
    expect(frames.filter((f) => f.score > CHANGE_SCORE).map((f) => f.t)).toEqual([9.068333]);
  });
});
