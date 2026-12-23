# Third-party notices

The skill has no runtime npm dependencies. Dev dependencies (`typescript`, `@types/bun`) are
not distributed.

| Component | Where | License | Notes |
|---|---|---|---|
| GSAP 3.15.0 | not in the repo | GSAP Standard "no charge" license | Fetched once by the composer (`npm pack gsap@3.15.0`) into `~/.cache/app-launch-studio/`, pinned by sha256 and copied into each generated HyperFrames project; not OSI-approved, so it is not vendored here |
| FFrames 1.5.0 | not in the repo | MIT | Fetched by Cargo when a 3D film is built (`assets/stage`). It builds and links FFmpeg with x264 (GPL) into the film's program on the user's machine; do not distribute that program without meeting the GPL. The rendered video is not affected |
| e2e 0.26.1, @e2e-dev/mobile 0.13.1 | not in the repo | Apache-2.0 | Installed by npm in the demo project copied from `assets/e2e`, only for `runner: e2e` |

External tools the skill runs but does not bundle: HyperFrames (Apache-2.0), agent-device
(MIT), FFmpeg (LGPL/GPL, system install), Xcode `simctl` (Apple).

Generated projects also copy the fonts named in a concept (from the user's app, for example
OFL fonts) and the app icon. Their licenses are the app owner's to confirm.
