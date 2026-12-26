use crate::Area;
use std::{collections::HashMap, path::Path as FsPath};

/// A recording and what App Launch Studio knows about it. `film.ts new` writes it as
/// `takes/<id>.json`: the time of every frame, the marks and the taps, in recording seconds.
#[derive(Debug, Clone)]
pub struct Take {
    /// The video's name in the film's media folder.
    pub file: String,
    pub width: f32,
    pub height: f32,
    frames: Vec<f64>,
    marks: HashMap<String, f64>,
    taps: Vec<(f64, Option<(f32, f32)>)>,
    areas: HashMap<String, Area>,
}

impl Take {
    pub fn load(film: impl AsRef<FsPath>, id: &str) -> Result<Self, String> {
        let path = film.as_ref().join("takes").join(format!("{id}.json"));
        let text = std::fs::read_to_string(&path).map_err(|e| format!("{}: {e}", path.display()))?;
        Self::parse(&text).map_err(|e| format!("{}: {e}", path.display()))
    }

    pub fn parse(text: &str) -> Result<Self, String> {
        let v: serde_json::Value = serde_json::from_str(text).map_err(|e| e.to_string())?;
        let number = |v: &serde_json::Value, key: &str| v[key].as_f64().ok_or(format!("no {key}"));
        let frames: Vec<f64> =
            v["frames"].as_array().ok_or("no frames")?.iter().filter_map(|f| f.as_f64()).collect();
        if frames.is_empty() || frames.windows(2).any(|w| w[1] <= w[0]) {
            return Err("frames must be increasing times".into());
        }
        let marks = v["marks"].as_object().ok_or("no marks")?.iter()
            .filter_map(|(name, t)| Some((name.clone(), t.as_f64()?))).collect();
        let taps = v["taps"].as_array().ok_or("no taps")?.iter()
            .filter_map(|tap| {
                let point = tap["x"].as_f64().zip(tap["y"].as_f64()).map(|(x, y)| (x as f32, y as f32));
                Some((tap["t"].as_f64()?, point))
            })
            .collect();
        // Only takes filmed by an e2e test have them.
        let areas = v["areas"].as_object().into_iter().flatten()
            .filter_map(|(name, a)| {
                let side = |key: &str| a[key].as_f64().map(|n| n as f32);
                Some((name.clone(), Area::new(side("x0")?, side("y0")?, side("x1")?, side("y1")?)))
            })
            .collect();
        Ok(Self {
            file: v["file"].as_str().ok_or("no file")?.to_owned(),
            width: number(&v, "width")? as f32,
            height: number(&v, "height")? as f32,
            frames,
            marks,
            taps,
            areas,
        })
    }

    /// Recording seconds of a moment: a mark (`send`), a tap by its order (`tap1`), either with
    /// an offset (`send-0.3`), or plain seconds (`12.4`).
    pub fn at(&self, moment: &str) -> Result<f64, String> {
        if let Ok(t) = moment.parse::<f64>() {
            return Ok(t);
        }
        if let Some(t) = self.named(moment) {
            return Ok(t);
        }
        // Mark names contain hyphens, so the offset is what follows the last sign.
        let known = || {
            if self.marks.is_empty() && self.taps.is_empty() {
                return format!("no moment \"{moment}\": this recording has no marks or taps, so use its seconds, such as \"4.2\"");
            }
            let mut names: Vec<_> = self.marks.keys().cloned().collect();
            names.sort();
            format!("no moment \"{moment}\"; marks: [{}], taps: tap1..tap{}", names.join(", "), self.taps.len())
        };
        let sign = moment.rfind(['+', '-']).ok_or_else(known)?;
        let offset: f64 = moment[sign..].parse().map_err(|_| known())?;
        self.named(&moment[..sign]).map(|t| t + offset).ok_or_else(known)
    }

    fn named(&self, name: &str) -> Option<f64> {
        self.marks.get(name).copied().or_else(|| {
            let n: usize = name.strip_prefix("tap")?.parse().ok()?;
            self.taps.get(n.checked_sub(1)?).map(|tap| tap.0)
        })
    }

    /// Where tap `n` (from 1) touched, as fractions of the screen, when the recorder knew it.
    pub fn touched(&self, n: usize) -> Option<(f32, f32)> {
        self.taps.get(n.checked_sub(1)?)?.1
    }

    /// Where an element the test named (`film.area`) was on screen.
    pub fn area(&self, name: &str) -> Result<Area, String> {
        self.areas.get(name).copied().ok_or_else(|| {
            let mut names: Vec<_> = self.areas.keys().cloned().collect();
            names.sort();
            format!("no area \"{name}\"; the test named: [{}]", names.join(", "))
        })
    }

