# Workflow: doctor

Checks the machine, and optionally an app, before any capture or render. It reads and
reports only: it never installs, upgrades or changes anything.

## Run

From the skill directory:

```sh
bun scripts/doctor.ts                    # machine only
bun scripts/doctor.ts --app <app-root>   # plus the app: framework, iOS bundle id, simulator build, config
```

It prints one JSON report and usually finishes in well under 2 s (about 0.1 s on an M4 Pro; a cold CoreSimulator can be slower).

| Exit | Meaning |
|---|---|
| `0` | Every required check passed. Warnings may still be present. |
| `1` | At least one required check is `fail`. |
| `2` | Bad arguments. |

Each check has `id`, `status` (`ok` | `warn` | `fail`), `required`, `detail` and an optional
`hint`.

## Reading the report

- **Required** checks are `bun`, `node` (≥ 22.19 for HyperFrames), `npx`, `ffmpeg`, `ffprobe`,
  `xcode`, `ios-simulator`, `disk`, and `app` when `--app` is given. Fix any that fail before
  you go on.
- `hyperframes` and `chrome` warnings are normal on a fresh machine. npx and HyperFrames
  download them on first use.
- `hyperframes-skills`: installing them is the developer's step. Show them the hint and do
  not run it yourself.
- `agent-device` is optional unless the app uses scenes (`runner: scene`) or the agent-device
  recorder; then the copy app.yaml names in `capture.agentDevice` must run (`app-agent-device`).
  Otherwise it is optional. Without it, scenarios still run through their own
  commands, but you cannot explore the app or check scenario end states with it.
- `rust` and `film-libraries`: only for 3D films ([film](film.md)). Everything else works without them.
- `paid-provider-keys`: a dotenv file with HeyGen or Gemini keys sits where tools may load
  it on their own. Tell the developer, and do not render from that directory.
- `app-simulator-build` warning about a build **without an arm64 slice** (for example x86_64 only): the app runs only under Rosetta, and
  iOS 27+ simulators refuse it. Capture on the older iOS runtime the warning names.
- `app-demo-mode`: how the demo is made repeatable (`demo.mode`) and the last
  `capture.ts --repeat` results. A warning means no mode is declared, it is `seed`, the demo
  build is missing, or a scenario did not repeat; see onboard.md, "Make the demo
  repeatable".
- `app-bundle-id`: use the **iOS** bundle id for capture. Maestro flows often carry the
  Android id instead.

## Asking for authorization

Installing or upgrading a global tool (Bun, Node, FFmpeg, Xcode runtimes, agent-device)
needs the developer's explicit OK. Show the hint and wait for it.
