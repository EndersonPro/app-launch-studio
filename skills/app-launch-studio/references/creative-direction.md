# Creative direction reference

Load this file in the concept workflow. These are languages to combine, not templates.

## Narrative structures (`style.structure`)

| Value | Beats, in order | Fits when |
|---|---|---|
| `hook-demo-cta` | hook → demo (1–2) → cta | The interaction itself is the selling point. It is the shortest structure. |
| `problem-solution` | hook (the pain, said plainly) → demo (the fix) → proof → cta | The problem is shared and recognizable, for example splitting a bill. |
| `product-reveal` | hook (a held beat) → demo as a reveal → cta | The brand look is strong and the UI is beautiful on its own. |
| `benefit-proof-cta` | hook (the benefit) → demo → proof (a second scenario) → cta | There are two strong benefits that can be shown. |
| `feature-first` | demo → callout → demo → cta | Feature updates and release notes. |

Each beat has a `kind` (hook, demo, proof, cta) and a duration in `seconds`. Demo and proof beats
name the capture `scenario` they show.

## Creative styles (pick or combine)

**Premium editorial.** The brand's serif carries the type. The ground is quiet, there is one
accent, and the device is framed and small with generous margins. The pace is `calm` or
`measured` and the composition is `split`. Use it for products whose design is already
editorial.

**Interaction first.** The device is big, `full-bleed` or `cropped-focus`. The interaction is
the subject, and text only labels what happens. The pace is `brisk` and the composition is
`centered`. Use it when the UI gesture is the product.

**Problem–solution.** A plain-spoken hook names the pain in the user's own words, and the demo
answers it. The type is direct and the composition is `stacked`. Use it for consumer apps with an
everyday problem.

**Minimal product demo.** Almost no copy: one line and the product. The pace is `measured`.
Use it for well-known categories where the UI speaks for itself.

## Motion recipes (`style.motion`)

| Field | Recipe | What it does | Parameters it reads |
|---|---|---|---|
| `device` | `device-reveal` | The device rises about 12% of the frame height and fades in over 0.9 s with power3.out easing. | rhythm |
| `device` | `none` | The device is in place from frame one. | — |
| `camera` | `push-in` | A slow, linear scale from 0.94 to 1.0 across each demo beat. | rhythm (calm runs slower) |
| `camera` | `none` | The device stays still. | — |
| `text` | `kinetic-text` | Words of the headline rise and fade in with a 0.12 s stagger, and a rule draws first. | rhythm |
| `text` | `static` | Text appears with a short fade. | — |
| `touch` | `ripple` | Where each tap lands, a grey dot with a light rim presses in (0.12 s) and releases as a fading ring, a moment before the screen answers. Only taps whose point the capture knows (scene `tap` and `tapAt` steps). Optional; absent means none. | rhythm |

Zooms are not a recipe but beat data (`beats[].zooms`, see workflows/concept.md): a camera
move on the whole beat toward a point of the recording. Like a camera operator, a move
anticipates: it starts up to 40% of its length before its moment, so it lands as the thing
happens. It lasts at least 0.9 s × rhythm, longer when it travels far (at the normal
cameraSpeed, on average at most 0.4 frame short sides, or 0.4 e-folds of scale, per second,
whatever the rhythm), on a sine.inOut
curve: a camera that glides, never a whip pan. `motion.cameraSpeed` sets the pace: `slow`
(0.7× the speed, moves 1.3× longer: a lingering, premium glide), `normal` (the default),
`fast` (1.4× the speed, moves 0.8× as long: still eased, for energetic feeds). A move gives
way to the next one's start.
A zoom that ends before its beat does comes back to rest after a moment held, and one that
runs to the beat's end comes back out before a cut to another shot of the phone, in both
cases only when an unhurried move still fits; otherwise it stays in to the cut, which then
jumps from close to wide. When the next beat shows the phone, end the last zoom early enough
for the camera to come back (about 2 s before the beat ends). Zooms close
together therefore read as one continuous move: space them (or drop one) when each should
land on its own. A beat with zooms skips `push-in`: the zoom is its camera. Use one per idea: the input while it is typed, the result when it lands. A zoom
on everything is no zoom.

A `tight` zoom is a detail shot: only the interaction (the field being typed in, the button
being pressed) and the rows around it fill the frame, and its move is 1.6× slower, a camera
travelling, not a cut. It still never cuts a row: the screen is never wider than the frame.
In landscape that leaves room up to about 4×; in vertical the phone already nearly fills the
width, so a detail shot there is as close as the width allows. Keep it under 3 capture seconds
(sample and produce warn): longer, the viewer loses the phone. One or two per film.

