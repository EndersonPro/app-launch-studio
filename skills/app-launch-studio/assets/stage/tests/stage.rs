use fframes::three_d::{Vec3, vec3};
use stage::{Area, Mix, Path, Shot, Take, rounded};

// Real frame times around two taps of a take: the recorder writes nothing while nothing moves.
const TAKE: &str = r#"{"file":"a.mp4","width":1206,"height":2622,
  "frames":[0,17.62,17.648333,17.885,17.9,18.098333,19.758333,19.765,20.648333,21.083],
  "marks":{"send":17.885,"draft-ready":18.1},
  "taps":[{"t":17.885,"x":0.878,"y":0.564},{"t":19.758}],"areas":{"row":{"x0":0.1,"y0":0.2,"x1":0.9,"y1":0.4}}}"#;

fn take() -> Take {
    Take::parse(TAKE).unwrap()
}

#[test]
fn moments_are_marks_taps_offsets_or_seconds() {
    let t = take();
    assert_eq!(t.at("send").unwrap(), 17.885);
    assert_eq!(t.at("tap2").unwrap(), 19.758);
    assert!((t.at("send-0.3").unwrap() - 17.585).abs() < 1e-9);
    assert_eq!(t.at("draft-ready").unwrap(), 18.1);
    assert!((t.at("draft-ready+0.2").unwrap() - 18.3).abs() < 1e-9);
    assert_eq!(t.at("12.5").unwrap(), 12.5);
    assert!(t.at("nope").unwrap_err().contains("draft-ready, send"));
    assert!(t.at("tap0").is_err() && t.at("tap3").is_err());
    assert_eq!(t.touched(1), Some((0.878, 0.564)));
    assert_eq!(t.touched(2), None);
}

/// What FFrames draws for a second: the first frame at or after it.
fn drawn(t: f64) -> f64 {
    [0., 17.62, 17.648333, 17.885, 17.9, 18.098333, 19.758333, 19.765, 20.648333, 21.083].into_iter().find(|&f| f >= t).unwrap()
}

#[test]
fn a_still_screen_shows_its_own_frame_not_the_next_one() {
    let t = take();
    assert_eq!(drawn(t.shown(17.7)), 17.648333);
    assert_eq!(drawn(t.shown(19.0)), 18.098333);
    assert_eq!(drawn(t.shown(19.758)), 19.758333); // a mark rounded to the millisecond
    assert_eq!(drawn(t.shown(0.0)), 0.0);
    assert_eq!(drawn(t.shown(99.0)), 21.083);
}

#[test]
fn playback_waits_for_the_next_cue() {
    let p = take().play(&[(0.0, "send-0.3"), (2.0, "send"), (5.0, "tap2")]).unwrap();
    let at = |t: f32| drawn(p.take.shown(p.raw(t)));
    assert_eq!(at(1.9), 17.648333); // long past the tap's time, still before it on screen
    assert_eq!(at(2.0), 17.885);
    assert_eq!(at(4.99), 18.098333);
    assert_eq!(at(5.0), 19.758333);
    assert!(take().play(&[(1.0, "send"), (0.5, "tap2")]).is_err());
}

#[test]
fn playback_may_go_back_to_an_earlier_moment() {
    let p = take().play(&[(0.0, "tap2"), (1.0, "send")]).unwrap();
    assert!((p.raw(0.5) - 20.258).abs() < 1e-3);
    assert!((p.raw(1.0) - 17.885).abs() < 1e-6);
}

fn shot(at: f32, azimuth: f32) -> Shot {
    Shot { at, target: Vec3::ZERO, distance: 3.0, azimuth, elevation: 0.0, roll: 0.0, blur: 0.0 }
}

#[test]
fn the_camera_hits_its_shots_without_overshoot_or_jumps() {
    let path = Path::new(30.0, vec![shot(0., 0.), shot(1., 10.), shot(1.5, 40.), shot(3., 41.), shot(4., -20.)]);
    for (t, a) in [(0., 0.), (1., 10.), (1.5, 40.), (3., 41.), (4., -20.), (9., -20.), (-1., 0.)] {
        assert!((path.shot(t).azimuth - a).abs() < 1e-3, "at {t}");
    }
    let (mut last, mut speed) = (0.0f32, 0.0f32);
    for i in 1..=400 {
        let t = i as f32 / 100.0;
        let a = path.shot(t).azimuth;
        assert!((-20.01..=41.01).contains(&a));
        if t <= 3.0 {
            assert!(a >= last - 1e-3, "swings back at {t}");
        }
        let now = (a - last) * 100.0;
        assert!((now - speed).abs() < 15.0, "speed jumps at {t}: {speed} -> {now}");
        (last, speed) = (a, now);
    }
}

#[test]
fn areas_and_corners() {
    let a = Area::px(603., 1311., 1206., 2622., 1206., 2622.);
    assert_eq!(a, Area::new(0.5, 0.5, 1.0, 1.0));
    assert_eq!(a.center(), (0.75, 0.75));
    assert_eq!(a.part(0.0, 0.0, 0.5, 1.0), Area::new(0.5, 0.5, 0.75, 1.0));
    assert_eq!(take().area("row").unwrap(), Area::new(0.1, 0.2, 0.9, 0.4));
    assert!(take().area("nope").unwrap_err().contains("row"));
    assert!(Take::parse(&TAKE.replace("areas", "other")).is_ok());
    assert_eq!(rounded(2., 1., 0.).len(), 4);
    assert!(rounded(2., 1., 5.).iter().all(|p| p.x.abs() <= 1.0001 && p.y.abs() <= 0.5001));
    let mut scene = fframes::three_d::Scene::new();
    let phone = stage::Phone::new(&mut scene, 2.0, Default::default());
    assert_eq!(phone.point(0.5, 0.5, 0.0).truncate(), vec3(0., 0., 0.).truncate());
    assert!(phone.point(0.0, 0.0, 0.0).y > 0.0 && phone.point(0.0, 0.0, 0.0).x < 0.0);
}

#[test]
fn a_lift_is_hidden_until_it_is_raised() {
    let mut scene = fframes::three_d::Scene::new();
    let phone = stage::Phone::new(&mut scene, 2.0, Default::default());
    let shown = |scene: &fframes::three_d::Scene| scene.nodes().filter(|(_, node)| node.visible).count();
    let before = shown(&scene);
    phone.card(&mut scene, Area::new(0.1, 0.1, 0.9, 0.2), 0.01, 0xffffff);
    phone.block(&mut scene, Area::new(0.1, 0.3, 0.2, 0.4), 0xff0000);
    assert_eq!(shown(&scene), before);
}

#[test]
fn a_mix_is_repeatable_and_never_clips() {
    let render = || {
        let mut m = Mix::new(1.0);
        for i in 0..4 {
            let at = i as f32 * 0.25;
            m.kick(at, 1.0);
            m.clap(at, 1.0);
            m.hat(at, 1.0, 0.3);
            m.bass(at, 33., 0.2, 1.0);
            m.pluck(at, 69., 1.0, -0.5);
            m.pad(at, 57., 0.5, 0.5, 0.0);
            m.tap(at, 1.0);
        }
        m.tap(0.999, 1.0); // runs past the end
        match m.finish(0.1) {
            fframes::AudioData::Preloaded(a) => a.samples.into_owned(),
            _ => unreachable!(),
        }
    };
    let a = render();
    assert_eq!(a, render());
    assert!(a.iter().all(|x| x.is_finite() && x.abs() <= 0.9));
    assert!(a.iter().any(|x| x.abs() > 0.2));
    assert!(a.last().unwrap().abs() < 0.01);
}
