# Workflow: sample

Render a short, real sample of each concept so the owner chooses after seeing them, then record
the approval. You need passing concepts (the concept workflow) and captures of the scenarios
their first demo beats use (`scripts/capture.ts`).

## Steps

1. Capture, if you have not already. Unchanged captures are reused.

   ```sh
   bun scripts/capture.ts <app-root|app.yaml>
   ```

2. Render the samples:

   ```sh
   bun scripts/sample.ts <production-dir> [--concept <id>]...
   ```

   Each sample is about 8 s at 1280×720 and 30 fps. It contains:

   - the hook (≤2 s),
   - the first demo beat, cut from the end of the real action so the result is kept,
   - the CTA (≤2 s).

   It is composed into an editable HyperFrames project (`samples/<id>/`), linted, rendered
   locally, checked with ffprobe, and written to:

   - `samples/<id>.mp4`;
   - `samples/<id>.png`, a contact sheet of 8 frames.

   Unchanged samples are reused. Pass `--force` to render again.
3. **Look at every contact sheet before you show anything.** A sample that renders is not
   automatically a good sample. Check:

   - readable text, with nothing cut off or overlapping the device;
   - the right brand colours and type;
   - the real UI showing the benefit the copy claims;
   - no private data;
   - no frozen or blank stretches.

   If something is off, fix the concept or the capture and render again.
4. Show the owner the three samples (the MP4s and the sheets), with one line each on what makes
   them different.
5. When the owner chooses, in their own words, record the approval:

   ```sh
   bun scripts/concept.ts approve <production-dir> <concept-id> --by "owner via chat"
   ```

   The owner may combine or adjust concepts instead. Then edit concepts.yaml, run
   `concept.ts check`, render that sample again, and ask again.

## Notes

- Rendering is local and free: the pinned HyperFrames CLI runs with paid-provider keys stripped
  and telemetry off. GSAP is fetched once with `npm pack gsap@3.15.0` into
  `~/.cache/app-launch-studio/`.
- The sample shows the copy as it is now. Editing copy later does not affect the approval.
- Samples carry the concept's sound effects and music, when it has them.
