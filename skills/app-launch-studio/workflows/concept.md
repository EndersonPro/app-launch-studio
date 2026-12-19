# Workflow: concept

Propose three clearly different creative directions for a production. Write them to
`productions/<id>/concepts.yaml`, next to app.yaml. You need onboard to be done first:
PRODUCT.md, DESIGN.md and a valid app.yaml with captured or capturable scenarios.

## Steps

1. Read PRODUCT.md (benefits, what can be shown, claims that are not allowed), DESIGN.md
   (palette, type, motion, what the brand rejects) and `references/creative-direction.md`.
2. Write `BRIEF.md` in the production dir. It has a few lines: goal, channel, audience,
   language, length (30–45 s for a launch film) and the scenarios available.
3. Draft three concepts. Recommend them, do not just ask. Base each one on the product category,
   audience, brand, value proposition, the footage you have, the goal and the channel. Make them
   differ in substance: a different structure, rhythm, composition or device treatment, not only
   different words.
4. Fill in every field in concepts.yaml (format below). The `style` block decides how it looks.
   `copy` and `audio` stay outside the approval hash.
5. Check:

   ```sh
   bun scripts/concept.ts check <production-dir>
   ```

   Fix every error. The check fails when:

   - there are not 3 concepts;
   - two concepts differ in fewer than 3 style fields (palettes count as different only when the
     ground or the accent visibly moves, and beats only when their sequence changes, not their
     seconds);
   - the beats do not fit the structure, or the beat list does not end on a cta;
   - text lacks contrast (ink on ground below 4.5:1);
   - a headline has more than one emphasized word;
   - copy breaks a `copyRules` pattern.

   Warnings tell you how a demo beat compares with the real action window of its capture. When a
   beat is shorter than the window, the start is cut and the end, where the result shows, is kept.
6. Present the three concepts to the owner: name, premise, why it fits, structure, look, risks.
   Then go to the sample workflow, so the owner chooses after seeing real samples, not from
   descriptions.

## concepts.yaml

```yaml
schemaVersion: 1
productionType: launch-film
copyRules:                         # from PRODUCT.md: naming rules and claims that are not allowed
  forbidden:
    - { pattern: "\\bClari\\b(?!:)", reason: "always the full name" }   # case-insensitive
concepts:
  - id: editorial-print            # [a-z0-9-]
    name: Edición impresa
    premise: …                     # one or two sentences
    argument: …                    # the commercial argument
    whyItFits: …                   # tie it to PRODUCT.md and DESIGN.md
    audience: …
    hookIdea: …
    captureTreatment: …            # how the real footage is shown
    soundDirection: …              # v1: silence or a track the owner supplies
    references: [ … ]              # described in words, no third-party assets
    risks: [ … ]
    formats: [landscape, portrait, social]   # the default; social is the ~15 s feed cut
    style:                         # hashed: changing it needs a new approval
      structure: hook-demo-cta
      palette: { ground: "#ECEEEA", surface: "#F8F9F6", ink: "#15181C", muted: "#454B52", accent: "#CC3621", accentText: "#A82B18" }
      typography:
        display: { family: NewsreaderDisplay, file: assets/fonts/NewsreaderDisplay-Medium.ttf, weight: 500 }
        text: { family: HankenGrotesk, file: assets/fonts/HankenGrotesk-Medium.ttf, weight: 500 }
      rhythm: measured             # calm | measured | brisk
      composition: split           # split | centered | stacked
      deviceTreatment: framed      # framed | full-bleed | cropped-focus | realistic
      motion:
        device: device-reveal      # device-reveal | none
        camera: push-in            # push-in | none
        text: kinetic-text         # kinetic-text | static
        touch: ripple              # optional: a mark where each tap lands
        cameraSpeed: normal        # optional: slow | normal | fast, how fast zooms travel
        micro: [underline, cta-button, progress]   # optional microinteractions
      beats:
        - { id: hook, kind: hook, seconds: 3 }
        - id: capture
          kind: demo
          scenario: ai-capture
          seconds: 12
          anchor: start
          offset: 2.5
          zooms:                   # marks of the scene (app.yaml), or capture seconds
            - { at: escribe-0.5, until: envia, scale: 2, y: 0.55 }   # the text field while typing
            - { at: borrador, until: borrador+1.8, scale: 1.5, y: 0.3 }  # the result
            # Zooms keep their order. When a faster take brings a mark-based zoom in before
            # the previous one ends, the previous one ends there; overlapping plain seconds is an error.

        - { id: cta, kind: cta, seconds: 3 }
    copy:                          # not hashed: edit freely, no new approval, no recapture
      kicker: …
      headline: "Divide la cuenta *sin* discutir"
      supporting: …
      callouts: { capture: "…" }   # per beat id
      cta: "Descárgala en el App Store"
    audio:                         # not hashed either
      notes: "sin música; efectos sintetizados"
      sfx:
        - { kind: typing, scenario: ai-capture, at: escribe-1, until: envia, band: [0.47, 0.62] }
        - { kind: tap, scenario: ai-capture, at: envia }
        - { kind: whoosh, beat: cta, volume: 0.35 }   # a soft swell under the cross-fade
```

