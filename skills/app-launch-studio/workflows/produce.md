# Workflow: produce

Render the approved concept as the full launch film in 16:9 and 9:16, plus a short 9:16 cut
for social feeds, and check each. This needs
an approval recorded with `concept.ts approve` after the owner saw the sample.

## Steps

1. Make sure every scenario the concept's beats use has been captured. produce never captures
   anything:

   ```sh
   bun scripts/capture.ts <app-root|app.yaml>
   ```

2. Produce:

   ```sh
   bun scripts/produce.ts <production-dir> [--format landscape|portrait|social]... [--force]
   ```

   produce refuses in three cases:

   - there is no approval;
   - the approved concept's style block changed after approval (it says so: get a new sample
     and a new approval);
   - a capture is missing.

   Formats: `landscape` (1920×1080) and `portrait` (1080×1920) are the full film; `social`
   (1080×1920) is a cut of `production.socialSeconds` (default 15 s) for Reels, TikTok and
   Shorts: the hook (≤2 s), every demo and proof beat shortened in proportion and anchored on
   its result, and the CTA (≤2.5 s). A concept and app.yaml list the formats they want
   (default: all three).

   In every format, dead time in the recordings is cut: a stretch with no visual change
   inside the action (the app saving, a toast on its way) keeps at most 1 s (measured
   rhythm; 1.25 s calm, 0.8 s brisk; 40% less in the social cut) and jumps over the rest,
   so the film never looks slow and the next change does not land as a jolt. Zooms and
   sound cues follow the same cuts. The stills are found once per capture
   (`captures/<id>/analysis.json`).

   For each format, it composes the film into `exports/<format>/` (an editable HyperFrames
   project), lints it, and renders it at delivery quality and 30 fps to
   `exports/<concept>-<format>.mp4`. Then it runs QA:

   - resolution, duration, constant frame rate and H.264, from ffprobe;
   - no black over 0.5 s;
   - no frozen picture over 3 s;
   - with sound effects: an audio stream whose peak is above -30 dB; with music, also a mean
     above -50 dB.

   The reports go to `quality/<format>.json`, with contact sheets in `quality/<format>.png`, and
   a summary in `QUALITY.md`.
3. Review the contact sheets and the videos with the human checklist in QUALITY.md: legibility
   on a phone, brand, claims, private data, safe areas. Passing the automatic QA does not make
   a video good. Say what you checked and what is still for the owner to check.
4. Deliver: the two MP4s, the editable projects and QUALITY.md. Do not publish anything.

## Changing things after approval

- **Copy, CTA, music, sound effects** (`copy` and `audio` in concepts.yaml): run produce again. The exports
  re-render; captures and the approval stay.
- **Style** (`style` block): `concept.ts check` revokes the approval. Go back to the sample
  workflow.
- **The app or a flow changed:** run capture again (only changed scenarios re-record), then
  produce.

Unchanged exports are reused. Pass `--force` to render again anyway.
