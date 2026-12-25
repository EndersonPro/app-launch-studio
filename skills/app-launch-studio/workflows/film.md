# film: a 3D launch film

A film made for one app: a real recording on a modelled phone, a camera that travels around
it, pieces of the interface that rise off the glass. It renders locally with
[FFrames](https://fframes.studio) (Rust).

## What is shared and what is yours

`assets/stage` holds only what is the same for every app. **It has no style, and must not get
any**: no default colours, shots, copy or music to fall back on.

| `stage` gives you | You decide, for this app |
|---|---|
| `Take`, `Playback`: the recording by its moments, frame-exact | Which moments tell the story, and when |
| `Phone`: the device with the recording on its glass | Its metal, the light, the ground |
| `Lift`: a card that floats or a block that grows, cut from the picture | What rises, why, and how it moves |
| `Path`: a camera that never whips or swings back | Where it goes and with what energy |
| `Mix`: taps and simple instruments, synthesised | The music, or a licensed track the owner gives |

If two apps' films could swap logos, the direction is not done.

## Steps

1. **Read** `PRODUCT.md` and `DESIGN.md`, and look at the captures (`marks.png`, a few frames at
   full size). Respect what they forbid on camera. The FFrames API is documented in its own
   skill: `npx skills add https://fframes.studio` in the project (ask the owner first).
2. **Find the one idea** that belongs to this app: something its interface already does that the
   camera, the light or the music can answer. Examples: an expense splits in three, so three
   rows leave the screen; sixteen accent colours are an equaliser, and picking the dark theme
   turns the whole film dark. Tell the
   owner in a few lines (the idea, what the viewer sees, the closing words) and get their yes
   before you build it. Then write it as the comment at the top of `main.rs`.
3. **Create the film.** `<production-dir>` is `<app>/.app-launch/productions/<id>`; `new` makes it,
   and the scenarios must be in `app.yaml` and captured:
   `bun scripts/film.ts new <production-dir> <name> --scenario <id> [--scenario <id>]`.
   The first build compiles the engine (one or two minutes); later ones take seconds.
4. **Lay the timeline first.** With music, choose the tempo, then put the taps on beats:
   `take.play(&[(0.0, "send-3.6"), (3.6, "send"), (6.5, "confirm")])`. A moment is a mark, a tap
   (`tap3`), either with an offset, or seconds. The recording waits before each cue by itself,
   so the next screen never shows before its tap. Drive sounds, lifts, light and camera from
   the same constants.
5. **Write the direction** in `src/main.rs`. Replace all of the starter.
6. **Look, fix, repeat:** `bun scripts/film.ts strip <film-dir> -n 24`, and
   `frame <film-dir> 1.2s,9.4s` for full-size stills. Use the checklist below.
7. **Render:** `bun scripts/film.ts render <film-dir>` writes the MP4 and a contact sheet and
   runs QA. Give both to the owner. A film is a draft until they approve it.
8. **Approve:** when the owner says yes, `bun scripts/film.ts approve <film-dir> --words "<what
   they said>"`. It stands for that exact video: any other render is a draft again.

After a recapture, the script refuses to render with the old moments. Run `new` again on the same film: it refreshes the recording and its
moments and leaves `src/` alone.

## Camera and picture

- Areas come by name from an e2e test (`take.area("row")`, see [e2e](e2e.md)). Without one, they are
  fractions of the recording: measure them on a full-size frame of the moment they
  rise (`Area::px` takes pixels); a layout that moves between two taps needs its own areas.
- `card` needs the app's own paper colour for the place it leaves. `block` needs the side
  colour; give it the swatch's, and light the faces the camera sees.
- Frame for the text: keep it off the phone, inside x 8-92 % and y 12-78 % in portrait. To make
  room above, aim the camera higher on the phone.
- Move the camera all the time, slowly; turn more than about 45° in a second only on purpose.
  Prefer one continuous path to cuts. Land big changes on a beat or a tap.
- `ToneMapping::Linear` keeps the app's colours exact.

## Checklist

- [ ] No frame shows a screen before its tap, or anything `PRODUCT.md` keeps off camera.
- [ ] Rising pieces line up with the picture when they leave and when they land.
- [ ] Text never touches the phone; every line stays on long enough to read.
- [ ] No side of a block is black, no shadow is cut by a straight edge.
- [ ] Every claim and call to action is in `PRODUCT.md`. A store is named only if the app is in it.
- [ ] The closing card shows the app's store icon (the file the app ships, rounded as the store
      does) and its full store name, long enough to recognise it in a search.
- [ ] Lines, waves and marks taken from the app's UI stay flat, in its own accent; only the phone,
      its pieces and the camera are 3D, unless the owner asks otherwise.
- [ ] Loudness near -14 LUFS with music (run the `program` that `render` reports with `audio analyze`, from the film's folder), true peak under -1 dBTP.
- [ ] The owner has watched it: stills do not show whether the motion feels right.

## Limits

Portrait is what has been proven. For another format, set the film's `WIDTH` and `HEIGHT` and
reframe the camera path and text; they do not adapt alone. FFrames is MIT; the film links FFmpeg and x264 (GPL) on this machine, which matters only
if someone distributes the compiled program, not for the video.
