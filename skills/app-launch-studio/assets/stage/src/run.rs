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

/// Every text on screen, ten times a second, as JSON: `{seconds, width, height, canvas: [w, h], frames: [{t,
/// texts: [{text, size, box: [x0, y0, x1, y1], shown, opacity, color}]}]}`. `shown` is how much of it
/// its clips and the edges let through; `color` is null for a gradient. `canvas` is the size of the
/// SVG the film draws, which must be the film's own. Text inside the recording is a picture, not text: it is not listed.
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
        walk(tree.root(), 1.0, edges, &mut found);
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

/// The box a rectangle covers after a transform.
fn moved(r: usvgr::Rect, m: usvgr::Transform) -> Box4 {
    let corners = [(r.left(), r.top()), (r.right(), r.top()), (r.left(), r.bottom()), (r.right(), r.bottom())]
        .map(|(x, y)| (m.sx * x + m.kx * y + m.tx, m.ky * x + m.sy * y + m.ty));
    corners.iter().fold([f32::MAX, f32::MAX, f32::MIN, f32::MIN], |b, &(x, y)| {
        [b[0].min(x), b[1].min(y), b[2].max(x), b[3].max(y)]
    })
}

fn walk(group: &usvgr::Group, opacity: f32, window: Box4, out: &mut Vec<serde_json::Value>) {
    let opacity = opacity * group.opacity().get();
    if opacity < 0.01 {
        return;
    }
    let window = group.clip_path().map_or(window, |clip| {
        let m = group.abs_transform().pre_concat(clip.transform());
        meet(window, moved(clip.root().abs_bounding_box(), m))
    });
    for node in group.children() {
        match node {
            Node::Group(inner) => walk(inner, opacity, window, out),
            Node::Text(text) => {
                let b = text.abs_bounding_box();
                let whole = [b.left(), b.top(), b.right(), b.bottom()];
                let content = text.chunks().iter().map(|c| c.text()).collect::<Vec<_>>().join(" ");
                let seen = text.chunks().iter().flat_map(|c| c.spans()).any(|s| s.visibility() == usvgr::Visibility::Visible);
                if !seen || content.trim().is_empty() || area(whole) <= 0.0 {
                    continue;
                }
                let m = text.abs_transform();
                let spans = text.chunks().iter().flat_map(|c| c.spans());
                let size = spans.map(|s| s.font_size().get()).fold(0.0f32, f32::max) * m.ky.hypot(m.sy);
                let fill = text.chunks().iter().flat_map(|c| c.spans())
                    .filter_map(|s| s.fill().map(|f| f.opacity().get())).fold(0.0f32, f32::max);
                let color = text.chunks().iter().flat_map(|c| c.spans()).find_map(|s| match s.fill()?.paint() {
                    usvgr::Paint::Color(c) => Some([c.red, c.green, c.blue]),
                    _ => None,
                });
                out.push(serde_json::json!({
                    "color": color, "text": content, "size": size, "box": whole,
                    "shown": area(meet(whole, window)) / area(whole), "opacity": opacity * fill,
                }));
            }
            _ => {}
        }
    }
}
