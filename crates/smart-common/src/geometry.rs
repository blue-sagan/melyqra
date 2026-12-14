use crate::Point;

const EPSILON: f64 = 1e-9;

/// Point-in-polygon test for normalized or pixel coordinates. Points on an
/// edge are considered inside so boundary movement is not silently ignored.
pub fn point_in_polygon(point: Point, polygon: &[Point]) -> bool {
    if polygon.len() < 3 || !point.x.is_finite() || !point.y.is_finite() {
        return false;
    }

    let mut inside = false;
    let mut j = polygon.len() - 1;
    for i in 0..polygon.len() {
        let a = polygon[i];
        let b = polygon[j];

        if point_on_segment(point, a, b) {
            return true;
        }

        let intersects = (a.y > point.y) != (b.y > point.y)
            && point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x;
        if intersects {
            inside = !inside;
        }
        j = i;
    }
    inside
}

pub fn segments_intersect(a1: Point, a2: Point, b1: Point, b2: Point) -> bool {
    let d1 = cross(a1, a2, b1);
    let d2 = cross(a1, a2, b2);
    let d3 = cross(b1, b2, a1);
    let d4 = cross(b1, b2, a2);

    if ((d1 > EPSILON && d2 < -EPSILON) || (d1 < -EPSILON && d2 > EPSILON))
        && ((d3 > EPSILON && d4 < -EPSILON) || (d3 < -EPSILON && d4 > EPSILON))
    {
        return true;
    }

    (d1.abs() <= EPSILON && point_on_segment(b1, a1, a2))
        || (d2.abs() <= EPSILON && point_on_segment(b2, a1, a2))
        || (d3.abs() <= EPSILON && point_on_segment(a1, b1, b2))
        || (d4.abs() <= EPSILON && point_on_segment(a2, b1, b2))
}

pub fn crossed_tripwire(previous: Point, current: Point, tripwire: [Point; 2]) -> bool {
    segments_intersect(previous, current, tripwire[0], tripwire[1])
}

fn cross(a: Point, b: Point, c: Point) -> f64 {
    (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
}

fn point_on_segment(p: Point, a: Point, b: Point) -> bool {
    cross(a, b, p).abs() <= EPSILON
        && p.x >= a.x.min(b.x) - EPSILON
        && p.x <= a.x.max(b.x) + EPSILON
        && p.y >= a.y.min(b.y) - EPSILON
        && p.y <= a.y.max(b.y) + EPSILON
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(x: f64, y: f64) -> Point {
        Point { x, y }
    }

    #[test]
    fn polygon_contains_inside_and_boundary_points() {
        let polygon = [p(0.1, 0.1), p(0.9, 0.1), p(0.9, 0.9), p(0.1, 0.9)];
        assert!(point_in_polygon(p(0.5, 0.5), &polygon));
        assert!(point_in_polygon(p(0.1, 0.4), &polygon));
        assert!(!point_in_polygon(p(0.95, 0.5), &polygon));
    }

    #[test]
    fn rejects_degenerate_polygons_and_non_finite_points() {
        assert!(!point_in_polygon(p(0.0, 0.0), &[p(0.0, 0.0), p(1.0, 1.0)]));
        assert!(!point_in_polygon(
            p(f64::NAN, 0.0),
            &[p(0.0, 0.0), p(1.0, 0.0), p(0.0, 1.0)]
        ));
    }

    #[test]
    fn tripwire_detects_crossing_and_ignores_parallel_motion() {
        let line = [p(0.5, 0.1), p(0.5, 0.9)];
        assert!(crossed_tripwire(p(0.2, 0.5), p(0.8, 0.5), line));
        assert!(!crossed_tripwire(p(0.1, 0.2), p(0.4, 0.2), line));
    }
}
