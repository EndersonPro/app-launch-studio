//! A finished film, to see how the parts fit together. It is NOT a template: Orbit (a made-up app
//! where friends share lists) has its own idea, and so must yours.
//!
//! The idea: in Orbit a list is alone until you share it. So the film starts close and alone on one
//! list; the tap on "Share" is the first beat of the music, and each friend who joins lifts off the
//! screen on a beat of its own. For `social`, 14 seconds, from a scenario with the marks `share` and
//! `joined`, and the areas `ana` and `ben`.
use fframes::{
    AudioMap, AudioTimestamp::{Eof, Second}, AudioTrack, Color, Duration, FFramesContext, Frame, Svgr,
    Transform, Video, three_d::*,
};
use stage::{Lift, Mix, Path, Phone, PhoneLook, Playback, Shot, Take, arrive, ramp};
use std::{process::ExitCode, sync::Arc};

// The timeline comes first. Picture, camera, text and sound all read these.
const BEAT: f32 = 0.5; // 120 bpm
const SHARE: f32 = 3.0;
const JOINED: f32 = 4.5;
const FRIENDS: f32 = 5.0; // one per beat from here
const LAND: f32 = 7.2;
const CARD: f32 = 9.5;
const SECONDS: f32 = 14.0;

// From DESIGN.md: the app's own colours.
const NIGHT: &str = "#171A2B";
const MOON: &str = "#F4F1E8";

struct Film {
    scene: Scene,
    phone: Phone,
    friends: Vec<Lift>,
    play: Playback,
    path: Path,
    renderer: Renderer,
}

impl Film {
    fn new(take: &Take) -> Result<Self, String> {
        let mut scene = Scene::new().environment(Environment::studio().intensity(0.7));
        let phone = Phone::new(&mut scene, take.height / take.width, PhoneLook { frame: 0x2c3048, roughness: 0.35 });
        // The test named where each friend's row is. White is the paper the app has behind them.
        let friends = ["ana", "ben"].iter()
            .map(|name| Ok(phone.card(&mut scene, take.area(name)?, 0.02, 0xffffff)))
            .collect::<Result<Vec<_>, String>>()?;
        scene.add(Node::light(Light::directional(Rgb::hex(0xfff2dd), 2.6, vec3(-1.4, 2.0, 3.0))));
        let shot = |at, target, distance, azimuth, elevation| Shot { at, target, distance, azimuth, elevation, roll: 0., blur: 0. };
        let path = Path::new(30.0, vec![
            // The whole phone, low, with the title above it; then in to the button it will press, and
            // back, to make room for the friends.
            shot(0.0, vec3(0.05, 0.30, 0.), 4.3, -22., 3.),
            shot(1.8, vec3(0.03, 0.27, 0.), 4.0, -18., 3.),
            shot(SHARE, phone.point(0.5, 0.72, 0.), 2.2, -8., 2.),
            shot(FRIENDS, phone.point(0.5, 0.42, 0.), 2.5, 14., -4.),
            shot(LAND, phone.point(0.5, 0.42, 0.), 2.7, 20., -6.),
            // The whole phone, low in the frame: the title goes above it.
            shot(LAND + 1.1, vec3(0., 0.27, 0.), 4.2, 2., -1.),
            shot(CARD, vec3(0., 0.26, 0.), 4.1, -6., 0.),
        ]);
        Ok(Self {
            // The recording waits before each cue, so the next screen never shows before its tap.
            play: take.play(&[(0.0, "share-2"), (SHARE, "share"), (JOINED, "joined")])?,
            renderer: Renderer::new(Self::WIDTH as u32, Self::HEIGHT as u32).tone_mapping(ToneMapping::Linear),
            scene, phone, friends, path,
        })
    }
}

