use fframes::three_d::{Camera, Vec3, deg, vec3};

/// Where the camera is at film second `at`: `distance` from `target`, turned `azimuth` degrees
/// to the right and `elevation` up, tilted by `roll`, with `blur` of what is out of focus.
#[derive(Debug, Clone, Copy)]
pub struct Shot {
    pub at: f32,
    pub target: Vec3,
    pub distance: f32,
    pub azimuth: f32,
    pub elevation: f32,
    pub roll: f32,
    pub blur: f32,
}

/// A camera move through shots. Speed is continuous, so it glides through a shot instead of
/// stopping dead, and no value goes past the shots around it, so it never swings back.
/// It rests where two shots in a row are the same.
#[derive(Debug, Clone)]
pub struct Path {
    shots: Vec<Shot>,
    fov: f32,
}

impl Path {
    pub fn new(fov: f32, shots: Vec<Shot>) -> Self {
        assert!(!shots.is_empty(), "a camera path needs a shot");
        assert!(shots.windows(2).all(|w| w[1].at > w[0].at), "shots must be in film order");
        Self { shots, fov }
    }

    pub fn shot(&self, t: f32) -> Shot {
        let v = |f: fn(&Shot) -> f32| self.value(t, f);
        Shot {
            at: t,
            target: vec3(v(|s| s.target.x), v(|s| s.target.y), v(|s| s.target.z)),
            distance: v(|s| s.distance),
            azimuth: v(|s| s.azimuth),
            elevation: v(|s| s.elevation),
            roll: v(|s| s.roll),
            blur: v(|s| s.blur),
        }
    }

    pub fn camera(&self, t: f32) -> Camera {
        let s = self.shot(t);
        Camera::perspective(self.fov)
            .orbit(s.target, s.distance, s.azimuth, s.elevation)
            .roll(deg(s.roll))
            .focus_on(s.target, s.blur)
    }

    /// Cubic Hermite with harmonic-mean slopes (Fritsch and Butland): monotone between shots.
    fn value(&self, t: f32, f: fn(&Shot) -> f32) -> f32 {
        let k = &self.shots;
        if k.len() == 1 || t <= k[0].at {
            return f(&k[0]);
        }
        let i = k.iter().rposition(|s| s.at <= t).unwrap_or(0).min(k.len() - 2);
        let secant = |j: usize| (f(&k[j + 1]) - f(&k[j])) / (k[j + 1].at - k[j].at);
        let slope = |j: usize| {
            if j == 0 || j == k.len() - 1 {
                return 0.0;
            }
            let (a, b) = (secant(j - 1), secant(j));
            if a * b <= 0.0 { 0.0 } else { 2.0 * a * b / (a + b) }
        };
        let d = k[i + 1].at - k[i].at;
        let u = ((t - k[i].at) / d).clamp(0.0, 1.0);
        let (u2, u3) = (u * u, u * u * u);
        (2.0 * u3 - 3.0 * u2 + 1.0) * f(&k[i])
            + (u3 - 2.0 * u2 + u) * d * slope(i)
            + (3.0 * u2 - 2.0 * u3) * f(&k[i + 1])
            + (u3 - u2) * d * slope(i + 1)
    }
}
