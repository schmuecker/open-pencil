//! Affine transforms in the layout `packages/scene-graph/src/matrix.ts` gives them: rows
//! `[a b c; d e f]`, so a point maps to `(a x + b y + c, d x + e y + f)`.

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Affine {
    pub a: f64,
    pub b: f64,
    pub c: f64,
    pub d: f64,
    pub e: f64,
    pub f: f64,
}

impl Affine {
    pub const IDENTITY: Self = Self {
        a: 1.0,
        b: 0.0,
        c: 0.0,
        d: 0.0,
        e: 1.0,
        f: 0.0,
    };

    pub fn translated(dx: f64, dy: f64) -> Self {
        Self {
            c: dx,
            f: dy,
            ..Self::IDENTITY
        }
    }

    pub fn scaled(sx: f64, sy: f64, px: f64, py: f64) -> Self {
        Self {
            a: sx,
            b: 0.0,
            c: px - sx * px,
            d: 0.0,
            e: sy,
            f: py - sy * py,
        }
    }

    /// As `ck.Matrix.rotated`, about `(px, py)`.
    pub fn rotated(radians: f64, px: f64, py: f64) -> Self {
        let (s, c) = radians.sin_cos();
        Self {
            a: c,
            b: -s,
            c: s * py + (1.0 - c) * px,
            d: s,
            e: c,
            f: -s * px + (1.0 - c) * py,
        }
    }

    /// `self` applied after `then`: points go through `then` first, as `Matrix.multiply(self, then)`.
    pub fn then(&self, then: &Self) -> Self {
        Self {
            a: self.a * then.a + self.b * then.d,
            b: self.a * then.b + self.b * then.e,
            c: self.a * then.c + self.b * then.f + self.c,
            d: self.d * then.a + self.e * then.d,
            e: self.d * then.b + self.e * then.e,
            f: self.d * then.c + self.e * then.f + self.f,
        }
    }

    pub fn map(&self, x: f64, y: f64) -> (f64, f64) {
        (
            self.a * x + self.b * y + self.c,
            self.d * x + self.e * y + self.f,
        )
    }

    /// The axis-aligned bounds of the box `(-o, -o, w + o, h + o)` once mapped.
    pub fn box_bounds(&self, w: f64, h: f64, o: f64) -> [f64; 4] {
        let (x0, y0, x1, y1) = (-o, -o, w + o, h + o);
        let corners = [
            self.map(x0, y0),
            self.map(x1, y0),
            self.map(x1, y1),
            self.map(x0, y1),
        ];
        let mut bounds = [
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ];
        for (x, y) in corners {
            bounds[0] = bounds[0].min(x);
            bounds[1] = bounds[1].min(y);
            bounds[2] = bounds[2].max(x);
            bounds[3] = bounds[3].max(y);
        }
        bounds
    }
}

/// What places a layer in its parent, as `getNodeLocalMatrix` reads it.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Placement {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    /// Degrees.
    pub rotation: f64,
    pub flip_x: bool,
    pub flip_y: bool,
    /// A line turns about its start; every other layer about its middle.
    pub line: bool,
    /// How far past its box the layer takes a click, as its stroke reaches.
    pub outset: f64,
}

impl Placement {
    /// As `getNodeLocalMatrix` in `packages/scene-graph/src/coordinate.ts`.
    pub fn local(&self) -> Affine {
        let mut matrix = Affine::translated(self.x, self.y);
        if self.flip_x || self.flip_y {
            let sx = if self.flip_x { -1.0 } else { 1.0 };
            let sy = if self.flip_y { -1.0 } else { 1.0 };
            matrix = matrix.then(&Affine::scaled(sx, sy, self.width / 2.0, self.height / 2.0));
        }
        if self.rotation != 0.0 {
            let (px, py) = if self.line {
                (0.0, 0.0)
            } else {
                (self.width / 2.0, self.height / 2.0)
            };
            matrix = matrix.then(&Affine::rotated(self.rotation.to_radians(), px, py));
        }
        matrix
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_turned_square_bounds_its_corners() {
        let placement = Placement {
            width: 10.0,
            height: 10.0,
            rotation: 90.0,
            ..Default::default()
        };
        let [x0, y0, x1, y1] = placement.local().box_bounds(10.0, 10.0, 0.0);
        for (got, want) in [(x0, 0.0), (y0, 0.0), (x1, 10.0), (y1, 10.0)] {
            assert!((got - want).abs() < 1e-9, "{got} != {want}");
        }
    }

    #[test]
    fn a_child_moves_with_its_parent() {
        let parent = Placement {
            x: 100.0,
            y: 50.0,
            ..Default::default()
        }
        .local();
        let child = Placement {
            x: 5.0,
            y: 6.0,
            ..Default::default()
        }
        .local();
        assert_eq!(parent.then(&child).map(0.0, 0.0), (105.0, 56.0));
    }
}
