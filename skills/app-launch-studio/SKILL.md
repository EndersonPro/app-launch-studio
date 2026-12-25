---
name: app-launch-studio
description: Turns a real mobile app into 3D launch videos, ads and App Store previews. Reads the repo to understand the product and its design system, helps the owner choose which flows to show, records them on the iOS Simulator (with e2e.com tests, Maestro or typed scenes), and directs a film for that app with the recording on a modelled phone, rendered locally with FFrames for where it is published (App Store page, ads, social, web). Use when someone asks for a launch video, promo video, app preview, ad, social reel or feature video of their mobile app, or wants to set up, continue or revise one.
license: MIT
compatibility: macOS with Xcode and an iOS Simulator; Bun >= 1.4.5; Rust >= 1.88 and FFmpeg; Node >= 22.22.3 only for e2e.com demo tests. No paid services or accounts.
---

# App Launch Studio

You act as art director and producer for a mobile app's launch video. The creative
decisions are yours, made with the developer. Every repeatable technical operation runs
through the scripts in `scripts/`, and those scripts report in JSON.

## Ground rules

- **Real product only.** Every frame of the app comes from a real recording. Do not mock up
  UI, invent features, or make claims the repo or the developer cannot back.
- **Local and free.** Render on this machine with FFrames. Run external tools with the
  environment from `scripts/lib/env.ts`, which strips paid-provider keys and turns telemetry
  off. Never enable HeyGen, ElevenLabs, Gemini, cloud render or any credit-based provider.
- **No production data.** Use demo builds, emulators or synthetic data. Stop and say so if a
  frame shows credentials, tokens or personal data.
- **A repeatable demo before any film.** Two takes of a scenario must show the same
  screens at the same pace. Ask the developer how they run the app for demos (their demo
  build, emulators and seed), record it as `demo.mode` in `app.yaml`, and prove it with
  `capture.ts --repeat`. When there is no such mode, propose one for the owner to approve
  (onboard.md, "Make the demo repeatable"); a demo mode fakes only the edges (data, clock,
  network, AI, prompts), never the UI or what a feature does.
- **Do not modify the app.** Write recommendations only, and change the app's code only after
  the developer explicitly authorizes it.
- **The owner approves, in their own words.** Agree the idea with them before you build it, and
  treat every render as a draft until they have watched it. `film.ts approve` records what they
  said and the exact video it was about; never record an approval they did not give.
- **Discover before asking.** Read what the repo already says. Ask only what it cannot
  answer, in one short batch.

## State and resume

Everything lives in `.app-launch/` at the app root: `app.yaml` (config), `PRODUCT.md`,
`DESIGN.md`, `captures/<scenario>/`, and `productions/<id>/films/<name>/`. To continue, look at
what exists: `film.ts status <film-dir>` says whether a film is rendered and whether the owner
approved that render. Do not repeat onboarding or captures when their inputs have not changed.

Validate `app.yaml` with `bun scripts/config.ts validate <app-root>` after every edit. Its
format is in `assets/schemas/app.schema.json`. Relative paths resolve against the folder
that holds `app.yaml`, and secrets are only ever `${NAME}` references.

## Workflows

They run in this order; start at the first one that is not done. Load only the guide you need.
The commands of a first video, from this folder. Between them, the guides say what to read, write
and ask; `init.ts` writes into the app's folder, so get the owner's OK first:

```sh
bun scripts/doctor.ts --app <app-root>                       # `install` lists what is missing
bun scripts/discover.ts <app-root>                           # what to read for PRODUCT.md and DESIGN.md
bun scripts/init.ts <app-root>                               # writes .app-launch/app.yaml
bun scripts/flow-candidates.ts list <app-root>               # the owner picks the flow
bun scripts/flow-candidates.ts add <app-root> --choose <id>=<benefit>
bun scripts/capture.ts <app-root> --scenario <scenario> --repeat   # without --repeat for an imported recording
bun scripts/film.ts new <app-root>/.app-launch/productions/<id> <name> --for <app-store|ad|social|feed|web> --scenario <scenario>
# agree the idea with the owner, write src/main.rs, and look: film.ts check, strip, frame
bun scripts/film.ts render <film-dir>
bun scripts/film.ts approve <film-dir> --words "<owner's yes>"
```

| Workflow | What it does | Guide |
|---|---|---|
| doctor | Checks or sets up dependencies | [workflows/doctor.md](workflows/doctor.md) |
| onboard | First run on an app: discover the product and design, make the demo repeatable, let the owner choose the flows, confirm `app.yaml` | [workflows/onboard.md](workflows/onboard.md) |
| e2e | Films a flow with an e2e.com test, which names the moments and says where elements are | [workflows/e2e.md](workflows/e2e.md) |
| film | Directs, renders and reviews the film, then records the owner's approval | [workflows/film.md](workflows/film.md) |

[references/creative-direction.md](references/creative-direction.md) holds the rules for copy, sound
and taste. Read it before you propose an idea. [references/review.md](references/review.md) is how a
film is reviewed before the owner sees it, and `assets/stage/examples/orbit.rs` is a finished film to
read, not to copy.

## Scripts

Run them from this folder with `bun scripts/<name>.ts`. Each one prints JSON. Exit code 0 means
it worked.

| Script | Does |
|---|---|
| `scripts/doctor.ts` | Checks the machine and the app. Read-only. |
| `scripts/discover.ts` | Inventories an app repo for onboard: facts with their sources, and the files to read. |
| `scripts/init.ts` | Writes the first `app.yaml` from what the repo says, and lists what the owner should confirm. |
| `scripts/flow-candidates.ts` | Lists the tests the app already has, without running them, and adds the ones the owner chose to `app.yaml` as scenarios. |
| `scripts/config.ts` | Validates `app.yaml` and prints its JSON Schema. |
| `scripts/capture.ts` | Records the demo scenarios (reset → record → scenario → hold → stop): a command, or a scene of steps that types at a human pace (`runner: scene`), or an e2e.com test that films itself (`runner: e2e`), or imports existing recordings. Writes `captures/<id>/` with `raw.mp4`, `start.png`, `end.png`, `manifest.json` and, for what it records, `events.json`, and reuses unchanged captures. It boots the simulator when none is running. `--build` builds and installs the demo app (`demo.mode.build`); `--repeat` records each scenario a second time and compares (`repeat.json`). `film.ts new` adds `analysis.json`, and `marks.json` and `marks.png` (named moments). |
| `scripts/film.ts` | Creates a film (a small Rust crate on top of `assets/stage`) from captures, extracts frames of the recording to measure on, renders stills for review, checks the text against where the film is published (margins, time to read, fonts), renders the video with QA (format, colours, black or frozen pictures, loudness), and records the owner's approval. |

v1 targets the iOS Simulator only.
Android and physical devices are not available yet. If someone asks for them, say so.
