# Review a film before the owner sees it

Whoever made the film no longer sees it. Hand it to a reviewer that did not: a subagent when your agent
has them, or yourself, looking only at the output. One reviewer is enough.

## What to give

The paths of these, and nothing about your intentions:

- the MP4, `out/<name>.png` and, for an ad or a post, `out/<name>-covered.png`: the same pictures with
  what the platform draws over greyed out
- a dense strip: `bun scripts/film.ts strip <film-dir> -n 48`
- the JSON of `film.ts render` (problems, texts with their seconds, loudness)
- `PRODUCT.md`, `DESIGN.md`, the destination, [creative-direction.md](creative-direction.md), and the
  checklist of [film.md](../workflows/film.md) (with its App Store section for a preview)

A strip hides what lasts less than half a second. Around **every** transition, tap and title, look closer:
`film.ts strip <film-dir> 11.5s..12.5s -n 15`, and `film.ts frame <film-dir> <times>` at full size.

## What to ask

1. **Say what the app does and for whom**, from the pictures alone; read `PRODUCT.md` after that. If it is
   wrong or vague, that is the first finding.
2. **First three seconds.** Is there a reason to stay? Is the app on screen?
3. **Story.** One idea. If the opening asks something, the end answers that and not something else. The
   result of the flow is shown, not only its steps. Amounts, names and dates agree from one shot to the
   next.
4. **Reading.** One thing to look at in each moment. Text does not touch the phone, cross something that
   moves, or ask to be read while the action happens elsewhere. In an App Store preview the text is over
   the screen by design: it must cover whole rows, away from the action.
5. **Frame.** Nothing that matters is cut by an edge or covered by the platform: also taps, buttons,
   faces, amounts and the store icon, which `check` does not see. No flat cut or floating piece.
6. **Motion.** No jump from one frame to the next, no screen before its tap, nothing half gone in the last
   frame, the camera ready where the action will be.
7. **Brand.** Colours, type and tone are `DESIGN.md`'s. With the logo swapped, would it fit another app? If
   so, the direction is not done. (Not for a preview, which is the app itself.)
8. **Truth.** Every claim is allowed in `PRODUCT.md`; no real person's data, no third-party content.
   For `app-store`: only the app's own screen.

## What to return

Findings only, the worst first: the second, what is wrong, why it matters to the viewer, and a fix. Each
one is:

- **blocking**: the owner would reject it, the platform would, or it reads as a mistake, however brief
- **better**: worth doing
- **owner**: only they can settle it, such as whether the live version has what is shown, a pending
  claim, or the use of a mascot

"No blocking findings" is a valid answer; praise is not needed. With several films of one app, say once what
they share.

Fix what blocks, render, and review again only what changed. Two rounds are enough: what is left is taste,
and taste is the owner's. Tell them what you left and why, and pass on the **owner** findings. A reviewer
cannot judge the feel of the motion or the music from stills: say so, and ask the owner to watch it with
sound.
