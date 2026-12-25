use fframes::three_d::{Geometry, Material, Node, NodeId, Rgb, Scene, Texture, Vec2, Vec3, deg, vec3};
use std::sync::Arc;

/// The screen is this wide in scene units; its height follows the recording.
const SCREEN: f32 = 0.70;
const DEPTH: f32 = 0.076;
const GLASS: f32 = DEPTH / 2.0 + 0.0006;
/// Corner radius of the screen over its width (iPhone 17 Pro).
const CORNER: f32 = 0.152;

/// The material of the device. Colours are the film's choice.
#[derive(Debug, Clone, Copy)]
pub struct PhoneLook {
    pub frame: u32,
    pub roughness: f32,
}

impl Default for PhoneLook {
    fn default() -> Self {
        Self { frame: 0x6b6460, roughness: 0.28 }
    }
}

/// Part of the screen, as fractions of the recording from its top left.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Area {
    pub x0: f32,
    pub y0: f32,
    pub x1: f32,
    pub y1: f32,
}

impl Area {
    pub const SCREEN: Self = Self { x0: 0.0, y0: 0.0, x1: 1.0, y1: 1.0 };

    pub const fn new(x0: f32, y0: f32, x1: f32, y1: f32) -> Self {
        Self { x0, y0, x1, y1 }
    }

    /// From pixels of a `width` x `height` recording.
    pub fn px(x0: f32, y0: f32, x1: f32, y1: f32, width: f32, height: f32) -> Self {
        Self::new(x0 / width, y0 / height, x1 / width, y1 / height)
    }

    /// The part of this area between these fractions of it: `(0.1, 0.0, 0.9, 0.5)` is its top
    /// half without the sides. For the piece of an element worth lifting.
    pub fn part(&self, x0: f32, y0: f32, x1: f32, y1: f32) -> Self {
        let (w, h) = (self.x1 - self.x0, self.y1 - self.y0);
        Self::new(self.x0 + w * x0, self.y0 + h * y0, self.x0 + w * x1, self.y0 + h * y1)
    }

    pub fn center(&self) -> (f32, f32) {
        ((self.x0 + self.x1) / 2.0, (self.y0 + self.y1) / 2.0)
    }
}

/// Points of a rounded rectangle around the origin, counter-clockwise.
pub fn rounded(w: f32, h: f32, r: f32) -> Vec<Vec2> {
    let r = r.min(w / 2.0).min(h / 2.0);
    if r <= 0.0 {
        return vec![Vec2::new(w / 2., h / 2.), Vec2::new(-w / 2., h / 2.), Vec2::new(-w / 2., -h / 2.), Vec2::new(w / 2., -h / 2.)];
    }
    let corners = [(w / 2. - r, h / 2. - r, 0.0f32), (r - w / 2., h / 2. - r, 90.), (r - w / 2., r - h / 2., 180.), (w / 2. - r, r - h / 2., 270.)];
    corners
        .iter()
        .flat_map(|&(cx, cy, from)| (0..=16).map(move |i| {
            let a = deg(from + 90.0 * i as f32 / 16.0);
            Vec2::new(cx + r * a.cos(), cy + r * a.sin())
        }))
        .collect()
}

/// The device, facing +Z around the origin, with a recording on its glass.
#[derive(Debug, Clone)]
pub struct Phone {
    pub node: NodeId,
    screen: NodeId,
    /// Screen size in scene units.
    pub width: f32,
    pub height: f32,
}

impl Phone {
    /// `aspect` is the recording's height over its width: the device takes its shape from it.
    pub fn new(scene: &mut Scene, aspect: f32, look: PhoneLook) -> Self {
        let (w, h) = (SCREEN, SCREEN * aspect);
        let corner = CORNER * w;
        let metal = || Material::metal(look.frame, look.roughness);
        let node = scene.add(Node::group());
        scene.add_to(node, Node::mesh(Geometry::extrude_segments(&rounded(w + 0.046, h + 0.046, corner + 0.023), DEPTH, 0.014, 6), metal()));
        scene.add_to(node, Node::mesh(
            Geometry::extrude(&rounded(w + 0.026, h + 0.026, corner + 0.013), 0.004, 0.001),
            Material::standard(0x050505).roughness(0.2),
        ).at(0., 0., DEPTH / 2.0 - 0.0018));
        // Side button; action button and volume keys. Heights as fractions of the screen.
        for (side, y, length) in [(1.0, 0.158, 0.112), (-1.0, 0.296, 0.033), (-1.0, 0.217, 0.066), (-1.0, 0.118, 0.066)] {
            scene.add_to(node, Node::mesh(Geometry::rounded_box(0.014, length * h, 0.022, 0.006, 3), metal())
                .at(side * (w + 0.050) / 2.0, y * h, 0.0));
        }
        let mut phone = Self { node, screen: node, width: w, height: h };
        let glass = phone.piece(Area::SCREEN, corner);
        phone.screen = scene.add_to(node, Node::mesh(glass, Material::unlit(Rgb::WHITE)).at(0., 0., GLASS));
        phone
    }

