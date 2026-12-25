//! Starter for an App Store preview: the recording itself, whole, and nothing else. Apple accepts
//! only captures of the app, with text and touch points over them: no phone, no camera, no
//! pictures from outside the app. Replace the cues, the text and the sound (workflows/film.md).
use fframes::{
    AudioMap, AudioTimestamp::{Eof, Second}, AudioTrack, Color, Duration, FFramesContext, Frame, Svgr,
    Video,
};
use stage::{Mix, Playback, Take};
use std::process::ExitCode;

const SECONDS: f32 = FILM_SECONDS; // Apple takes 15 to 30

struct Film {
    play: Playback,
}

impl Film {
    fn new(take: &Take) -> Result<Self, String> {
        // (film second, moment of the recording). It waits on each picture until the next cue, 3 s at
        // most: that is how a short recording gets the time to be read.
        Ok(Self { play: take.play(&[FILM_CUES])? })
    }
}

impl Video for Film {
    const FPS: usize = 30;
    const WIDTH: usize = FILM_WIDTH;
    const HEIGHT: usize = FILM_HEIGHT;
    const BACKGROUND_COLOR: Color = Color::rgb(128, 128, 128);
    fn duration(&self) -> Duration<'_> {
        Duration::Seconds(SECONDS)
    }
    fn audio(&self) -> AudioMap<'_> {
        AudioMap::from([AudioTrack::new("mix", Second(0.0)..Eof)])
    }
    fn render_frame<'a>(&'a self, frame: Frame, ctx: &FFramesContext<'a, '_>) -> Svgr<'a> {
        let t = frame.seconds();
        let screen = self.play.flat(&frame, ctx, t);
        fframes::svgr!(<svg xmlns="http://www.w3.org/2000/svg" width={Self::WIDTH} height={Self::HEIGHT}>
            // FILM_FIT
            {screen.map(|s| fframes::svgr!(<image href={s.href()} x="0" y="0" width={Self::WIDTH} height={Self::HEIGHT} preserveAspectRatio="FILM_SLICE" />)).unwrap_or_default()}
        </svg>)
    }
}

fn sound() -> fframes::AudioData<'static> {
    let mut mix = Mix::new(SECONDS);
    mix.tap(0.5, 0.6);
    mix.finish(0.5)
}

fn main() -> ExitCode {
    let folder = env!("CARGO_MANIFEST_DIR");
    let made = Take::load(folder, "SCENARIO_ID").and_then(|take| stage::run(&Film::new(&take)?, folder, sound()));
    made.unwrap_or_else(|error| {
        eprintln!("{error}");
        ExitCode::FAILURE
    })
}
