# App Launch Studio

An [Agent Skill](https://docs.claude.com/en/docs/claude-code/skills) that turns a real mobile
app into launch videos. It reads the app's repo to understand the product and its design
system, records demo scenarios on the iOS Simulator, proposes three creative directions,
renders short samples for the owner to approve, and then produces a landscape (16:9) film, a
vertical (9:16) film and a short social cut. Everything renders locally with
[HyperFrames](https://github.com/heygen-com/hyperframes). It needs no paid service or account.

Every frame of the app is a real recording. The skill does not mock up UI or invent features.

## What it does

1. **Doctor.** Checks the machine (Bun, Node, FFmpeg, Xcode, simulator runtimes, disk) and the app.
2. **Onboard.** Reads the repo: marketing copy, theme tokens, fonts, e2e flows, seeds. It writes
   `PRODUCT.md`, `DESIGN.md` and `app.yaml` with every claim tagged by evidence. It asks the
   developer only what the repo cannot answer.
3. **Repeatable demo.** Asks how the app runs for demos (a demo build, emulators with a seed,
   or a synthetic account) and proves that two takes match with `capture --repeat`. When the app
   has no demo mode, it proposes one for the owner to approve.
4. **Capture.** Records scenarios through the app's own automation (Maestro, XCUITest, Detox,
   any script) or through scenes that type and tap at a human pace with
   [agent-device](https://github.com/callstack/agent-device). It finds named moments
   (marks) in the footage, so zooms and sounds can follow the action.
5. **Concept.** Proposes three distinct directions (structure, palette, type, rhythm, motion,
   device treatment) taken from the app's own design system.
6. **Sample.** Renders an 8-second sample of each direction and records the owner's approval.
   The approval is bound to a hash of the style.
7. **Produce.** Renders the approved film in every format and runs QA (ffprobe, black and
   freeze detection, contact sheets).

## Requirements

- macOS with Xcode and an iOS Simulator runtime
- [Bun](https://bun.sh) 1.4.5 or later
- Node 22.19 or later, and FFmpeg (for HyperFrames)
- Optional: Maestro, agent-device

Run `bun skills/app-launch-studio/scripts/doctor.ts --app <your-app>` to see what is missing.

## Install

Copy or link `skills/app-launch-studio` into a skills folder your agent reads, for example:

```sh
git clone https://github.com/EndersonPro/app-launch-studio.git
ln -s "$PWD/app-launch-studio/skills/app-launch-studio" ~/.claude/skills/app-launch-studio
```

Then ask your agent for a launch video of your app. Start with `SKILL.md`: it routes to the
workflow guides in `workflows/`.

## Ground rules

- **Real product only.** No mocked UI, invented features or unbacked claims.
- **Local and free.** Telemetry is off, and paid-provider keys are stripped from every tool the
  skill runs.
- **No production data.** Only demo builds, emulators or synthetic seeds. Secrets are only ever
  `${NAME}` references.
- **The app is the owner's.** The skill writes recommendations, and it changes app code only
  when the owner authorizes it.
- **Approval before production.** Changing copy, music or the CTA keeps the approval. Changing
  the style needs a new one.

## Development

```sh
bun install
bun run check   # typecheck, unit tests, integration tests (needs FFmpeg)
```

## License

MIT. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). GSAP is
downloaded at render time under its own license and is not included in this repo.