    /// A point of the screen (fractions from its top left), `z` above the glass.
    pub fn point(&self, x: f32, y: f32, z: f32) -> Vec3 {
        vec3((x - 0.5) * self.width, (0.5 - y) * self.height, GLASS + z)
    }

    /// Puts the recording's picture on the glass.
    pub fn show(&self, scene: &mut Scene, picture: &Arc<Texture>) {
        paint(scene, self.screen, picture);
    }

    /// A flat piece of the screen that keeps the picture of where it was cut.
    fn piece(&self, area: Area, radius: f32) -> Geometry {
        let (w, h) = ((area.x1 - area.x0) * self.width, (area.y1 - area.y0) * self.height);
        let mut positions = vec![Vec3::ZERO];
        positions.extend(rounded(w, h, radius).iter().map(|p| p.extend(0.0)));
        let n = positions.len() as u32 - 1;
        let uvs = positions.iter()
            .map(|p| Vec2::new(area.x0 + (p.x / w + 0.5) * (area.x1 - area.x0), area.y0 + (0.5 - p.y / h) * (area.y1 - area.y0)))
            .collect();
        let indices = (1..=n).flat_map(|i| [0, i, i % n + 1]).collect();
        Geometry::new(positions.clone(), vec![Vec3::Z; positions.len()], uvs, indices)
    }

    /// A card that comes off the glass and floats. `paper` is the app's own colour behind it,
    /// shown where the card was.
    pub fn card(&self, scene: &mut Scene, area: Area, radius: f32, paper: u32) -> Lift {
        let (x, y) = area.center();
        // A hair larger than the card, or the picture's own edge shows as a line around the gap.
        let hair = 0.0015;
        let hole = Area::new(area.x0 - hair, area.y0 - hair, area.x1 + hair, area.y1 + hair);
        let gap = scene.add_to(self.node, Node::mesh(self.piece(hole, radius), Material::unlit(paper)).with_position(self.point(x, y, 0.0005)));
        self.lift(scene, area, radius, Some(gap), None)
    }

    /// A solid block that grows out of the glass, with the picture on top and sides of the
    /// film's colour (set it per frame with [`Lift::paint_side`] when the app changes colour).
    pub fn block(&self, scene: &mut Scene, area: Area, side: u32) -> Lift {
        let (w, h) = ((area.x1 - area.x0) * self.width, (area.y1 - area.y0) * self.height);
        let body = scene.add_to(self.node, Node::mesh(Geometry::cuboid(w, h, 1.0), Material::standard(side).roughness(0.55)));
        self.lift(scene, area, 0.0, None, Some(body))
    }

    fn lift(&self, scene: &mut Scene, area: Area, radius: f32, gap: Option<NodeId>, body: Option<NodeId>) -> Lift {
        let top = scene.add_to(self.node, Node::mesh(self.piece(area, radius), Material::unlit(Rgb::WHITE)));
        let (x, y) = area.center();
        // On the glass until the film raises it.
        for node in [Some(top), gap, body].into_iter().flatten() {
            scene[node].visible = false;
        }
        Lift { top, gap, body, base: self.point(x, y, 0.0) }
    }
}

/// A piece of the app that rises off the glass.
#[derive(Debug, Clone)]
pub struct Lift {
    top: NodeId,
    gap: Option<NodeId>,
    body: Option<NodeId>,
    base: Vec3,
}

impl Lift {
    /// `height` above the glass, in scene units (the screen is 0.70 wide). At 0 it is gone and
    /// the glass shows its own picture.
    pub fn raise(&self, scene: &mut Scene, picture: &Arc<Texture>, height: f32, scale: f32) {
        let up = height > 0.0008;
        for node in [Some(self.top), self.gap, self.body].into_iter().flatten() {
            scene[node].visible = up;
        }
        if !up {
            return;
        }
        paint(scene, self.top, picture);
        scene[self.top].position = self.base + Vec3::Z * height;
        scene[self.top].scale = vec3(scale, scale, 1.0);
        if let Some(body) = self.body {
            // Just under the top, so the two never fight for the same depth.
            let tall = height - 0.0004;
            scene[body].position = self.base + Vec3::Z * (tall / 2.0);
            scene[body].scale = vec3(scale, scale, tall);
        }
    }

    pub fn paint_side(&self, scene: &mut Scene, color: Rgb) {
        if let Some(material) = self.body.and_then(|body| scene[body].material_mut()) {
            material.color = color;
        }
    }
}

fn paint(scene: &mut Scene, node: NodeId, picture: &Arc<Texture>) {
    if let Some(material) = scene[node].material_mut() {
        material.map = Some(picture.clone());
    }
}
