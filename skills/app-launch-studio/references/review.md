# Review a film before the owner sees it

Whoever made the film no longer sees it. Hand it to a reviewer that did not: a subagent when your agent
has them, or yourself after re-reading `PRODUCT.md`, looking only at the output. One reviewer is enough.

## What to give

The paths of these, and nothing about your intentions:

- `out/<name>.png`, and `out/<name>-covered.png` when there is one
- a dense strip: `bun scripts/film.ts strip <film-dir> -n 48`
- the JSON of `film.ts render` (problems, texts, loudness)
- `PRODUCT.md`, `DESIGN.md`, the destination, and [creative-direction.md](creative-direction.md)

Ask for full-size frames (`film.ts frame <film-dir> <times>`) of anything in doubt: a contact sheet hides
a crooked edge.

## What to ask

1. **Say what the app does and for whom**, from the pictures alone, before reading `PRODUCT.md`. If it is
   wrong or vague, that is the first finding.
2. **First three seconds.** Is there a reason to stay? Is the app on screen?
3. **Story.** One idea. The result of the flow is shown, not only its steps. Each moment leads to the next.
4. **Reading.** One thing to look at in each moment. Text never competes with the interface behind it,
   touches the phone, or asks to be read while the action happens elsewhere.
5. **Frame.** Nothing that matters is cut by an edge or under what the platform covers: also taps,
   buttons, faces and the store icon, which `check` does not see. No flat cut or floating piece.
6. **Motion**, from the dense strip: no jump from one frame to the next, no screen before its tap, the
   camera ready where the action will be.
7. **Brand.** Colours, type and tone are `DESIGN.md`'s. With the logo swapped, would it fit another app? If
   so, the direction is not done.
8. **Truth.** Every claim is allowed in `PRODUCT.md`; no real person's data, no third-party content.
   For `app-store`: only the app's own screen.

## What to return

Findings only, the worst first: the second, what is wrong, why it matters to the viewer, and a fix. Each
one is **blocking** (the owner would reject it, or the platform would) or **better** (worth doing). "No
blocking findings" is a valid answer; praise is not needed.

Fix what blocks, render, and review again only what changed. Two rounds are enough: what is left is taste,
and taste is the owner's. Tell them what you left and why. A reviewer cannot judge the feel of the motion or
the music from stills: say so, and ask the owner to watch it with sound.
