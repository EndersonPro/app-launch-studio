use fframes::{
    AudioData, EncoderOptions, MediaDirectory, MediaProcessingOptions, Previewer, RenderOptions, Video, YuvMatrix,
    usvgr::{self, Node},
};
use std::{path::Path as FsPath, process::ExitCode};

/// The film's command line: `render`, `frame`, `strip`, `inspect`... from FFrames, and `texts`,
/// which `film.ts check` reads. `folder` is the film's own (`env!("CARGO_MANIFEST_DIR")`):
/// everything in its `media/` is available by name, and `sound` plays as the track "mix".
///
/// The encoder is the same for every film, so the colours of the app arrive as they are:
/// H.264 in BT.709, the matrix players expect of HD video. A film for the App Store
/// (`film.json`) is encoded at the rate Apple asks for.
pub fn run<V: Video + Send + Sync>(film: &V, folder: impl AsRef<FsPath>, sound: AudioData<'_>) -> Result<ExitCode, String> {
    let folder = folder.as_ref();
    let store = std::fs::read_to_string(folder.join("film.json"))
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .is_some_and(|v| v["for"] == "app-store");
    let files = MediaDirectory::read_folder(folder.join("media")).map_err(|e| e.to_string())?;
    let media = files
        .process_media_source_with_options(MediaProcessingOptions { decode_video_audio: false })
        .map_err(|e| e.to_string())?
        .with_audio("mix", sound);
    let quality: &[(&str, &str)] = &[("crf", "17"), ("preset", "medium"), ("profile", "high"), ("level", "4.0")];
    // Apple wants 10 to 12 Mbps, and a screen that hardly moves needs far less: `nal-hrd=cbr` fills it
    // (12 here comes out near 10.5 over the file).
    let apple: &[(&str, &str)] = &[
        ("preset", "medium"), ("profile", "high"), ("level", "4.0"),
        ("x264-params", "nal-hrd=cbr:bitrate=12000:vbv-maxrate=12000:vbv-bufsize=12000"),
    ];
    let options = RenderOptions {
        media: Some(&media),
        audio_encoder_options: EncoderOptions { bitrate: Some(256_000), sample_rate: crate::RATE as usize, ..Default::default() },
        video_encoder_options: EncoderOptions {
            preferred_encoder: Some("libx264"),
            color_matrix: YuvMatrix::Bt709,
            bitrate: store.then_some(12_000_000),
            codec_params: Some(if store { apple } else { quality }),
            ..Default::default()
        },
        ..Default::default()
    };
    if std::env::args().nth(1).as_deref() == Some("texts") {
        println!("{}", texts(film, &options)?);
        return Ok(ExitCode::SUCCESS);
    }
    Ok(fframes::cli::new(film, options).run())
}

/// Every text on screen, ten times a second, as JSON for scripts/lib/texts.ts. `box` holds the
/// letters (without the room for accents and descenders), `turned` is the same box with the text
/// laid level and `angle` how much it was tilted; `shown` is the part of it its clips and the edges
/// let through; `colors` is empty for a gradient; what a mask leaves is not known, only that there is one. `canvas` is the size of the SVG the film draws,
/// which must be the film's own. Text inside the recording is a picture, not text: it is not listed.
fn texts<V: Video + Send + Sync>(film: &V, options: &RenderOptions<'_, '_>) -> Result<String, String> {
    let mut preview = Previewer::new(film, options).map_err(|e| e.to_string())?;
    let total = preview.timeline_report().duration_frames;
    let step = (V::FPS / 10).max(1);
    let (mut frames, mut canvas) = (vec![], [V::WIDTH as f32, V::HEIGHT as f32]);
    let edges = [0.0, 0.0, V::WIDTH as f32, V::HEIGHT as f32];
    for frame in (0..total).step_by(step) {
        let tree = preview.svg_tree(frame).map_err(|e| e.to_string())?;
        let mut found = vec![];
        let size = [tree.size().width(), tree.size().height()];
        if size != [V::WIDTH as f32, V::HEIGHT as f32] {
            canvas = size;
        }
        walk(tree.root(), 1.0, edges, false, &mut found);
        frames.push(serde_json::json!({ "t": frame as f32 / V::FPS as f32, "texts": found }));
    }
    Ok(serde_json::json!({
        "seconds": total as f32 / V::FPS as f32, "width": V::WIDTH, "height": V::HEIGHT, "canvas": canvas, "frames": frames,
    })
    .to_string())
}

