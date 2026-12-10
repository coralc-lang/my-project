import engine.math.{Vec3, vec3}
import engine.gfx.Texture
import engine.ecs.Entity

enum EnemyKind { Slime, Bat, Brute }
enum DamageType { Physical, Fire, Ice }

@component
struct Transform {
    position: Vec3 = vec3(0.0, 0.0, 0.0),
    rotation: Vec3 = vec3(0.0, 0.0, 0.0),
    scale:    Vec3 = vec3(1.0, 1.0, 1.0),
}

@component
struct Health {
    current: f32 = 100.0,
    max:     f32 = 100.0,
    armor:   f32 = 0.0,

    fn fraction(self) f32 {
        if (self.max <= 0.0) { return 0.0 }
        return clamp(self.current / self.max, 0.0, 1.0);
    }

    fn is_dead(self) bool {
        return self.current <= 0.0;
    }

    fn damage(self, amount: f32, kind: DamageType) {
        var real = amount;
        if (kind == DamageType.Physical) {
            real = amount * (1.0 - self.armor);
        }
        self.current = max(0.0, self.current - real);
    }

    fn heal(self, amount: f32) {
        self.current = min(self.max, self.current + amount);
    }
}

@component
struct Player {
    speed:      f32 = 6.0,
    jump_force: f32 = 8.0,
    coins:      u32 = 0,
}

@component
struct Enemy {
    kind:        EnemyKind = EnemyKind.Slime,
    speed:       f32 = 2.0,
    aggro_range: f32 = 8.0,
    target:      Entity? = null,

    fn describe(self) str {
        match self.kind {
            EnemyKind.Slime => { return "slime" }
            EnemyKind.Bat   => { return "bat" }
            EnemyKind.Brute => { return "brute" }
        }
    }
}

@component
struct Sprite {
    texture: Texture? = null,
    tint:    Vec3 = vec3(1.0, 1.0, 1.0),
    layer:   i8 = 0,
}

@component
struct Bullet {
    damage:   f32 = 10.0,
    owner:    Entity? = null,
    lifetime: f32 = 2.0,
}

@component
struct Pickup {
    value:     u32 = 1,
    bob_phase: f32 = 0.0,
}

@component
struct Dead { }