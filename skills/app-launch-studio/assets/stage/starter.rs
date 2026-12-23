//! Starter: the recording on a phone that turns, and nothing else. It is here to prove the
//! toolchain, not to be the film. Replace the ground, the light, the camera path, the type and
//! the sound with a direction made for this app (workflows/film.md).
use fframes::{
    AudioMap, AudioTimestamp::{Eof, Second}, AudioTrack, Color, Duration, FFramesContext, Frame,
    MediaDirectory, MediaProcessingOptions, Svgr, Video, three_d::*,
};
use stage::{Mix, Path, Phone, PhoneLook, Playback, Shot, Take};
use std::{path::PathBuf, process::ExitCode, sync::Arc};

const SECONDS: f32 = 6.0;

struct Film {
    scene: Scene,
    phone: Phone,
    play: Playback,
    path: Path,
    renderer: Renderer,
}

impl Film {
    fn new(take: &Take) -> Result<Self, String> {
        let mut scene = Scene::new().environment(Environment::studio());
        let phone = Phone::new(&mut scene, take.height / take.width, PhoneLook::default());
        let shot = |at, azimuth| Shot { at, target: vec3(0., 0., 0.), distance: 3.6, azimuth, elevation: 0., roll: 0., blur: 0. };
        Ok(Self {
            scene,
            phone,
            play: take.play(&[(0.0, "0")])?,
            path: Path::new(30.0, vec![shot(0.0, -28.0), shot(SECONDS, 28.0)]),
            // Linear keeps the app's colours exact.
            renderer: Renderer::new(Self::WIDTH as u32, Self::HEIGHT as u32).tone_mapping(ToneMapping::Linear),
        })
    }
}

impl Video for Film {
    const FPS: usize = 30;
    const WIDTH: usize = 1080;
    const HEIGHT: usize = 1920;
    const BACKGROUND_COLOR: Color = Color::rgb(128, 128, 128);
    fn duration(&self) -> Duration<'_> {
        Duration::Seconds(SECONDS)
    }
    fn audio(&self) -> AudioMap<'_> {
        AudioMap::from([AudioTrack::new("mix", Second(0.0)..Eof)])
    }
    fn render_frame<'a>(&'a self, frame: Frame, ctx: &FFramesContext<'a, '_>) -> Svgr<'a> {
        let t = frame.seconds();
        let mut scene = self.scene.clone();
        if let Some(picture) = self.play.picture(&frame, ctx, t) {
            self.phone.show(&mut scene, &Arc::new(picture));
        }
        let image = self.renderer.render(&scene, &self.path.camera(t));
        fframes::svgr!(<svg xmlns="http://www.w3.org/2000/svg" width={Self::WIDTH} height={Self::HEIGHT}>
            <image href={image.href()} x="0" y="0" width={Self::WIDTH} height={Self::HEIGHT} />
        </svg>)
    }
}

fn run() -> Result<ExitCode, String> {
    let folder = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let take = Take::load(&folder, "SCENARIO_ID")?;
    let mut mix = Mix::new(SECONDS);
    mix.tap(0.5, 0.6);
    let files = MediaDirectory::read_folder(folder.join("media")).map_err(|e| e.to_string())?;
    let media = files
        .process_media_source_with_options(MediaProcessingOptions { decode_video_audio: false })
        .map_err(|e| e.to_string())?
        .with_audio("mix", mix.finish(0.5));
    let options = fframes::RenderOptions {
        media: Some(&media),
        video_encoder_options: fframes::EncoderOptions {
            preferred_encoder: Some("libx264"),
            codec_params: Some(&[("crf", "17"), ("preset", "medium")]),
            ..Default::default()
        },
        ..Default::default()
    };
    Ok(fframes::cli::new(&Film::new(&take)?, options).run())
}

fn main() -> ExitCode {
    run().unwrap_or_else(|error| {
        eprintln!("{error}");
        ExitCode::FAILURE
    })
}
