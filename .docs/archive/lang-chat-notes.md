Killed. `self` is a normal first parameter, and methods live inside the struct body — no receiver parens, no `inout` anywhere.

Semantics that fall out for free:
- `self` is by-reference; mutation propagates iff the caller's binding is `var` (`let hp = ...; hp.heal(5)` is a compile error at the call site).
- Every other parameter is by-value.
- Query bindings are by-reference into the ECS — mutation sticks, no `set` needed.
- `e.get(T)` is still a copy — mutate it, then `e.set(t)`.

---

## `math.gs`

```rust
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
    }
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
```

`Vec3` operators (`+`, `-`, `*`, unary `-`) are compiler-provided; user structs don't get them.

---

## `components.gs`

```rust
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
```

---

## `combat.gs`

```rust
import engine.time.{dt}
import engine.ecs.{query, Entity}
import engine.math.{vec3}
import engine.log.{info}
import engine.input
import "components".{
    Transform, Health, Player, Enemy, Bullet, DamageType, Dead,
}

@system
fn player_move() {
    for (e, pos, player) in query(Transform, Player) {
        let axis = input.axis2("move");
        if (axis.length() < 0.01) { continue }
        let dir = axis.normalized();
        pos.position = pos.position + vec3(dir.x, 0.0, dir.y) * player.speed * dt();
    }
}

@system
fn enemies_chase() {
    for (e, pos, enemy) in query(Transform, Enemy).without(Dead) {
        let target = enemy.target;
        if (target == null || !target.is_alive()) { continue }

        let tpos = target.get(Transform);
        if (tpos == null) { continue }

        let delta = tpos.position - pos.position;
        let dist = delta.length();
        if (dist < 0.001 || dist > enemy.aggro_range) { continue }

        pos.position = pos.position + delta.normalized() * enemy.speed * dt();
    }
}

@system
fn bullets_fly() {
    for (e, pos, bullet) in query(Transform, Bullet) {
        bullet.lifetime = bullet.lifetime - dt();
        if (bullet.lifetime <= 0.0) {
            e.despawn();
            continue;
        }
        pos.position = pos.position + vec3(0.0, 0.0, -20.0) * dt();
    }
}

@system
fn bullets_hit() {
    for (b, bpos, bullet) in query(Transform, Bullet) {
        for (e, epos, hp) in query(Transform, Health).without(Bullet) {
            if (e == bullet.owner) { continue }
            let d = (epos.position - bpos.position).length();
            if (d > 0.6) { continue }

            hp.damage(bullet.damage, DamageType.Physical);
            info("hit {e} for {bullet.damage} (now {hp.current})");
            b.despawn();
            if (hp.is_dead()) {
                e.set(Dead { });
                info("{e} died");
            }
            break;
        }
    }
}
```

Bindings in a `for` over `query(...)` are by-reference — `hp.damage(...)` and `bullet.lifetime = ...` mutate the component in place. No `set` needed inside a system.

---

## `ai.gs`

```rust
import engine.time.{wait, seconds}
import engine.ecs.{query, Entity}
import engine.math.{vec3, lerp}
import engine.log.{info}
import "components".{Transform, Health, Enemy, EnemyKind, Dead}

@system
fn start_brains() {
    for (e, enemy) in query(Enemy).without(BrainStarted) {
        e.set(BrainStarted { });
        start enemy_loop(e);
    }
}

fn enemy_loop(e: Entity) {
    let enemy = e.get(Enemy) ?? return;
    info("brain started for {enemy.describe()} ({e})");

    loop {
        if (!e.is_alive()) { return }
        let hp = e.get(Health);
        if (hp == null || hp.is_dead()) { return }

        match enemy.kind {
            EnemyKind.Slime => {
                yield wait(1.2);
                yield patrol(e, 2.0);
            }
            EnemyKind.Bat => {
                yield wait(0.4);
                yield patrol(e, 5.0);
                yield wait(0.4);
            }
            EnemyKind.Brute => {
                yield wait(2.0);
                yield patrol(e, 0.8);
            }
        }
    }
}

fn patrol(e: Entity, radius: f32) {
    let start = e.get(Transform);
    if (start == null) { return }
    let base = start.position;

    var t: f32 = 0.0;
    while (t < 2.0) {
        t = t + 0.016;
        let angle = t * 2.0;
        let target = base + vec3(cos(angle) * radius, 0.0, sin(angle) * radius);

        var tf = e.get(Transform);
        if (tf != null) {
            let p = tf.position;
            tf.position = vec3(
                lerp(p.x, target.x, 0.1),
                p.y,
                lerp(p.z, target.z, 0.1),
            );
            e.set(tf);
        }
        yield;
    }
}
```