    /// The second to ask FFrames for so that it draws the frame on screen at `t`.
    ///
    /// The simulator writes a frame only when the picture changes, and FFrames takes the first
    /// frame at or after a time: asked for a still moment, it would show the NEXT screen, before
    /// its tap. This finds the frame that was really showing and asks for a hair before it.
    pub fn shown(&self, t: f64) -> f64 {
        // A moment is rounded to the millisecond; the frame that made it may be a hair later.
        let i = self.frames.partition_point(|&f| f <= t + 0.002).max(1) - 1;
        let before = if i == 0 { 0.0 } else { self.frames[i] - self.frames[i - 1] };
        (self.frames[i] - (before / 2.0).min(0.001)).max(0.0)
    }

    /// Says which moment of the recording plays when. Each cue is (film second, moment): from
    /// that second the recording runs at its own speed from that moment. It never runs past the
    /// moment of the next cue: it waits on the last picture before it, so the next screen
    /// arrives with its cue.
    pub fn play(&self, cues: &[(f32, &str)]) -> Result<Playback, String> {
        let cues = cues.iter().map(|&(film, moment)| Ok((film, self.at(moment)?))).collect::<Result<Vec<_>, String>>()?;
        if cues.is_empty() || cues.windows(2).any(|w| w[1].0 <= w[0].0) {
            return Err("cues must be in film order".into());
        }
        Ok(Playback { take: self.clone(), cues })
    }
}

/// A [`Take`] laid on the film's timeline.
#[derive(Debug, Clone)]
pub struct Playback {
    pub take: Take,
    cues: Vec<(f32, f64)>,
}

impl Playback {
    /// Recording seconds playing at film second `t`.
    pub fn raw(&self, t: f32) -> f64 {
        let i = self.cues.iter().rposition(|c| c.0 <= t + 1e-4).unwrap_or(0);
        let (film, start) = self.cues[i];
        let now = start + f64::from((t - film).max(0.0));
        match self.cues.get(i + 1) {
            // Short of the next cue by more than the rounding `shown` forgives.
            Some(&(_, next)) if next > start => now.min((next - 0.004).max(start)),
            _ => now,
        }
    }

    /// The recording's image on screen at film second `t`.
    ///
    /// To go back, or far ahead, the engine seeks to a keyframe, and in a recording with B-frames and
    /// long still parts that can be one AFTER the moment: it takes the first picture from there, and
    /// the film gets one frame of the end of the recording in the middle. Every picture says when it
    /// is from, so a wrong one is read again: from a keyframe before it, and on without seeking.
    fn image<'a>(
        &self,
        frame: &fframes::Frame,
        ctx: &fframes::FFramesContext<'_, '_>,
        t: f32,
    ) -> Option<fframes::media::ImageData<'a>> {
        use fframes::FFramesSyncedVideoFrame;
        // Less than the time between two frames, and more than the hair `shown` takes off.
        const SAME: f64 = 0.004;
        // The engine reads on, without a seek, to moments up to 2 s ahead of the last one.
        const STEP: f64 = 1.5;
        let asked = self.take.shown(self.raw(t));
        let read = |at: f64| frame.video_frame_at(ctx, &self.take.file, at, None);
        let when = |at: f64| read(at).map(|found| f64::from(found.timestamp_seconds()));
        let found = read(asked)?;
        if (f64::from(found.timestamp_seconds()) - asked).abs() < SAME {
            return Some(found.into_image());
        }
        let mut back = STEP;
        while asked > back && when(asked - back).is_none_or(|got| got > asked + SAME) {
            back *= 2.0;
        }
        let mut at = (asked - back).max(0.0);
        when(at);
        while asked - at > STEP {
            at += STEP;
            when(at);
        }
        let found = read(asked)?;
        // A film with a wrong picture in it is worse than no film.
        let got = f64::from(found.timestamp_seconds());
        assert!((got - asked).abs() < SAME, "{}: asked for the picture at {asked:.3} s and got {got:.3} s (film {t:.2} s)", self.take.file);
        Some(found.into_image())
    }

    /// The picture of the recording at film second `t`.
    pub fn picture(
        &self,
        frame: &fframes::Frame,
        ctx: &fframes::FFramesContext<'_, '_>,
        t: f32,
    ) -> Option<fframes::three_d::Texture> {
        Some(fframes::three_d::Texture::from_image(&self.image(frame, ctx, t)?))
    }

    /// The picture at film second `t`, flat: for a film that shows the recording itself
    /// (`<image href={picture.href()} .../>`), as the App Store asks.
    pub fn flat<'a>(
        &self,
        frame: &fframes::Frame,
        ctx: &fframes::FFramesContext<'a, '_>,
        t: f32,
    ) -> Option<fframes::media::ImageData<'a>> {
        self.image(frame, ctx, t)
    }
}
