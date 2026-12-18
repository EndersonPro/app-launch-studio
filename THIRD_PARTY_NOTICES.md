# Third-party notices

The skill has no runtime npm dependencies. Dev dependencies (`typescript`, `@types/bun`) are
not distributed.

| Component | Where | License | Notes |
|---|---|---|---|
| GSAP 3.15.0 | not in the repo | GSAP Standard "no charge" license | Fetched once by the composer (`npm pack gsap@3.15.0`) into `~/.cache/app-launch-studio/`, pinned by sha256 and copied into each generated HyperFrames project; not OSI-approved, so it is not vendored here |

External tools the skill runs but does not bundle: HyperFrames (Apache-2.0), agent-device
(MIT), FFmpeg (LGPL/GPL, system install), Xcode `simctl` (Apple).

Generated projects also copy the fonts named in a concept (from the user's app, for example
OFL fonts) and the app icon. Their licenses are the app owner's to confirm.
