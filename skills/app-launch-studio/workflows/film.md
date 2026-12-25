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

## Where it is published

Settle it with the owner before the idea: it decides the size, the length and what the viewer can
see. `film.ts new --for` takes one, and `check` and `render` hold the film to it
(`scripts/lib/destinations.ts`).

| `--for` | Size | What changes |
|---|---|---|
| `app-store` | 886x1920 (iPad 1200x1600) | The preview on the store page. A different film: only the recording ([below](#the-app-store-preview)) |
| `ad` | 1080x1920 | TikTok, Reels and Shorts draw their buttons and text over it. What must be read, touched or recognised stays inside x 120-960, y 288-1248, and left of 780 from y 840 down |
| `social` | 1080x1920 | An ordinary post. The same buttons, less text; no platform publishes margins, so these are estimates |
| `feed` | 1080x1350 | A 4:5 post in a feed |
| `web` | 1920x1080 | The app's page, YouTube, Product Hunt. Words beside the phone, not above it |

One idea, several places: direct the most important one, get it approved, then
`film.ts new <production-dir> <name>-web --for web --from <film-dir>` starts the next from it with the
size changed. Without the owner at hand, make them all drafts. **Reframe it, do not crop it**: the camera
path, every text position and the closing card. Write sizes as `Self::WIDTH` and `Self::HEIGHT` in the
`<svg>`, its rects and `camera.project`: a number left over cuts the picture, and `check` points at it. In landscape, aim the camera to the left of the phone
(`target.x` about -0.5) so that the phone stands on the right. In an ad, aim it at what is touched: the
bottom third of the picture is covered. `frame` leaves its stills with that part greyed out in
`out/covered/`: try the camera there. Then `check` until it has no errors.

**An older film** has a `main()` of its own that loads the media and sets the encoder. Replace that
ending with the one of `assets/stage/starter.rs` (`stage::run(&film, folder, sound)`), name its audio track
`"mix"`, and drop the imports that are left over. The rest stays as it is.

## Steps

1. **Read** `PRODUCT.md` and `DESIGN.md`, and look at the captures (`marks.png`, a few frames at
   full size). Respect what they forbid on camera. What a film needs of the API is
   below. The whole of FFrames is documented in its own skill, `npx skills add
   https://fframes.studio` (ask the owner first).
2. **Find the one idea** that belongs to this app: something its interface already does that the
   camera, the light or the music can answer. Examples: an expense splits in three, so three
   rows leave the screen; sixteen accent colours are an equaliser, and picking the dark theme
   turns the whole film dark. Tell the
   owner in a few lines (the idea, what the viewer sees, the closing words) and get their yes
   before you build it. Then write it as the comment at the top of `main.rs`.
3. **Create the film.** `<production-dir>` is `<app>/.app-launch/productions/<id>`; `new` makes it,
   and the scenarios must be in `app.yaml` and captured:
   `bun scripts/film.ts new <production-dir> <name> --for <destination> --scenario <id> [--scenario <id>]`.
   The first build compiles the engine (one or two minutes); later ones take seconds.
4. **Lay the timeline first.** With music, choose the tempo, then put the taps on beats:
   `take.play(&[(0.0, "send-3.6"), (3.6, "send"), (6.5, "confirm")])`. A moment is a mark, a tap
   (`tap3`), either with an offset, or seconds of the raw recording. An imported recording has
   `change1`, `change2`...: each time its screen starts to change (`marks.png` shows them). The recording waits before each cue by itself,
   so the next screen never shows before its tap. Drive sounds, lifts, light and camera from
   the same constants.
5. **Write the direction** in `src/main.rs`. Replace all of the starter. `assets/stage/examples/orbit.rs`
   is a finished film of a made-up app: read it for how the parts fit, and take none of its idea,
   colours, camera or music.
6. **Look, fix, repeat:** `bun scripts/film.ts check <film-dir>` lists what is wrong without rendering:
   a missing font or picture, the wrong size, and text that the platform covers, cut off, too brief, too small, over other text, or too close in colour to what is
   behind it, or half over the phone. It does not see drawings: a line across a button, or a dot on the
   screen, is for your eyes. The engine builds in `~/.cache/app-launch-studio`, shared by every film.
   `strip <film-dir> -n 24` and `frame <film-dir> 1.2s,9.4s` show the rest. Use the checklist below.
7. **Render:** `bun scripts/film.ts render <film-dir>` writes the MP4 and a contact sheet and
   runs QA and `check`; `ok` is false when `problems` holds an error. For an ad or a post, `out/<name>-covered.png` greys out what the platform
   covers: the story must survive without it.
8. **Review:** follow [references/review.md](../references/review.md) with a reviewer that did not make
   the film, and fix what it finds. Then give the video to the owner. It is a draft until they approve it.
9. **Approve:** when the owner says yes, `bun scripts/film.ts approve <film-dir> --words "<what
   they said>"`. It stands for that exact video: any other render is a draft again.

After a recapture, the script refuses to render with the old moments. Run `film.ts new
<production-dir> <name>` again: it refreshes the recordings and their moments and leaves `src/`
alone.

## The API a film uses

The starter that `new` writes has the `Video` trait and ends in `stage::run(&film, folder, sound)`,
which loads `media/`, sets the encoder and its colours (BT.709) and runs the commands. Keep that ending. Add `use
stage::{Area, Lift, arrive, ramp};` as you need them, and build on it with this; the comments in `assets/stage/src/` say more.

```rust
// Setup, in Film::new. Scene units: the screen is 0.70 wide, centred on the origin, facing +Z.
let phone = Phone::new(&mut scene, take.height / take.width, PhoneLook { frame: 0x6b6460, roughness: 0.28 });
let row = take.area("row")?;                          // or Area::px(x0, y0, x1, y1, take.width, take.height)
let card = phone.card(&mut scene, row, 0.02, 0xffffff); // corner radius in scene units, the paper colour
let bar = phone.block(&mut scene, row.part(0.0, 0.0, 0.5, 1.0), 0x3355ff);  // side colour
// The camera: seconds, scene units and degrees. Azimuth turns right, elevation up, roll tilts;
// blur softens what is out of focus (0 none). 3.6 away at 30° of lens shows the whole phone.
let path = Path::new(30.0, vec![Shot { at: 0.0, target: phone.point(0.5, 0.4, 0.0), distance: 3.6, azimuth: -20.0, elevation: 5.0, roll: 0.0, blur: 0.0 }]);

// The ground is BACKGROUND_COLOR, or SVG drawn under the 3D image. The light: studio reflections
// come with the starter (Environment::studio().intensity(0.75) dims them); add lamps to it.
scene.add(Node::light(Light::ambient(Rgb::WHITE, 0.4)));
scene.add(Node::light(Light::directional(Rgb::hex(0xfff6ea), 3.0, vec3(-1.6, 2.0, 3.0))));  // where it comes from

// Every frame, at film second t. 0 on the glass; about 0.1 to 0.3 floats.
let picture = Arc::new(picture);
phone.show(&mut scene, &picture);
let up = ramp(t, 3.0, 3.8) - ramp(t, 6.0, 6.8);       // ramp: smooth in and out; arrive: fast, then settles
card.raise(&mut scene, &picture, 0.18 * up, 1.0 + 0.06 * up);

// Sound, in run(). at, volume 0 to 1, pan -1 to 1; notes are MIDI numbers.
mix.tap(at, 0.6); mix.kick(at, 0.8); mix.clap(at, 0.4); mix.hat(at, 0.2, 0.3);
mix.bass(at, 40.0, 0.5, 0.5); mix.pluck(at, 64.0, 0.3, 0.0); mix.pad(at, 52.0, 4.0, 0.2, 0.0);
mix.add(at, length, volume, pan, |s| (s * 440.0 * std::f32::consts::TAU).sin());  // your own voice
mix.finish(0.5)                                        // fades out over the last 0.5 s
```

Text and pictures are SVG over the 3D image, inside `fframes::svgr!`, in pixels of the film:

```rust
<text x="540" y="300" text-anchor="middle" font-family="Orbit Serif" font-weight="600" font-size="92"
      fill="#15181C" opacity={ramp(t, 0.4, 0.9)}>{"Split it in a second"}</text>
<image href="icon.png" x="440" y="700" width="200" height="200" />
```

- Fonts: copy the app's `.ttf` or `.otf` files into the film's `media/`; `font-family` is the name
  inside the file. Fonts installed on the Mac are not used: text in one draws nothing, and
  `frame` and `render` warn "No match for ... font-family". The same warning about Arial from
  `strip` is only its own time labels.
- `camera.project(point, WIDTH, HEIGHT)` says where a point of the scene lands on the film, to draw a
  touch or a line there. It is an `Option`: behind the camera there is nothing to draw. An imported
  recording has no taps: measure where the finger goes on `screen`.
- `block` has square corners; for a pill or a rounded button, `card` takes a radius.
- Pictures: files in `media/`, by name. `new` puts the store icon there as `icon.png` when
  `app.icon` is set. The store rounds it: clip it with a radius of about 22 % of its side.

## Camera and picture

- Areas come by name from an e2e test (`take.area("row")`, see [e2e](e2e.md)). Without one, they are
  fractions of the recording: measure them on
  `bun scripts/film.ts screen <film-dir> <scenario> <moment>`, the recording's own frame at full
  size (`Area::px` takes pixels); a layout that moves between two taps needs its own areas.
- `card` needs the app's own paper colour for the place it leaves. `block` needs the side
  colour; give it the swatch's, and light the faces the camera sees.
- Frame for the text: keep it off the phone and inside the margins of the destination (`new` prints
  them, `check` measures them). To make room above, aim the camera higher on the phone.
- Move the camera all the time, slowly; turn more than about 45° in a second only on purpose.
  Prefer one continuous path to cuts. Land big changes on a beat or a tap.
- `ToneMapping::Linear` keeps the app's colours exact.

## The App Store preview

Apple accepts only "video screen captures of the app itself", with narration and text over them (App
Review 2.3.4). The 3D film breaks that rule: never upload it as a preview. `--for app-store` starts from
a starter of its own, with the recording whole (`play.flat`) and no phone.

- **15 to 30 seconds**, up to three previews per language. It plays muted and by itself on the product
  page and in search, so the first two seconds and the text carry it. The picture at second 5 is the
  poster unless another is picked in App Store Connect: tell the owner which second shows the result.
- A take shorter than 15 s: join two scenarios that tell one story, with a dissolve of 5 frames or so
  (longer, two screens of text pile up), and hold up to 3 s where the viewer reads: cues wait by
  themselves, and a longer still picture fails QA. `new` starts you with cues that do this, and its
  `notes` say when the recording is too short even so: then ask for a longer one before you build
  anything. Joining two, put them in the order that keeps balances, counts and dates true: the
  second must start where the first left the app. Never slow it down or loop it.
- Text in short lines, on a solid strip in the app's colours, over a part of the screen where nothing is
  happening, and gone before the next tap there. Cover whole rows, never half of one. The last strip stays
  to the last frame. A soft circle where the finger lands is allowed; it ends before the screen changes.
- No hands, devices, prices, other platforms, or footage from outside the app, and no transition that
  the app does not have beyond a fade or a dissolve.
- If what it shows needs an account, a subscription or a purchase, say so in the text. Check that the
  live version has it. Names and data on screen are made up; the content is the owner's to show.
- `render` fails on what App Store Connect rejects: length, size, frame rate, codec, no stereo sound.

## Checklist

- [ ] No frame shows a screen before its tap, or anything `PRODUCT.md` keeps off camera.
- [ ] Rising pieces line up with the picture when they leave and when they land.
- [ ] `check` has no errors, and each warning is a decision. Text never touches the phone.
- [ ] Without sound, the film still says what the app does. The app is on screen within 3 seconds.
- [ ] No side of a block is black, no shadow is cut by a straight edge.
- [ ] Every claim and call to action is in `PRODUCT.md`. A store is named only if the app is in it.
- [ ] The closing card shows the app's store icon (the file the app ships, rounded as the store
      does) and its full store name, long enough to recognise it in a search.
- [ ] Lines, waves and marks taken from the app's UI stay flat, in its own accent; only the phone,
      its pieces and the camera are 3D, unless the owner asks otherwise.
- [ ] `loudness` in the render's report: near -14 LUFS when there is music; a film with only taps
      and clicks is quieter and has no target. True peak under -1 dBFS either way.
- [ ] The owner has watched it: stills do not show whether the motion feels right.

## Limits

The margins of ads come from the platforms' templates of December 2026 and may change: preview the ad
in the platform before paying for it. `check` reads the film's own text only: a button, an icon or a
tap under the covered part is for the reviewer to see. FFrames is MIT; the film links FFmpeg and x264 (GPL) on this machine, which matters only
if someone distributes the compiled program, not for the video.