type Box4 = [f32; 4];

fn meet(a: Box4, b: Box4) -> Box4 {
    [a[0].max(b[0]), a[1].max(b[1]), a[2].min(b[2]), a[3].min(b[3])]
}

fn area(b: Box4) -> f32 {
    (b[2] - b[0]).max(0.0) * (b[3] - b[1]).max(0.0)
}

/// The box a rectangle covers after a transform and a turn of `-angle`.
fn moved(r: Box4, m: usvgr::Transform, angle: f32) -> Box4 {
    let (sin, cos) = (-angle).sin_cos();
    let corners = [(r[0], r[1]), (r[2], r[1]), (r[0], r[3]), (r[2], r[3])]
        .map(|(x, y)| (m.sx * x + m.kx * y + m.tx, m.ky * x + m.sy * y + m.ty))
        .map(|(x, y)| (x * cos - y * sin, x * sin + y * cos));
    corners.iter().fold([f32::MAX, f32::MAX, f32::MIN, f32::MIN], |b, &(x, y)| {
        [b[0].min(x), b[1].min(y), b[2].max(x), b[3].max(y)]
    })
}

fn sides(r: usvgr::Rect) -> Box4 {
    [r.left(), r.top(), r.right(), r.bottom()]
}

fn rgb(paint: &usvgr::Paint) -> Option<[u8; 3]> {
    match paint {
        usvgr::Paint::Color(c) => Some([c.red, c.green, c.blue]),
        _ => None,
    }
}

fn walk(group: &usvgr::Group, opacity: f32, window: Box4, masked: bool, out: &mut Vec<serde_json::Value>) {
    let opacity = opacity * group.opacity().get();
    if opacity < 0.01 {
        return;
    }
    let window = group.clip_path().map_or(window, |clip| {
        let m = group.abs_transform().pre_concat(clip.transform());
        meet(window, moved(sides(clip.root().abs_bounding_box()), m, 0.0))
    });
    let masked = masked || group.mask().is_some();
    for node in group.children() {
        match node {
            Node::Group(inner) => walk(inner, opacity, window, masked, out),
            Node::Text(text) => {
                let content = text.chunks().iter().map(|c| c.text()).collect::<Vec<_>>().join(" ");
                let spans: Vec<_> = text.chunks().iter().flat_map(|c| c.spans())
                    .filter(|s| s.visibility() == usvgr::Visibility::Visible).collect();
                let m = text.abs_transform();
                let angle = m.ky.atan2(m.sx);
                let b = sides(text.bounding_box());
                let room = (b[3] - b[1]) * 0.2;
                let letters = [b[0], b[1] + room, b[2], b[3] - room];
                let whole = moved(letters, m, 0.0);
                if spans.is_empty() || content.trim().is_empty() || area(whole) <= 0.0 {
                    continue;
                }
                let grown = m.kx.hypot(m.sy);
                let mut colors: Vec<[u8; 3]> = vec![];
                for color in spans.iter().filter_map(|s| rgb(s.fill()?.paint())) {
                    if !colors.contains(&color) {
                        colors.push(color);
                    }
                }
                let outline = spans.iter().find_map(|s| {
                    let stroke = s.stroke().filter(|k| k.opacity().get() > 0.9)?;
                    Some(serde_json::json!({ "color": rgb(stroke.paint())?, "width": stroke.width().get() * grown }))
                });
                let fill = spans.iter().filter_map(|s| s.fill().map(|f| f.opacity().get())).fold(0.0f32, f32::max);
                out.push(serde_json::json!({
                    "text": content, "colors": colors, "outline": outline,
                    "size": spans.iter().map(|s| s.font_size().get()).fold(0.0f32, f32::max) * grown,
                    "box": whole, "turned": moved(letters, m, angle), "angle": angle.to_degrees(),
                    "shown": area(meet(whole, window)) / area(whole), "opacity": opacity * fill, "masked": masked,
                }));
            }
            _ => {}
        }
    }
}
