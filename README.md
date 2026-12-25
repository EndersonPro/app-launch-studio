# App Launch Studio

![A 3D launch film made with this skill: the bill of a dinner lies on a table, a phone photographs it, the app splits it between six people, and the film closes on the app's icon](media/launch-video.webp)

*The landscape film of [Clari: Dividir Gastos](https://apps.apple.com/app/id6826743525), made with this skill from a
recording of the real app (in Spanish; the original has sound). The names and amounts are made up.*

An [Agent Skill](https://docs.claude.com/en/docs/claude-code/skills) that turns a real mobile
app into 3D launch videos, ads and App Store previews. It reads the app's repo to understand the product and its design
system, helps the owner choose which flows to show, records them on the iOS Simulator, and
directs a film made for that app: the recording on a modelled phone, a camera that travels
around it, and pieces of the interface that rise off the glass. Everything renders locally with
[FFrames](https://fframes.studio). It needs no paid service or account.

Every frame of the app is a real recording. The skill does not mock up UI or invent features.

## How it works

1. **Doctor.** Checks the machine and the app.
2. **Onboard.** Reads the repo (marketing copy, theme, fonts, tests, seeds) and writes
   `PRODUCT.md`, `DESIGN.md` and `app.yaml`, with every claim tagged by evidence. It asks the
   developer only what the repo cannot answer, and makes sure the app has a repeatable demo.
3. **Choose the flows.** Lists the tests the app already has ([e2e.com](https://e2e.com), Maestro,
   integration tests). The owner picks the ones worth showing and says what they give the user.
4. **Capture.** Films the flow with an e2e.com test, a Maestro flow, any command, or a scene
   that types and taps at a human pace with
   [agent-device](https://github.com/callstack/agent-device). It finds the named moments in the
   footage, and `--repeat` proves that two takes match.
5. **Film.** Proposes one idea that belongs to this app, then writes it as a small Rust program
   on a shared base that has no style of its own. It checks the text (is it covered, is there time to
   read it), renders the video, runs QA (format, colours, black or frozen pictures, sound) and has it
   reviewed.
6. **Approve.** The film is a draft until the owner approves it. The approval stands for that
   exact video.

## Where the video goes

You say where it will be published, and the film is made and checked for it:

| | Size | |
|---|---|---|
| App Store preview | 886x1920 | Only the app's own screen, as Apple requires, 15 to 30 s |
| Ad | 1080x1920 | Clear of what TikTok, Reels and Shorts draw on top |
| Social | 1080x1920 | |
| Feed | 1080x1350 | |
| Web | 1920x1080 | Your page, YouTube, Product Hunt |

One film can start from another, reframed for the new place.

## Install

In your app's folder:

```sh
npx skills add EndersonPro/app-launch-studio
```

Then ask your agent: *"make a launch video of this app"*. It starts by checking the machine and
gives you one command for whatever is missing.

It needs a Mac with Xcode and an iOS Simulator runtime, plus:

```sh
brew install oven-sh/bun/bun ffmpeg pkg-config x264
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y   # Rust 1.88 or later
```

Only for some ways of filming: Node 22.22.3 or later (e2e.com tests), agent-device (typed scenes),
Maestro (Maestro flows).

The first film compiles the engine, which takes a minute or two and needs a connection; after
that a render takes seconds. Android is not supported yet.

## Ground rules

- **Real product only.** No mocked UI, invented features or unbacked claims.
- **Local and free.** Telemetry is off, and paid-provider keys are stripped from every tool the
  skill runs.
- **No production data.** Only demo builds, emulators or synthetic seeds. Secrets are only ever
  `${NAME}` references.
- **The app is the owner's.** The skill writes recommendations, and it changes app code only
  when the owner authorizes it.
- **The owner approves.** A render is a draft until they say yes in their own words.

## Development

```sh
git clone https://github.com/EndersonPro/app-launch-studio.git && cd app-launch-studio
bun install
bun run check   # typecheck, unit tests, integration tests (needs FFmpeg)
```

To use your working copy as the skill, link `skills/app-launch-studio` into your agent's skills
folder (`~/.claude/skills/` for Claude Code).

## License

MIT. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
