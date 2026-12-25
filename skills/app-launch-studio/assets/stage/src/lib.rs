//! What every App Launch Studio 3D film shares. A film is its own crate: it owns the story,
//! the colours, the type, the light, the camera path and the music. This crate only holds the
//! parts that are the same for any app and easy to get wrong:
//!
//! - [`Take`] and [`Playback`]: a recording and its moments (marks and taps found by
//!   App Launch Studio), played frame-exact, so a screen never shows before its tap.
//! - [`Phone`] and [`Lift`]: the device with the recording on its glass, and pieces of that
//!   same picture that rise off it. Nothing of the app is ever redrawn.
//! - [`Path`]: a camera that passes through shots without stopping dead, whipping or overshooting.
//! - [`run`]: the command line, the encoder and its colours, the same for every film.
//! - [`Mix`]: taps, keys and simple instruments synthesised here, so a film needs no licensed audio.
mod camera;
mod phone;
mod run;
mod sound;
mod take;

pub use camera::{Path, Shot};
pub use phone::{Area, Lift, Phone, PhoneLook, rounded};
pub use run::run;
pub use sound::{Mix, RATE, midi};
pub use take::{Playback, Take};

/// 0 before `from`, 1 after `to`, smooth in between.
pub fn ramp(t: f32, from: f32, to: f32) -> f32 {
    let u = ((t - from) / (to - from).max(1e-6)).clamp(0.0, 1.0);
    u * u * (3.0 - 2.0 * u)
}

/// 0 before `from`, 1 after `to`: leaves fast and settles. For things that enter.
pub fn arrive(t: f32, from: f32, to: f32) -> f32 {
    1.0 - (1.0 - ((t - from) / (to - from).max(1e-6)).clamp(0.0, 1.0)).powi(4)
}