/// A line that rises into place and leaves the way it came.
fn line(t: f32, from: f32, to: f32, y: f32, size: f32, text: &'static str) -> Svgr<'static> {
    if t < from || t > to + 0.3 {
        return Svgr::empty();
    }
    let up = 0.5 * size * (1.0 - arrive(t, from, from + 0.5));
    fframes::svgr!(<g opacity={ramp(t, from, from + 0.3) * (1.0 - ramp(t, to, to + 0.3))} transform={Transform::translate(0., up)}>
        <text x="90" y={y} font-family="Orbit Serif" font-weight="600" font-size={size} fill={MOON}>{text}</text>
    </g>)
}

impl Video for Film {
    const FPS: usize = 30;
    const WIDTH: usize = 1080;
    const HEIGHT: usize = 1920;
    const BACKGROUND_COLOR: Color = Color::rgb(23, 26, 43);
    fn duration(&self) -> Duration<'_> {
        Duration::Seconds(SECONDS)
    }
    fn audio(&self) -> AudioMap<'_> {
        AudioMap::from([AudioTrack::new("mix", Second(0.0)..Eof)])
    }
    fn render_frame<'a>(&'a self, frame: Frame, ctx: &FFramesContext<'a, '_>) -> Svgr<'a> {
        let t = frame.seconds();
        let camera = self.path.camera(t);
        let mut scene = self.scene.clone();
        if let Some(picture) = self.play.picture(&frame, ctx, t) {
            let picture = Arc::new(picture);
            self.phone.show(&mut scene, &picture);
            for (i, friend) in self.friends.iter().enumerate() {
                let at = FRIENDS + i as f32 * BEAT;
                friend.raise(&mut scene, &picture, 0.14 * arrive(t, at, at + 0.5) * (1.0 - ramp(t, LAND, LAND + 0.5)), 1.0);
            }
        }
        // At the end the phone sinks and leaves the ground to the closing card.
        scene[self.phone.node].position.y -= 2.8 * ramp(t, CARD, CARD + 0.6);
        let image = self.renderer.render(&scene, &camera);
        // Where the finger lands, as the camera sees it.
        let finger = self.play.take.touched(1)
            .and_then(|(x, y)| camera.project(self.phone.point(x, y, 0.), Self::WIDTH as f32, Self::HEIGHT as f32));
        let press = (t - SHARE + 0.1) / 0.4;
        let closing = arrive(t, CARD + 0.25, CARD + 0.75);
        fframes::svgr!(<svg xmlns="http://www.w3.org/2000/svg" width={Self::WIDTH} height={Self::HEIGHT}>
            <rect width={Self::WIDTH} height={Self::HEIGHT} fill={NIGHT} />
            <image href={image.href()} x="0" y="0" width={Self::WIDTH} height={Self::HEIGHT} />
            {finger.filter(|_| (0.0..1.0).contains(&press)).map(|p| fframes::svgr!(
                <circle cx={p.x} cy={p.y} r={30. + 60. * press} fill="none" stroke={NIGHT} stroke-width="6" opacity={1. - press} />
            )).unwrap_or_default()}
            {line(t, -0.4, 1.7, 330., 84., "Your list is lonely.")}
            {line(t, LAND + 0.68, CARD - 0.05, 330., 84., "Now it has friends.")}
            // The store's icon and the full store name, long enough to find it in a search.
            <g opacity={closing}>
                <defs><clipPath id="icon"><rect x="90" y="560" width="240" height="240" rx="53" /></clipPath></defs>
                <image href="icon.png" x="90" y="560" width="240" height="240" clip-path="url(#icon)" />
            </g>
            {line(t, CARD + 0.3, SECONDS, 960., 150., "Orbit")}
            {line(t, CARD + 0.4, SECONDS, 1060., 78., "Shared Tasks")}
            {line(t, CARD + 0.7, SECONDS, 1200., 54., "On the App Store")}
        </svg>)
    }
}

fn sound() -> fframes::AudioData<'static> {
    let mut mix = Mix::new(SECONDS);
    // One note, alone, until the tap brings the rest.
    for i in 0..3 {
        mix.pluck(0.5 + i as f32, 69., 0.35, 0.0);
    }
    mix.tap(SHARE, 0.7);
    let bars = ((CARD - SHARE) / (4.0 * BEAT)).ceil() as usize;
    for bar in 0..bars {
        let at = SHARE + bar as f32 * 4.0 * BEAT;
        let root = [45., 41., 48., 43.][bar % 4];
        mix.bass(at, root, 1.6, 0.5);
        for (k, up) in [12., 19., 24.].iter().enumerate() {
            mix.pad(at, root + up, 2.2, 0.16, k as f32 * 0.5 - 0.5);
        }
        for beat in 0..4 {
            mix.kick(at + beat as f32 * BEAT, 0.6);
            mix.hat(at + (beat as f32 + 0.5) * BEAT, 0.2, 0.3);
        }
    }
    for (i, note) in [76., 81.].iter().enumerate() {
        mix.pluck(FRIENDS + i as f32 * BEAT, *note, 0.5, i as f32 * 0.6 - 0.3);
    }
    for (k, note) in [57., 64., 69., 76.].iter().enumerate() {
        mix.pad(CARD, *note, 4.0, 0.16, k as f32 * 0.4 - 0.6);
    }
    mix.finish(1.2)
}

fn main() -> ExitCode {
    let folder = env!("CARGO_MANIFEST_DIR");
    let made = Take::load(folder, "share-list").and_then(|take| stage::run(&Film::new(&take)?, folder, sound()));
    made.unwrap_or_else(|error| {
        eprintln!("{error}");
        ExitCode::FAILURE
    })
}
