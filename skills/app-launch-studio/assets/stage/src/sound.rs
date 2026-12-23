use std::{borrow::Cow, f32::consts::TAU};

/// Samples per second of a [`Mix`].
pub const RATE: u32 = 48_000;

/// Frequency of a MIDI note (69 is the A of 440 Hz).
pub fn midi(note: f32) -> f32 {
    440.0 * 2f32.powf((note - 69.0) / 12.0)
}

/// A stereo track built from synthesised sounds. It is the same on every run.
/// Volumes are linear: 1 is full scale for one sound alone.
pub struct Mix {
    left: Vec<f32>,
    right: Vec<f32>,
}

impl Mix {
    pub fn new(seconds: f32) -> Self {
        let n = (seconds * RATE as f32) as usize;
        Self { left: vec![0.0; n], right: vec![0.0; n] }
    }

    /// Adds `voice(seconds since at)` for `length` seconds. `pan` goes from -1 (left) to 1.
    pub fn add(&mut self, at: f32, length: f32, volume: f32, pan: f32, mut voice: impl FnMut(f32) -> f32) {
        let start = (at * RATE as f32).round() as i64;
        let count = (length * RATE as f32) as i64;
        let angle = (pan.clamp(-1.0, 1.0) + 1.0) * TAU / 8.0;
        let (l, r) = (angle.cos() * volume, angle.sin() * volume);
        for i in 0..count {
            let s = i as f32 / RATE as f32;
            // The last 5 ms fade, so cutting a sound short never clicks.
            let sample = voice(s) * ((length - s) / 0.005).min(1.0);
            if let Ok(at) = usize::try_from(start + i)
                && at < self.left.len()
            {
                self.left[at] += sample * l;
                self.right[at] += sample * r;
            }
        }
    }

    pub fn kick(&mut self, at: f32, volume: f32) {
        // The pitch falls from 150 to 46 Hz; the phase is its integral.
        self.add(at, 0.42, volume, 0.0, |s| {
            let phase = 46.0 * s + (150.0 - 46.0) * 0.035 * (1.0 - (-s / 0.035).exp());
            (TAU * phase).sin() * (-s / 0.13).exp() * (s / 0.002).min(1.0)
        });
    }

    pub fn hat(&mut self, at: f32, volume: f32, pan: f32) {
        let (mut noise, mut last) = (Noise::new(at), 0.0);
        self.add(at, 0.09, volume, pan, move |s| {
            let n = noise.next();
            let high = n - last;
            last = n;
            high * 0.5 * (-s / 0.018).exp()
        });
    }

    pub fn clap(&mut self, at: f32, volume: f32) {
        let (mut noise, mut low, mut band) = (Noise::new(at), 0.0f32, 0.0f32);
        self.add(at, 0.26, volume, 0.0, move |s| {
            // A state-variable band-pass around 1.5 kHz; three quick hits and a tail.
            let f = 2.0 * (std::f32::consts::PI * 1500.0 / RATE as f32).sin();
            low += f * band;
            let high = noise.next() - low - 0.8 * band;
            band += f * high;
            let hits: f32 = [0.0, 0.011, 0.023].iter().filter(|&&d| s >= d).map(|d| (-(s - d) / 0.007).exp()).sum();
            band * (hits * 0.6 + if s > 0.023 { (-(s - 0.023) / 0.07).exp() * 0.6 } else { 0.0 })
        });
    }

    pub fn bass(&mut self, at: f32, note: f32, length: f32, volume: f32) {
        let f = midi(note);
        self.add(at, length, volume, 0.0, |s| {
            let wave: f32 = (1..=5).map(|k| (TAU * f * k as f32 * s).sin() / k as f32 * (-s * k as f32 * 2.2).exp()).sum();
            wave * 0.7 * (s / 0.004).min(1.0) * ((length - s) / 0.04).clamp(0.0, 1.0)
        });
    }

    /// A soft plucked key, for chords and melodies.
    pub fn pluck(&mut self, at: f32, note: f32, volume: f32, pan: f32) {
        let f = midi(note);
        self.add(at, 0.9, volume, pan, |s| {
            let tone = (TAU * f * s + 1.6 * (-s / 0.09).exp() * (TAU * f * 2.0 * s).sin()).sin();
            tone * (-s / 0.24).exp() * (s / 0.003).min(1.0)
        });
    }

    /// A held chord note that swells in and out over `length`.
    pub fn pad(&mut self, at: f32, note: f32, length: f32, volume: f32, pan: f32) {
        let f = midi(note);
        self.add(at, length, volume, pan, |s| {
            let wave = (TAU * f * 0.998 * s).sin() + (TAU * f * 1.002 * s).sin() + 0.3 * (TAU * f * 2.0 * s).sin();
            wave * 0.4 * (std::f32::consts::PI * s / length).sin().max(0.0).sqrt()
        });
    }

    /// A finger on glass.
    pub fn tap(&mut self, at: f32, volume: f32) {
        self.add(at, 0.12, volume, 0.0, |s| {
            ((TAU * 1150.0 * s).sin() * (-s / 0.006).exp() * 0.6 + (TAU * 210.0 * s).sin() * (-s / 0.022).exp()) * (s / 0.0008).min(1.0)
        });
    }

    /// The finished track, for `media.with_audio(name, ..)`. It fades out over the last `fade`
    /// seconds; peaks are rounded off rather than clipped.
    pub fn finish(self, fade: f32) -> fframes::AudioData<'static> {
        let n = self.left.len();
        let tail = ((fade * RATE as f32) as usize).max(1);
        let master = |channel: Vec<f32>| -> Vec<f32> {
            channel.into_iter().enumerate()
                .map(|(i, x)| soft(x) * (((n - i) as f32) / tail as f32).min(1.0))
                .collect()
        };
        fframes::AudioData::Preloaded(fframes::media::PreloadedAudioData {
            samples: Cow::Owned(master(self.left)),
            sample_rate: RATE,
            right: Some(Cow::Owned(master(self.right))),
        })
    }
}

/// Linear up to 0.6, then bends towards 0.9.
fn soft(x: f32) -> f32 {
    let a = x.abs();
    if a <= 0.6 { x } else { x.signum() * (0.6 + 0.3 * ((a - 0.6) / 0.3).tanh()) }
}

struct Noise(u32);

impl Noise {
    /// Different for each start time, equal on every run.
    fn new(at: f32) -> Self {
        Self((at * 1000.0) as u32 ^ 0x9e37_79b9 | 1)
    }

    fn next(&mut self) -> f32 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 17;
        self.0 ^= self.0 << 5;
        self.0 as f32 / u32::MAX as f32 * 2.0 - 1.0
    }
}