### Microinteractions (`style.motion.micro`)

Small, one-off moves on the film's own elements, borrowed from interface details
(microinteractions.dev: a tab indicator, a plucked underline, hold to confirm, worm dots).
They make a still title card feel touched rather than played. A list; any subset, or none.

| Name | What it does | Fits when |
|---|---|---|
| `underline` | Once the copy lands, an accent underline draws under each `*emphasized*` word (headline, callouts, the closing name), left to right. | The headline has one word that carries the promise. |
| `pluck` | The rule above the copy, once drawn, vibrates like a plucked string and settles (0.5 s). | Editorial looks: it gives the rule a life of its own. |
| `cta-button` | The CTA becomes an outlined button: it fills (hold to confirm), gives a small press, and an arrow slides in. | Every closing card that asks for one action. |
| `progress` | A dot per beat and an accent "worm" that stretches to the next dot and pulls in behind it at every cut: under the phones in landscape (or at the top edge when they leave no room), at the top in portrait. Not in the social cut: feeds draw their own progress bar over that space. | Films of three beats or more: it says how much is left. |
| `spring` | The device reveal (`motion.device: device-reveal`) settles with a small overshoot instead of gliding to a stop. | Playful, consumer looks. Not for calm editorial ones. |

Use two or three, not all: one on the copy, one on the closing card, one on the frame. They
are style, so they are part of the approval.

Rhythm scales every duration: `calm` ×1.25, `measured` ×1.0, `brisk` ×0.8. Every recipe is
seek-safe GSAP on a paused timeline, with no random values and no real-time clocks.

## Device treatment and composition

- `framed`: the recording sits inside a simple device silhouette in the brand ink, with radius
  matching the device.
- `full-bleed`: the recording fills the frame height with no silhouette. Use it on vertical.
- `cropped-focus`: the device, frameless, at the largest size the frame allows; get close to
  the area of interest with zooms.
- `realistic`: a phone body around the recording: black glass bezel, a thin metal rim, side
  buttons and the long soft shadow of an object on a table. The phone is the product shot.
  It suits a bold single-colour ground and little copy (an object on a colour field), and
  pairs with detail shots (`tight` zooms).
- `split`: copy on one side and the device on the other. It becomes stacked on vertical.
- `centered`: the device in the center, with text above or below.
- `stacked`: text above and the device below, on every format.

Whatever the treatment, the phone is always whole and at the recording's real proportions:
never cropped into a window, never stretched. Only a zoom (a camera move) may take part of
it out of frame, for a moment.

## Cuts

Beats cross-fade: the next beat fades in over the first 0.5 s × rhythm of its time while the
one leaving fades out a little behind it (its recording keeps playing through it), so a cut
never pops and never dips to the ground. Text does not dissolve into text: a beat's copy is
gone by the cut, and the next beat's copy builds in with its own motion. Between two shots
of the phone, end at rest (see zooms above): the dissolve then only changes the screen.

## Sound

Sound effects (`audio.sfx`) make the interaction felt: key clicks under real typing, a soft
tap when a button is pressed. Keep them under the picture: clicks at 0.5–0.6. A whoosh is a
soft swell of air under a cut's cross-fade; it suggests motion, so it suits a cut into a new
idea (the CTA, a change of place), not a cut between two shots of the same phone, where it
reads as a sound with nothing moving. Use it at 0.3–0.4, at most one per film or two, and
render the film without it once to compare: silence under a dissolve is often better. Music, when the
owner supplies a licensed track, goes in `audio.music`; effects mix over it.

## Copy rules

- The hook is at most 8 words, and the headline at most 7. Use sentence case. Use at most one
  emphasized word, written `*like this*`.
- Speak in benefits, in the product's language and the user's words. Never use claims that
  PRODUCT.md marks as not allowed or pending.
- The CTA names the real action and the real store, for example "Descárgala en el App Store".
  Never name a store where the app is not live.

## Anti-slop rules

Do not use:

- glassmorphism;
- gradients without a reason;
- decorative particles;
- glow or neon;
- generic mockups;
- invented UI;
- big camera moves;
- transitions that hide the UI;
- walls of text;
- empty claims ("the best", "revolutionary");
- long intros;
- icon soup;
- the same structure for every concept;
- a technical look for a non-technical product.

Prefer typography, hierarchy, spacing, rhythm, clarity, brand fidelity and real interactions.

## A concept must differ

`concept.ts check` requires each pair of concepts to differ in at least 3 style fields: structure,
palette, typography, rhythm, composition, device treatment, motion and beats. Changing only the
copy does not make a new concept.
