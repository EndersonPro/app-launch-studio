# Third-party notices

The skill has no runtime npm dependencies. Dev dependencies (`typescript`, `@types/bun`) are
not distributed.

| Component | Where | License | Notes |
|---|---|---|---|
| FFrames 1.5.0 | not in the repo | MIT | Fetched by Cargo when a film is built (`assets/stage`). It builds and links FFmpeg with x264 (GPL) into the film's program on the user's machine; do not distribute that program without meeting the GPL. The rendered video is not affected |
| e2e 0.26.1, @e2e-dev/mobile 0.13.1 | not in the repo | Apache-2.0 | Installed by npm in the demo project copied from `assets/e2e`, only for `runner: e2e` |

External tools the skill runs but does not bundle: agent-device
(MIT), FFmpeg (LGPL/GPL, system install), Xcode `simctl` (Apple).

Films use the fonts their direction names (from the user's app, for example
OFL fonts) and the app icon. Their licenses are the app owner's to confirm.
