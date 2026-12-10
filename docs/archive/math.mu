import engine.core.{panic}

let EPSILON: f32 = 0.0001;

struct Vec2 {
    x: f32,
    y: f32,

    fn length(self) f32 {
        return sqrt(self.x * self.x + self.y * self.y);
    }

    fn normalized(self) Vec2 {
        let len = self.length();
        if (len < EPSILON) { return Vec2 { x: 0.0, y: 0.0 } }
        return Vec2 { x: self.x / len, y: self.y / len };
    }

    fn dot(self, other: Vec2) f32 {
        return self.x * other.x + self.y * other.y;
    }@component
    struct Health {
        current: f32 = 100.0,
        max:     f32 = 100.0,
        armor:   f32 = 0.0,

}

struct Vec3 {
    x: f32,
    y: f32,
    z: f32,

    fn length(self) f32 {
        return sqrt(self.x * self.x + self.y * self.y + self.z * self.z);
    }

    fn normalized(self) Vec3 {
        let len = self.length();
        if (len < EPSILON) { return Vec3 { x: 0.0, y: 0.0, z: 0.0 } }
        return Vec3 { x: self.x / len, y: self.y / len, z: self.z / len };
    }

    fn cross(self, other: Vec3) Vec3 {
        return Vec3 {
            x: self.y * other.z - self.z * other.y,
            y: self.z * other.x - self.x * other.z,
            z: self.x * other.y - self.y * other.x,
        };
    }
}

fn vec2(x: f32, y: f32) Vec2 { return Vec2 { x: x, y: y } }
fn vec3(x: f32, y: f32, z: f32) Vec3 { return Vec3 { x: x, y: y, z: z } }

fn clamp(v: f32, lo: f32, hi: f32) f32 {
    if (v < lo) { return lo }
    if (v > hi) { return hi }
    return v;
}

fn lerp(a: f32, b: f32, t: f32) f32 {
    return a + (b - a) * clamp(t, 0.0, 1.0);
}