`patrol` isn't a system, so it lives outside the query loop — hence the copy-modify-set pattern. Systems and coroutine bodies that run *inside* a `for` mutate in place; everything else uses `get`/`set`.

---

## `ui.gs`, `save.gs`, `main.gs`

Unchanged from before, except any method declarations (`hp.fraction()`, `enemy.describe()`, `hp.heal(...)`) now match the in-struct form above. `save.gs` already used copy-modify-set, so it's correct as-is.

---

## What changed from the previous pass

| Was | Now |
|---|---|
| `fn (self: Health) fraction() f32 { ... }` | `fn fraction(self) f32 { ... }` **inside `struct Health { ... }`** |
| `fn (inout self: Health) damage(...)` | `fn damage(self, amount: f32, kind: DamageType)` — same place |
| `for (e, inout pos, player) in query(...)` | `for (e, pos, player) in query(...)` — mutability is by-reference, no sigil |
| `inout` anywhere | gone |

One thing this locks in: **methods can only be declared inside a struct's body** (builtins like `Vec3` included, if you let users declare them). If you later want extension methods on a struct defined elsewhere — say, a helper on `engine.gfx.Texture` — you'll need an `extend Texture { ... }` block. Decide when you hit that need, not now.

Correction accepted. Restating the model properly, then the deltas it forces on the samples.

## Memory model

- Compiled to machine code. No interpreter, no hot reload. Module `var`s are ordinary globals; they are **not** re-initialized at runtime.
- **Structs and enums are values.** Stack or inline, copied on assignment, copied when passed as parameters. `let` vs `var` decides whether you can reassign/mutate the binding.
- **`self` is by-reference into the caller's location.** The compiler infers whether a method mutates; no `mut`/`inout` keyword anywhere.
- **Reference types** (`str`, arrays, engine resources like `Texture`) are heap + automatic management. Handles are values.
- **`Entity` is a value handle** (index + generation). Cheap to copy.
- **Components live in ECS storage** (archetype arrays on the heap side). `e.get(T)` copies out; `e.set(t)` copies in; **query bindings are refs into storage** — mutations land in place, no `set` needed inside a `for`.

## Mutation inference for methods

A method is **mutating** iff its body (transitively) assigns to a field of `self`, or calls a mutating method on `self` or on a field of `self`. Mutating calls require a mutable location:

- `var` binding — ok
- query binding — ok (it's a ref)
- field of a mutating `self` — ok
- `let` binding — **compile error**
- rvalue (`e.get(T).heal(5)`) — **compile error**

```rust
var hp = Health { current: 100.0 };
hp.damage(10.0, DamageType.Fire);        // ok

let copy = hp;                            // value copy
copy.damage(10.0, DamageType.Fire);       // error: copy is let

e.get(Health).heal(5.0);                  // error: rvalue (get returns a value)
```

Non-mutating methods (`fraction`, `describe`, `length`) work on anything.

## What this changes in the samples

Practically nothing in `math.gs`, `components.gs`, `combat.gs`, `ai.gs`, `ui.gs`, `save.gs` — they were already written against value semantics (query bindings mutate in place; `get`/`set` used outside loops). The corrected pieces:

### `main.gs` — global state, not hot-reload-reinitialized

```rust
import engine.core.{world, camera, info, error}
import engine.gfx.assets
import engine.input
import engine.math.{vec3, Vec3}
import "components".{Transform, Health, Player, Enemy, Sprite, EnemyKind}
import "systems/combat".{player_move, enemies_chase, bullets_fly, bullets_hit}
import "systems/save".{load_game}

let START_POS: Vec3 = vec3(0.0, 0.0, 0.0);
let GRAVITY: f32 = -20.0;
let SPAWN_POINT: Vec3 = vec3(3.0, 0.0, -4.0);

var session_time: f32 = 0.0;      // ordinary global; persists for the process lifetime

@startup
fn boot() {
    info("booting");

    load_game("autosave") catch |err| {
        info("no autosave ({err}), starting fresh");
        spawn_player(START_POS);
        spawn_enemy(SPAWN_POINT, EnemyKind.Slime);
        spawn_enemy(vec3(8.0, 0.0, 2.0), EnemyKind.Bat);
    };

    start intro_cutscene();
}

fn spawn_player(pos: Vec3) Entity {
    let e = world.spawn();
    e.set(Transform { position: pos });
    e.set(Health { current: 100.0, max: 100.0 });
    e.set(Player { });
    e.set(Sprite {
        texture: assets.load("player.png") catch |err| {
            error("missing player sprite: {err}");
            null
        },
        layer: 2,
    });
    return e;
}

fn spawn_enemy(pos: Vec3, kind: EnemyKind) Entity {
    let e = world.spawn();
    e.set(Transform { position: pos });
    e.set(Health { current: 30.0, max: 30.0 });
    e.set(Enemy { kind: kind, speed: 2.5, aggro_range: 8.0 });
    e.set(Sprite { layer: 1 });
    start enemy_loop(e);
    return e;
}

fn intro_cutscene() {
    camera.fade_out(0.5);
    yield wait(0.5);
    camera.move_to(vec3(0.0, 5.0, 10.0), 2.0);
    yield wait(2.0);
    dialog.show("hero", "Where am I?");
    yield wait_until(input.pressed("interact"));
    dialog.hide();
    camera.fade_in(0.5);
    yield wait(0.5);
    game.set_state(GameState.Playing);
}
```

### Value semantics in action — a non-ECS struct

This is the pattern the model forces, and it's worth having an example that shows the pitfalls:

```rust
struct Inventory {
    items: [Item],
    gold:  u32,

    fn add(self, item: Item) {
        self.items.push(item);
    }

    fn spend(self, amount: u32) !void {
        if (self.gold < amount) { return error("not enough gold"); }
        self.gold = self.gold - amount;
    }

    fn snapshot(self) Inventory {
        return self;      // explicit value copy
    }
}

fn demo() {
    var inv = Inventory { items: [], gold: 100 };

    inv.add(Item { name: "potion" });      // mutates the var
    let saved = inv.snapshot();            // independent copy
    inv.spend(50) catch |err| { ... };     // mutates the var
    // saved still has 100 gold — value semantics, no aliasing
}
```

And the pitfall, for reference:

```rust
let inv = Inventory { items: [], gold: 100 };
inv.add(Item { name: "potion" });    // compile error: inv is let
```

## Reflection metadata, since it's natively compiled

`@component` and `@system` can't be resolved at runtime like in an interpreted language — the compiler must **emit metadata tables** alongside machine code: struct name, field names, field types, field offsets, attribute list, system registration list. The editor and engine read those tables. This is a codegen task, not a language feature, but decide the metadata format early (a compact binary blob appended to each module is the simplest option) because it constrains what reflection can see.

## The one thing worth re-examining

`e.get(T)` returning a value + `e.set(t)` writing it back is correct Swift-style value semantics. It becomes annoying outside query loops for large components. If it grates, the escape hatch is a **scoped reference form** rather than a keyword:

```rust
e.with(Transform) |tf| {
    tf.position = tf.position + vec3(0.0, 1.0, 0.0);
}
```

`with` takes a ref into ECS storage and passes it as `self`-like `inout` for the block; `tf` is mutable inside, no `set` needed. It's additive, matches the method-mutation rule (mutable receiver), and doesn't reintroduce `inout` syntax. Add it if `get`/`set` gets hot; don't add it preemptively.

# A memory model for your language

Swift was the prompt, not the target. Here's a design that keeps the ergonomics ("you never write `retain`/`release`/`Box`/`Arc`") and beats it on every axis that matters for a game. The core idea is one sentence:

> **Allocation is decided by context, not by type.**

There is no `Box<T>`, no `Rc<T>`, no `Arc<T>`, no `malloc`, no `&`. A value lives in the arena of its enclosing scope. The compiler proves whether it fits, and if it escapes, it copies (promotes) it to the enclosing arena. The programmer picks the arena by *where they wrote the code*, never by choosing a type.

---

## The five arenas

| Arena | Lifetime | Allocate | Free | Used for |
|---|---|---|---|---|
| **Stack** | Function frame | push | pop | `Vec3`, `Health`, `Transform`, small structs |
| **Frame scratch** | One engine frame | bump | reset at frame end | Locals in `@system`, transient `Array<T>`, query results |
| **Region** | `region name { }` block | bump | reset at block exit | Level load, save batch, network packet |
| **Coroutine** | Until coroutine ends or traps | bump | reset at coroutine exit | Locals in yielding functions (state machine state) |
| **Heap** | Process lifetime | `__mu_alloc` | non-atomic RC + cycle collector | Module `var`, `class` instances, promoted values |

The key insight: **the same `Array<T>` type allocates differently depending on where it's created.** An `Array<Bullet>` declared inside an `@system` lives in frame scratch and costs one pointer bump. The same `Array<Bullet>` declared as a module `var` lives on the heap and is refcounted. Designers write the same type; the compiler picks the arena.

## How context is inferred

Every `let`/`var` binding gets an arena, computed bottom-up:

1. **Type is a value** (primitive, struct, enum, handle) → **stack**. Done.
2. **Type is a container or `class`** → look at the enclosing scope:
   - Inside `region name { }` → that region.
   - Enclosing function is **yielding** (contains `yield`, or transitively calls a yielding function) → **coroutine arena**.
   - Enclosing function is non-yielding → **frame scratch**.
   - At module level → **heap**.

That's the whole rule. A function is yielding iff it or anything it calls contains `yield` — same analysis Rust uses for `async`, Zig for `async`, you get it for free because your coroutines are stackless state machines anyway.

## Escape and promotion

A value **escapes** when it must outlive its arena. The compiler inserts a promotion (a `memcpy` into the destination arena) or reports an error. The three escape paths:

```
// Returning: promotes into the caller's arena.
fn make_path() [Point] {
    let p = compute();      // scratch (non-yielding, called from scratch)
    return p;               // scratch → caller's arena (same arena if caller is also scratch: no copy)
}

// Storing into a longer-lived object: promotes.
var module_cache: [Point] = [];     // heap

@system
fn cache_paths() {
    let p = compute();              // scratch
    module_cache = promote p;       // explicit — you pay the copy, and it's visible
}

// Transferring ownership: consume.
save.write_async(consume snapshot); // callee takes ownership, no copy
```

`promote` is **explicit at the call site**, not implicit. That's deliberate: it makes the one place where a copy happens visible. Designers learn "if I store this somewhere, I say so" — and the compiler's error message teaches it on first encounter ("`snapshot` escapes its arena; use `promote snapshot` or `consume`"). Implicit promotion is configurable as a policy flag, but I'd ship explicit.

## Engine handles — outside the model

`Entity`, `Texture`, `Font`, `Joint`, `Character`, `Map<K,V>`, `Set<T>`, `Pool<T>`, `Queue<T>`, `Bitset` are **not** language-allocated. They're engine handles:

```
struct Texture {
    handle: u64,
    // constructor: __mu_asset_acquire
    // destructor:  __mu_asset_release
    fn width(self) u32 { return __mu_texture_width(self.handle); }
    ...
}
```

- Copyable by default. The copy bumps the engine refcount.
- Passed by borrow by default (no acquire). `clone()` for explicit copy.
- Freed automatically via the engine's `__mu_asset_release` when the last language-side reference goes away.
- **No language RC, no cycle collector, no atomic.** The engine's refcount is the only one.

This matters: `Entity` is a `u32`-ish handle. Wrapping it in an atomic RC (Swift-style) would double the reference machinery and cost every entity access. Instead the engine owns its own lifetime; the language holds a value.

## Containers

- `[T]` — fixed size, inline if small, else scratch/region/heap depending on context.
- `Array<T>` — dynamic, context-allocated. **COW only when the array has escaped.** Frame-scoped arrays are provably unique, so mutation is in place, no uniqueness check.
- `Map<K,V>`, `Set<T>`, `Pool<T>`, `Queue<T>`, `Bitset` — engine handles, `__mu_map_*` etc. The language wraps them but doesn't allocate.

## Strings

- **Literals are interned at compile time.** `input.action("jump")` becomes a pointer+length constant baked into the binary. No runtime string allocation, no lookup, no hash. Every literal in the codebase gets a stable ID.
- Runtime strings are COW, context-allocated, with small-string optimization (≤ 22 bytes on 64-bit inline).
- `str` is a value type: copying is a refcount + pointer + length, or inline data.

## Closures

**Capture by value (copy/move) by default.** This eliminates the single most common leak in Swift: the "capture self in a closure → cycle" footgun.

```
let on_click = |button| { do_thing(button); };   // captures by value

// To capture by reference, you say so:
let on_click = share |button| { self.mark(button); };
```

`share` closures capture references. They use `class` RC + cycle collector. Cycles are only possible with explicit `share`, and cycles are collected (see below), so they don't leak. The default case is free.

## Coroutines

Stackless state machine, state in the coroutine arena.

```
fn intro_cutscene() {                    // yielding → coroutine arena
    camera.fade_out(0.5);
    yield;                                // resume next frame
    yield wait(0.5);                      // resume after 0.5s
    camera.move_to(vec3(0, 5, 10), 2.0);
    yield wait(2.0);
    dialog.show("hero", "Where am I?");
    yield wait_until(input.pressed("interact"));
    dialog.hide();
    camera.fade_in(0.5);
}
```

The compiler emits:

```
struct intro_cutscene__state {
    cont: u32,
    // any locals that live across a yield go here
}

fn intro_cutscene__resume(state: *State) i32 {
    switch state.cont {
        0 => { camera.fade_out(0.5); state.cont = 1; return YIELD_NEXT_FRAME; }
        1 => { state.cont = 2; return YIELD_AFTER(0.5); }
        2 => { camera.move_to(...); state.cont = 3; return YIELD_AFTER(2.0); }
        3 => { dialog.show("hero", "Where am I?"); state.cont = 4; return YIELD_ON_PREDICATE(interact_pressed); }
        4 => { dialog.hide(); camera.fade_in(0.5); return DONE; }
    }
}
```

The state struct is allocated from the coroutine arena. When the coroutine completes, **or traps**, the arena is freed — which is also how trapped coroutines avoid leaking RC values inside them (the compiler emits a state destructor that releases any RC-owning fields; the arena frees the rest). That's the trap-safety story from the last message, made concrete.

## The heap tier

Only the minority that genuinely outlives all scopes lives on the heap: module `var`s, `class` instances, and promoted values. Rules:

- **Non-atomic refcount by default.** Single-threaded scripts pay almost nothing.
- **`shared class` for cross-thread.** Atomic RC, `Send`-checked.
- **Move semantics default for ownership transfer.** `move x` transfers; `x.clone()` explicitly copies.
- **Perceus-style drop specialization + reuse.** `drop(x)` immediately followed by `alloc(size_of(x))` reuses the same block. This is what Koka and Lean 4 use in production; it eliminates most RC traffic statically.
- **Cycle collector via trial deletion on all `class` types.** It runs incrementally in the background, only triggered when an object's refcount fails to reach zero after a grace period. This is the same approach as Nim ORC. It's cheap because cycles are rare in well-structured game code, and it means **`class` types cannot leak**, even if the designer captures `self` carelessly.

The result: the heap tier behaves like Swift minus the atomicity, minus the cycle leak, minus most of the RC traffic. The default code path in a system never touches it.

---

## What the programmer writes

```
let hp = Health { current: 100.0, max: 100.0 };         // stack
var pos = vec3(0, 0, 0);                                 // stack

@system
fn move_units() {
    let path = compute_paths();                         // scratch
    let targets = query(Transform, Enemy).collect();    // scratch
    for (e, p) in targets { e.walk_along(path); }      // borrows
}                                                       // scratch freed at frame end

let s = "hello";                                        // interned, no alloc
let s2 = s + " world";                                  // scratch if in a system

var config: Settings = load_config();                   // heap (module level)

class Inventory {
    items: Array<Item>,
    gold:  u32,
    fn add(self, item: Item) { self.items.push(item); }
}
```

## What the programmer never writes

`Box`, `Rc`, `Arc`, `Cell`, `RefCell`, `Mutex`, `&`, `*`, `retain`, `release`, `clone()`, `drop()`, `malloc`, `free`, `alloc`, `dealloc`, `async`, `await` (for suspension — `yield` handles it), `Send`, `Sync`.

They *do* occasionally write `promote`, `consume`, `move`, `region name { }`, `scratch { }`, `shared`, and `share`.

---

## Comparison to Swift, specifically

| Aspect | Swift | This |
|---|---|---|
| Value types | Stack/inline | Stack/inline |
| Refcount | Atomic, universal | Non-atomic, per-thread |
| Cross-thread | All classes implicitly `Send` | `shared` marker required |
| Box/Rc/Arc split | No (one class kind) | No (context decides) |
| Frame scratch | Manual (`withUnsafe...`) | Automatic (context-inferred) |
| COW for arrays | Always checked | Only checked if escaped |
| Move semantics | `~Copyable` opt-in | Default |
| String literals | Runtime-allocated | Compile-time interned |
| Cycles | Leak (manual `weak`) | Collected (trial deletion) |
| Coroutines | `async`/`await` opaque | `yield` state machine |
| RC cost | Per-op retain/release | Perceus (elided statically) |

The trade-off is implementation complexity: you're building escape analysis, context assignment, yield analysis, Perceus elision, and a trial-deletion cycle collector. Swift gave you all of that in one pass (ARC everywhere, LLVM cleans up). Your version is genuinely faster and genuinely safer, but it's more compiler work. That's the right trade to make — the compiler can do work once that the runtime would otherwise do on every frame.

## Implementation order

Ship each stage; each one is usable.

1. **Value types + engine handles.** No language allocation at all. Systems work using only `Transform`, `Health`, `Entity`, `Texture`, and the engine-backed containers. This is enough for a vertical slice.
2. **Interned string literals.** Compile-time. Free.
3. **Frame scratch + `Array<T>` in scratch.** Non-yielding functions allocate to scratch. Trivial to implement once you have `__mu_scratch_alloc`.
4. **Coroutines.** Stackless state machine, state in coroutine arena. Requires the scheduler ABI (see below).
5. **Region arenas.** `region name { }`. Bump allocator, no promotion yet.
6. **Heap `class` with non-atomic RC.** No elision, no cycle collector yet — just naive RC so the language is feature-complete.
7. **`shared class` with atomic RC.** Threading story becomes real.
8. **Perceus drop/reuse.** The big optimization pass. Bounded scope if you have Koka/Lean as references.
9. **Cycle collector on `class`.** Trial deletion. Incremental, per-thread.
10. **Escape analysis + `promote`.** The final piece that lets scratch be default. Until step 10, you can require `scratch { }` blocks explicitly; then escape analysis makes them implicit.

Steps 1–5 give you a usable game scripting language. 6–10 make it *better than Swift*, but you can ship before that.

---

## Gaps to close in the C ABI (bindings parity)

Documented here as requested. Each is a C ABI addition; external bindings need them for feature parity with the language stdlib.

**Queries** (previously noted):
- `__mu_scene_query(types[], count, masks[], mask_count) → entity list` — without it, every query is O(N) on the binding side.
- `__mu_comp_ptr(id, typeIdx, void** out)` — pointer into storage, for zero-copy query bindings and `e.with(T) |t| { ... }`.
- `__mu_comp_bitset(typeIdx) → Bitset` — alternative; lets bindings intersect masks themselves.

**Component type registration** (previously noted):
- `__mu_comp_register(name, size, align) → typeIdx` — stable IDs across modules and runs, needed for save files and replication.

**Arenas** (new for the memory model):
- `__mu_arena_new(cap, align) → arena`
- `__mu_arena_alloc(arena, size, align) → ptr`
- `__mu_arena_reset(arena)`
- `__mu_arena_free(arena)`
- `__mu_scratch_alloc(size, align) → ptr`
- `__mu_scratch_mark() → u64`
- `__mu_scratch_reset(mark)`
- `__mu_coro_arena_new() → arena`
- `__mu_coro_arena_alloc(arena, size, align) → ptr`
- `__mu_coro_arena_free(arena)`

**Coroutine scheduler** (previously noted, expanded):
- `__mu_sched_spawn(resumeFn, state, arena) → coro`
- `__mu_sched_next_frame(coro)`
- `__mu_sched_after(coro, secondsBits)`
- `__mu_sched_on_predicate(coro, predFn)`
- `__mu_sched_cancel(coro)`
- `__mu_sched_tick()` — called once per frame by the engine; wraps each resume in a `setjmp` so `__mu_trap` from a coroutine is caught and the coroutine arena is freed.

**Async assets** (previously noted):
- `__mu_asset_state(handle) → 0|1|2` — disambiguates the current 0-return.
- `ScriptEvent` emission on load completion, so `await`/`yield wait_until` can wake on it.

**String returns** (previously noted):
- Document `MuStrRet.data` ownership in the header's leading comment — `__mu_alloc`'d with caller `__mu_free`, or arena-allocated with stated lifetime. Right now it's ambiguous and every binding will guess differently.