A demo beat shorter than its capture's action window keeps the end of the action (`anchor: end`,
the default: the result shows) or its start (`anchor: start`, plus an optional `offset` in
seconds to skip a slow opening). Samples are short (about 4 s of demo), so choose the anchor
that shows the interaction the copy talks about. `holdEnd` (seconds) reserves the end of a beat for the capture's last
frame, so a result that appears at the very end (a balance, a confirmation) stays on screen
long enough to read. A zoom during it moves over the still. It applies only when the shot
reaches the end of the action (always with `anchor: end`; with `anchor: start` only if
`offset` plus the played seconds cover the window, and `check` warns otherwise). Samples
scale it down with the beat, so the action still leads.

### Zooms and sound effects

They give a demo its punch: the camera moves in on the interaction (the field while typing,
the result when it appears) and the viewer hears the keys and taps. Both are moments of the
capture, so they follow the action whatever part of it a beat or a sample shows.

**Name moments with marks.** A scene step in app.yaml can carry `mark: <name>` (see
workflows/onboard.md); a concept then says `at: envia`, `at: envia+0.4` or `until:
borrador-0.2`. After every capture the marks are found in the picture (`scripts/lib/marks.ts`):
a tap's mark is the moment the screen answers it, a wait's is the moment what it waited for
appears. A recapture moves the marks with the footage, and the concept (and its approval)
stays as it is. Plain numbers still work (seconds of `captures/<scenario>/raw.mp4`) for
runners without steps, but every recapture moves those, so re-time them after one.

Check the marks before timing anything on them: `captures/<scenario>/marks.png` shows the
frame at each mark, in the order of `marks.json`, which also says how each was found
(`matched` to a visual change, or `estimated` from the step clock). Taps and waits are
usually matched; typing sometimes (its first key may hide in the caret's blinking), pauses
and Maestro, run or replay steps never. A busy app makes the simulator drop frames
(seconds without any), and around such a gap a mark can land one step off: if the strip
shows it, use seconds for that cue. For seconds, look at frames:

```sh
ffmpeg -v error -i captures/<scenario>/raw.mp4 -ss 12.2 -frames:v 1 -vf scale=300:-1 /tmp/f12.2.png
```

- `zooms` (in a demo or proof beat, so part of the style): `at` starts the move in, `until`
  starts the move out; `x`, `y` (0–1, default 0.5) is the point of the recording brought to
  the centre of the frame; `scale` 1.1–4. The whole beat (device and copy) moves like a
  camera; the copy fades while zoomed in. The scale is capped so the app's width always fits
  the frame, in every format: a zoom never cuts a row. `tight: true` makes it a detail shot
  (slower move, under 3 s; see creative-direction.md). In vertical the screen nearly fills
  the width already, so zooms there are gentle; aim them with `y`. Zooms must not overlap; one with less than 1 s on screen is skipped. Moves
  anticipate their moment and glide (creative-direction.md); zooms closer than the moves
  plus a 0.8 s rest chain without zooming out; sample and produce list zooms that will not show under
  `warnings`. A beat with zooms skips the `push-in` recipe. Aim at the element the copy talks about, and give the
  viewer at least 1.5 s to read it.
- `audio.sfx` (not hashed: adding sounds keeps the approval): `typing` clicks once per
  keystroke the recording shows between `at` and `until`, found where the `band` [top,
  bottom] of the screen changes (set it to the text field); automation types ~30 keys/s, so
  clicks are thinned to a human pace. `tap` sounds at `at`. `whoosh` leads into the cut of
  `beat` (not the first beat: there is no cut before it). `volume` 0–1 (default 0.6). When
  nothing changes in the band, the clicks fall back to an even patter and sample/produce say so
  under `warnings`: fix the band rather than ship it. Sounds are synthesized by `scripts/lib/sfx.ts`: no
  sample files, nothing to license.

Font `file` paths are relative to the app root. Use only fonts whose license allows video use
(OFL, or the brand's own fonts). Note the license in ASSET-LICENSES.json when the production is
delivered.

## Approval

Approval belongs to the owner. Record it only after they choose a concept, in their own words,
after seeing its sample:

```sh
bun scripts/concept.ts approve <production-dir> <concept-id> --by "owner via chat"
```

Approval is bound to the concept's style hash.

- If you edit that concept's `style` later, `check` revokes the approval and says so. Get a new
  sample and a new approval.
- Edits to `copy` and `audio` keep the approval.
