# Cax language specification

Status: **draft v0.1** — normative for the v0 scripting surface.
Target: a statically typed, ahead-of-time compiled scripting language for the Mu
game engine.

This document is the single source of truth for Cax syntax and semantics. The
previous chatbot-generated design notes are archived in
[`docs/archive/lang-chat-notes.md`](archive/lang-chat-notes.md) and are not
normative.

The key words **MUST**, **MUST NOT**, **SHOULD**, and **MAY** are used as in
RFC 2119.

---

## 1. Scope and goals

Cax is:

- **Statically typed.** No runtime type errors in well-typed scripts.
- **Native.** Cax compiles to machine code; there is no interpreter.
- **Value-oriented.** Structs and enums are values. The ECS is the shared
  mutable store, not the heap.
- **Coroutine-friendly.** `yield` is the suspension primitive; no
  `async`/`await`.
- **Engine-integrated.** Components, systems, resources, and handles are
  first-class language concepts.

Not in v0:

- Hot reload.
- User-defined `generic` types and traits.
- Classes, reference cycles, and a cycle collector.
- Threads and `shared` data.
- User-visible raw pointers.

Those are tracked in [Memory model](#12-memory-model) and future revisions.

File extension: **`.cax`**.

---

## 2. Source text

### 2.1 Encoding and whitespace

- Source is UTF-8.
- Statements are terminated with `;`. Newlines are whitespace and carry no
  syntactic meaning.
- Loop statements (`while`, `loop`, `for`) are self-delimiting and do not take
  a trailing `;`.
- `if`/`else` and `switch` are expressions. Used as statements, they require a
  trailing `;` like any other expression statement.
- A block's final expression may omit `;`; it then becomes the block's value.
- Indentation is not significant.
- `//` starts a line comment. `/* ... */` is a block comment; block comments do
  not nest.

### 2.2 Identifiers

```text
ident      = (letter | "_") { letter | digit | "_" } ;
```

Style:

- Types, structs, enums, components: `PascalCase`.
- Values, fields, functions, methods: `snake_case`.
- Constants and module globals: `SCREAMING_SNAKE_CASE` for immutable values,
  `snake_case` for mutable ones.

Style is not enforced by the compiler.

### 2.3 Keywords

Reserved words in v0:

```text
as        break     catch     continue  else      enum      false
fn        for       if        import    in        let       loop
switch    null      pub       return    self      start     struct
true      try       var       while     yield
```

Reserved for future revisions (MUST NOT be used as identifiers):

```text
async     await     class     const     consume   dyn       extend
extern    move      share     shared    trait     type      use
variant
```

Primitive type names are also reserved:

```text
bool char f32 f64 i8 i16 i32 i64 isize str u8 u16 u32 u64 usize void
```

`error`, `wait`, and `wait_until` are builtin functions, not keywords.

### 2.4 Literals

- Booleans: `true`, `false`.
- Null: `null`.
- Integers: decimal (`123`, `1_000`), hex (`0xff`), binary (`0b1010`), octal
  (`0o755`).
- Floats: `1.0`, `1e9`, `1.5e-3`.
- Characters: `'a'`, `'\n'`, `'\u{1F600}'`.
- Strings: `"hello"`, with interpolation (see §6.8).
- Arrays: `[1, 2, 3]`, `[]`.
- Struct construction: `Vec3 { x: 0.0, y: 1.0, z: 2.0 }`.
- Enum construction: `Color.Red`, `Color.Rgb(255, 0, 0)`.

There are no implicit numeric conversions. Numeric conversions use constructor
functions: `i32(x)`, `u32(x)`, `f32(x)`, `f64(x)`, and so on. Integer narrowing
wraps modulo the target width; float-to-integer conversion truncates toward
zero and traps on NaN or out-of-range values.

### 2.5 Paths and imports

`.` is the path separator:

```cax
import engine.math.{Vec3, vec3};
import engine.ecs;
import "systems/combat" as combat;
import "systems/save".{save_game, load_game};
```

- `engine.*` paths resolve to engine-provided modules.
- Quoted paths resolve to local `.cax` files.
- Named imports (`{...}`) bring only those names into scope.
- A namespace or alias import is used through its name: `physics.raycast(...)`.
- Imports MUST appear at the top of a file, before other declarations.

`pub` controls exports. Declarations are private by default. There is no
wildcard import in v0.

### 2.6 Prelude

The following engine namespaces are available in every file without an import:

```text
assets   camera   dialog   frame   game   input   log   math
physics  time     world
```

Types and functions from these modules use their public names, e.g.
`world.spawn()`, `input.pressed("interact")`, `log.info(...)`.

---

## 3. Types

### 3.1 Primitive types

| Category | Types |
|---|---|
| Boolean | `bool` |
| Signed integers | `i8`, `i16`, `i32`, `i64`, `isize` |
| Unsigned integers | `u8`, `u16`, `u32`, `u64`, `usize` |
| Floats | `f32`, `f64` |
| Text | `char`, `str` |
| Unit | `void` |

`char` is a Unicode scalar value.

### 3.2 Strings

`str` is an immutable UTF-8 string value.

- String literals with no interpolation are interned at compile time.
  Interpolated literals are built at runtime and produce managed strings.
- Runtime strings are copy-on-write with small-string optimisation.
- `+` concatenates two strings.
- Strings compare by value with `==`, `!=`, `<`, `<=`, `>`, `>=`.
- Indexing returns a byte (`u8`): `s[i]`. Unicode-aware indexing is
  intentionally not the default. A future revision may add `s.chars()` for
  code-point iteration; it must not silently change `s[i]`.

### 3.3 Arrays

Cax uses C-style array type suffixes, not Rust bracket types:

- `T[]` is a dynamic array.
- `T[N]` is a fixed-size (inline) array. `N` is an integer literal.
- Array literals are written `[a, b, c]` or `[]`.
- An array literal produces `T[]` unless the expected type is `T[N]`.
- `T[]` supports `len()`, `push`, `pop`, `insert`, `remove`, `clear`, `take`,
  `sort_by`, and iteration.
- `T[N]` supports `len()` (compile-time constant), indexing, and iteration.

Suffixes compose left to right:

```cax
i32[]        // dynamic array of i32
i32[3]       // fixed array of 3 i32
i32?[]       // dynamic array of optional i32
i32[]?       // optional dynamic array
(i32[])[]    // dynamic array of dynamic arrays
```

Dynamic arrays are copy-on-write managed values. Fixed arrays are inline
values and copy by value. There is no `Array<T>` and no `[T; N]`.

### 3.4 Optional and error types

- `T?` is an optional value of `T`.
- `!T` is an error union: either a `T` or an `Error`.
- `!void` means "may fail, produces nothing".

See §7 and §8.

### 3.5 Function types

```cax
fn(i32) i32
fn(Vec3, f32) void
```

Closures and named functions share the same function type.

### 3.6 User-defined types

- `struct` — value type with fields and methods.
- `enum` — tagged union value type with optional payloads.
- `@component struct` — a struct stored in the ECS.
- Engine handles (`Entity`, `Texture`, ...) — opaque value handles owned by the
  engine.

No inheritance, generics, traits, or classes in v0.

### 3.7 Equality

- Primitive values compare structurally.
- Structs compare field-by-field if all field types support `==`.
- Enums compare by variant and payload.
- Handles compare by identity.
- Optionals compare with `null` and with other optionals.
- Error values are opaque; only their message is accessible.

---

## 4. Values, bindings, and mutation

### 4.1 Bindings

```cax
let name = "Hero";        // immutable binding
var hp: f32 = 100.0;      // mutable binding
```

- `let` bindings cannot be reassigned or mutated.
- `var` bindings can be reassigned and mutated.
- A local binding MUST have an initializer.
- Type annotations are optional when the initializer determines the type.

### 4.2 Value semantics

- Structs, enums, fixed arrays, primitives, and handles are values.
- Assignment copies value types.
- Passing a parameter copies it (except `self`; see §5.3).
- Dynamic arrays and strings are managed values with copy-on-write storage.
  Assigning one copies the handle; the storage is shared until either side
  mutates.

### 4.3 Mutation rules

Only a mutable location can be mutated:

- a `var` local,
- a field reachable through a `var` local,
- a query binding (it is a reference into ECS storage),
- a `self` receiver of a mutating method when the caller's location is mutable.

`let` bindings and temporaries are not mutable locations.

```cax
var hp = Health { current: 100.0 };
hp.damage(10.0);              // ok

let copy = hp;
copy.damage(10.0);            // error: copy is let

e.get(Health).heal(5.0);      // error: get returns a temporary value
```

Non-mutating methods may be called on anything, including temporaries.

### 4.4 `e.get` vs query bindings

- `e.get(T)` copies the component out. Mutate the copy and write it back with
  `e.set(t)`.
- Inside `for ... in query(...)`, bindings are references into ECS storage.
  Field mutation and mutating method calls apply in place.

---

## 5. Declarations

### 5.1 Functions

```cax
fn add(a: i32, b: i32) i32 {
    return a + b;
}

pub fn spawn_player(pos: Vec3) Entity {
    let e = world.spawn();
    e.set(Transform { position: pos });
    return e;
}
```

- The return type is required unless it is `void`.
- Parameters are `name: Type`.
- Functions are called `f(args)`.
- There is no overloading in v0.
- `return expr;` exits early. A block may also end in a tail expression whose
  value is the block's value. The final expression omits `;`; adding `;` makes
  it a statement and the block becomes `void` (unless it ends with `return`):

```cax
fn add(a: i32, b: i32) i32 { a + b }   // equivalent
```

The tail-expression rule applies to all blocks, including closures, `switch`
arms, and `catch` handlers.

### 5.2 Structs

```cax
struct Vec3 {
    x: f32,
    y: f32,
    z: f32,

    fn length(self) f32 {
        return sqrt(self.x * self.x + self.y * self.y + self.z * self.z);
    }
}
```

- Fields are comma-separated. Trailing commas are allowed.
- Fields may have defaults: `current: f32 = 100.0`.
- Methods are declared inside the struct body with `self` as the first
  parameter.
- Field and method names share a namespace.
- Construction:

```cax
let v = Vec3 { x: 0.0, y: 0.0, z: 0.0 };
let hp = Health { };                // all defaults
```

- Omitted fields use their defaults. A field without a default MUST be
  supplied. Unknown fields and duplicate fields are errors.
- Defaults are evaluated at the construction site, left to right. A default
  cannot refer to another field.

### 5.3 Methods and `self`

```cax
struct Health {
    current: f32 = 100.0,
    max: f32 = 100.0,

    fn fraction(self) f32 { self.current / self.max }

    fn damage(self, amount: f32) {
        self.current = max(0.0, self.current - amount);
    }
}
```

- `self` is by-reference into the caller's location.
- Every other parameter is by value.
- A method is **mutating** if it assigns to a field of `self` or calls a
  mutating method on `self` or a field of `self`.
- A mutating method requires a mutable location at the call site.
- There is no `inout`, `mut`, or receiver-parens syntax.

### 5.4 Enums

```cax
enum Color {
    Red,
    Green,
    Blue,
    Rgb(u8, u8, u8),
}
```

- Variants without payloads are values: `Color.Red`.
- Variants with payloads are constructed with call syntax:
  `Color.Rgb(255, 0, 0)`.
- Payload fields are positional. Use `switch` to bind them.
- Enums are exhaustively switched unless an `else` arm is present (§6.3).

### 5.5 Attributes

Attributes are compiler-engine metadata. Unknown attributes are errors.

| Attribute | Applies to | Arguments | Meaning |
|---|---|---|---|
| `@component` | struct | none | Register as an ECS component |
| `@system` | function | `stage`, `enabled` | Register as an engine system |
| `@handler("event")` | function | event name | Run when an engine event fires |

```cax
@component
struct Health { current: f32 = 100.0 }

@system(stage = "post_update", enabled = true)
fn apply_burn() { ... }

fn onLoad() { ... }

@handler("inventory_toggle")
fn on_toggle() { ... }
```

Rules:

- `@component` structs MUST have a fixed, reflectable layout. Allowed field
  types in v0: primitives, enums, plain structs, fixed arrays (`T[N]`),
  optionals of those, `Entity`, and engine handles. Strings, dynamic arrays
  (`T[]`), closures, and function values are not allowed in components in v0.
- `@component` may not be combined with `@system` or `@handler`.
- `@system` functions take **no user parameters** in v0. Read data from
  queries, resources, or module globals.
- `@handler` functions take no parameters in v0. Event payload access is
  engine-defined.
- System stages in v0: `"pre_update"`, `"update"`, `"post_update"`, `"render"`.
  The default is `"update"`. Systems within a stage run in declaration order.
- The engine calls exported entry functions by name from the compiled module.
  `fn onLoad()` is the load hook; it takes no parameters and returns `void`.
  Other engine-called entry functions are defined by the engine ABI. Mu
  recognizes optional hooks `fn onUpdate(dt: f32)`, `fn onEvent()`, and
  `fn onUnload()`; each may be absent and none requires an attribute.

### 5.6 Module globals

```cax
let START_POS: Vec3 = Vec3 { x: 0.0, y: 0.0, z: 0.0 };
var session_time: f32 = 0.0;
```

- Module `let`/`var` initializers run once, after imported modules are
  initialized, before `onLoad`.
- Module globals are not re-initialized on script reload; hot reload is not a
  v0 feature.
- Initialization order between independent modules is unspecified. Do not rely
  on side effects across modules.
- Top-level executable statements are not allowed.

### 5.7 Extending types

`extend` blocks are reserved for a future revision. v0 has no extension
methods; methods live in the type's own body.

---

## 6. Statements and expressions

### 6.1 Blocks and scope

```cax
{
    let x = 1;
    let y = 2;
    x + y
}
```

A block introduces a scope. Statements are terminated with `;`. Its value is
its final expression when that expression omits `;`; otherwise the block is
`void`. `return;`, `break;`, and `continue;` exit early.

### 6.2 `if`

```cax
if (hp <= 0.0) {
    e.set(Dead { });
} else if (hp < 25.0) {
    log.warn("low health");
} else {
    log.info("ok");
};
```

`if`/`else` is also an expression:

```cax
let label = if (hp <= 0.0) {
    "dead"
} else if (hp < 25.0) {
    "low"
} else {
    "ok"
};
```

- Parentheses around the condition are required.
- The condition MUST be `bool`; there is no truthiness.
- Both branches of an `if` expression MUST produce compatible types. The `else`
  branch is required unless the expected type is `void`.
- Used as a statement, `if` is an expression statement and requires `;`.

### 6.3 `switch`

`switch` is the pattern-dispatch expression. There is no `match` keyword.

```cax
let name = switch color {
    Color.Red => "red",
    Color.Green => "green",
    Color.Blue => "blue",
    Color.Rgb(r, g, b) => rgb_to_hex(r, g, b),
    else => "unknown",
};
```

- `switch` is an expression and may be used in `let`, assignment, `return`,
  and other expression positions.
- Arms are separated by commas. A trailing comma is allowed.
- An arm body is an expression. A block arm uses its tail expression as its
  value; statements inside the block are semicolon-terminated.
- Patterns: literals, enum variants with optional bindings, and `else`.
- `else` is the catch-all arm and must be last.
- Every enum switch MUST be exhaustive or contain `else`.
- There is no fallthrough.
- Patterns cannot contain guards in v0.
- Used as a statement, `switch` is an expression statement and requires `;`.

### 6.4 Loops

```cax
while (i < 10) {
    i += 1;
}

loop {
    if (done) { break; };
}

for n in nums {
    total += n;
}

for (e, pos, hp) in query(Transform, Health).without(Dead) {
    hp.damage(5.0);
}
```

- `while (cond) { }` and `loop { }` are statements.
- `for pattern in iterable { }` iterates arrays, query results, and engine
  iterables.
- Patterns in `for` are an identifier or a tuple pattern: `(a, b, ...)`.
- `break` exits the innermost loop. `continue` starts the next iteration.
- Labeled loops are not in v0.

### 6.5 `let` and `var` statements

```cax
let x = 1;
var total: f32 = 0.0;
```

Bindings are block-scoped. Shadowing is allowed in an inner scope.

### 6.6 Assignment

```cax
total = total + 1;
total += 1;
pos.x = 3.0;
```

Assignments are statements. Supported compound operators:

```text
=  +=  -=  *=  /=  %=  &=  |=  ^=  <<=  >>=
```

### 6.7 Operators

Precedence, highest to lowest:

| Level | Operators | Associativity |
|---|---|---|
| 1 | call `f()`, field `.`, index `[]`, `?.` | left |
| 2 | unary `!`, unary `-`, unary `+`, `try` | right |
| 3 | `*`, `/`, `%` | left |
| 4 | `+`, `-` | left |
| 5 | `<<`, `>>` | left |
| 6 | `&` | left |
| 7 | `^` | left |
| 8 | `|` | left |
| 9 | `==`, `!=`, `<`, `<=`, `>`, `>=` | left |
| 10 | `&&` | left |
| 11 | `||` | left |
| 12 | `??` | right |
| 13 | assignment | right |

`&&` and `||` short-circuit. Arithmetic overflow traps in debug builds and
wraps in release builds unless the engine is configured otherwise.

### 6.8 String interpolation

A string literal may interpolate any expression with `{expr}`:

```cax
let name = "Hero";
let hp: f32 = 42.0;
let max: f32 = 100.0;
log.info("{name}: {hp}/{max} ({hp * 100.0 / max}%)");
```

Syntax:

- `{{` and `}}` produce literal `{` and `}`. `\{` and `\}` are equivalent
  escapes. A lone `}` in string text is an error; write `}}` or `\}`.
- A single `{` starts an interpolation. `{}` is invalid; an interpolation must
  contain an expression.
- The contents of `{...}` are a full expression. Nested braces are balanced, so
  struct literals, blocks, `if`, and `switch` are allowed inside.
- A string literal inside an interpolation is an ordinary nested string
  literal. The lexer's mode stack keeps it separate from the outer string, so
  the inner quotes do not terminate the outer literal:

```cax
log.info("{if (hp > 0.0) { "alive" } else { "dead" }}");
```

- Backslash escapes are processed inside a string. Inside an interpolation
  expression, normal Cax tokens apply; `\"` is not needed around a nested
  string.
- String text may not contain an unescaped line break. Interpolation
  expressions may span lines because newlines are whitespace in normal mode.

Formatting and types:

- There are no format specifiers. `{0}` formats the integer expression `0`;
  `{name}` formats the expression `name`. Width, precision, alignment,
  positional arguments, and `expr:spec` are not in v0.
- Each expression is evaluated once, left to right, and converted with the same
  rules as `str(expr)`.
- Displayable types: `bool`, integers, floats, `char`, `str`, enums, engine
  handles, and optionals of displayable types.
- Not displayable: structs, arrays, closures, function values, `void`, and
  `!T`. Use a method call, an explicit `str` conversion where one exists, or
  `try`/`catch` to remove the error first.
- User structs use an explicit method: `log.info("enemy: {enemy.describe()}")`.
- `log.info`, `log.warn`, and `log.error` take one interpolated `str`; there is
  no variadic format-call form.
- Interpolation is compile-time lowered to text and `str(expr)` parts. It does
  not parse a format string at runtime. A literal with no interpolations is
  interned; a literal with interpolations produces one managed `str`.
- Import paths and attribute string arguments MUST be plain literals; they
  cannot contain interpolation.

### 6.9 Closures

```cax
let double = |x: i32| x * 2;
let add = |a: i32, b: i32| { a + b };
let log_it = || { log.info("called"); };
```

- Closure parameters are enclosed in `|...|`.
- A closure body is either an expression or a block.
- Closures capture by value in v0. Capturing a `var` copies its value at
  closure creation. The closure's captured environment is immutable.
- A closure value is a function pointer plus its captured environment. The
  environment is managed storage and is freed when the last closure value dies.
- `share` closures and reference captures are future work.
- The empty parameter list is written `||`. The parser treats `||` as a closure
  introducer when it appears where an expression is expected.

---

## 7. Optionals

- `T?` is an optional `T`.
- `null` is the absent value and is assignable to any `T?`.
- `T` implicitly converts to `T?`.
- There is no implicit unwrapping.

Operators:

```cax
let name = player?.name ?? "stranger";
let hp = find_player(id)?.health?.current ?? 0.0;
```

- `x?.field` / `x?.method()` is optional chaining. If `x` is `null`, the result
  is `null`; otherwise it accesses the member. Chained `?.` flattens nested
  optionals: `T?` followed by `?.u32` yields `u32?`, not `u32??`.
- `x ?? fallback` returns `x` if non-null, otherwise `fallback`.
- `return` is an expression of type `!` (never), so `?? return` is legal:

```cax
let enemy = e.get(Enemy) ?? return;
```

Flow narrowing:

```cax
let p = find_player(id);
if (p == null) { return; };
log.info("player {p.name}");  // p is Player here
```

- After `if (x == null) { return/break/continue }`, `x` is narrowed to non-null
  in the following code.
- After `if (x != null) { ... }`, `x` is narrowed inside the block.
- Narrowing applies to immutable locals and stable expressions in v0. A
  reassignment of a `var` invalidates narrowing.
- `e.get(T)` returns `T?`.

---

## 8. Errors

Cax uses error unions, not exceptions.

```cax
fn parse_age(s: str) !i32 {
    let n = try to_int(s);
    if (n < 0) {
        return error("age must be non-negative, got {n}");
    };
    return n;
}
```

- `!T` means a value of `T` or an `Error`.
- `!void` means a failure with no value.
- `error("message")` creates an `Error`.
- `try expr` requires `expr` to be `!T` and the enclosing function to return
  `!U`. On success it yields `T`; on error it returns the error from the
  enclosing function.
- `expr catch |err| handler` handles the error. `handler` is an expression
  (usually a block); `err` has type `Error`. If the handler produces a value,
  its type MUST match the success type of `expr`; it may instead diverge with
  `return`, `break`, or `continue`.

```cax
fn setup_player(s: str) {
    let age = parse_age(s) catch |err| {
        log.error("setup failed: {err.message}");
        return;
    };
    log.info("player age = {age}");
}

fn load_texture(path: str) Texture? {
    return assets.load(path) catch |err| {
        log.error("missing texture {path}: {err.message}");
        null
    };
}
```

- `Error` is an opaque value with a public `message: str`.
- There is no postfix `?` operator; `try` is a prefix operator, which avoids
  ambiguity with `T?`.
- An uncaught error traps the current system, engine entry function, or coroutine.
  The engine reports it and frees coroutine state. Uncaught errors do not
  unwind across the whole script by default.

---

## 9. ECS

### 9.1 Entities and components

```cax
@component
struct Transform {
    position: Vec3 = Vec3 { x: 0.0, y: 0.0, z: 0.0 },
    rotation: Vec3 = Vec3 { x: 0.0, y: 0.0, z: 0.0 },
    scale: Vec3 = Vec3 { x: 1.0, y: 1.0, z: 1.0 },
}
```

- An `Entity` is a value handle (index + generation).
- `world.spawn() Entity` creates an entity. Creation is durable even though
  component writes are deferred during query iteration (see §9.4).
- `e.despawn()` destroys the entity.
- `e.is_alive() bool` checks the generation.
- `e.get(T) T?` copies the component out.
- `e.set(value: T)` copies the component in or adds the component.
- `e.remove(T)` removes a component.

Components are ordinary structs with the layout restrictions in §5.5. They may
have methods and defaults. Methods do not affect layout and are not metadata
fields.

### 9.2 Queries

```cax
for (e, pos, player) in query(Transform, Player) {
    pos.position = pos.position + vec3(0.0, 0.0, player.speed);
}
```

- `query(A, B, ...)` iterates entities that have all listed components.
- The row is `(Entity, &A, &B, ...)`; bindings are references into ECS
  storage. Field writes and mutating methods apply immediately.
- `query(T)` yields `(Entity, &T)`.
- Query iteration order is unspecified.
- Query chains:

```cax
query(Transform, Enemy).without(Dead)
query(AmbientSpawner).without(Spawned).changed_since(frame.last)
query(Enemy).without(Dead).count()
query(Enemy).without(Dead).collect()
```

  - `.without(C, ...)` excludes entities with any of the listed components.
  - `.changed_since(tick)` filters to rows whose components changed at or after
    `tick`. `frame.last` is the previous frame's tick.
  - `.count() usize` counts rows.
  - `.collect()` collects rows into a `Row[]` array. The row type is
    internal and only usable through `for` destructuring.

- A mutable access through a query binding marks the component changed for
  `changed_since` purposes.
- `.collect()` detaches the rows from ECS storage. Component values in a
  collected row are copies; mutate them with `e.set` if they must be written
  back. Entity handles in collected rows remain valid until despawn.

### 9.3 Nested queries

Nested query loops are allowed only when their component sets are entirely
disjoint. Query bindings are mutable places even when the body only reads them,
so overlapping query refs could alias. The compiler MUST reject an inner query
that lists any component type already listed by an active outer query.

```cax
for (b, bpos, bullet) in query(Transform, Bullet) {
    for (e, hp) in query(Health).without(Bullet) {
        let epos = e.get(Transform) ?? continue;
        ...
    }
}
```

The inner loop reads `Transform` through a copied value from `e.get`, so no
layout is shared. If a query needs data from an outer component, copy it with
`e.get` or restructure the query. If the compiler cannot prove disjointness,
the query is rejected in v0.

### 9.4 Structural changes during iteration

`world.spawn()`, `e.despawn()`, `e.set(...)`, and `e.remove(...)` are
**structural commands**. During a query loop they are queued and applied after
the current system (or coroutine resume) finishes. Outside a query loop they
apply immediately.

Inside a query loop:

- Component reference writes are immediate.
- `e.get(T)` observes the pre-command state.
- `e.is_alive()` is true until the despawn command is applied.
- Entities spawned during the loop are not visible to the current query.
- `changed_since` sees the new changes on the next tick.

This rule keeps query rows stable and avoids archetype invalidation while the
loop runs. It also means the following is safe:

```cax
for (e, bullet) in query(Bullet) {
    if (bullet.lifetime <= 0.0) {
        e.despawn();      // queued
        continue;
    };
}
```

### 9.5 Systems

```cax
@system(stage = "update")
fn player_move() {
    for (e, pos, player) in query(Transform, Player) {
        ...
    }
}
```

- Systems are functions registered by `@system`.
- v0 systems take no parameters.
- Systems run once per engine tick in their stage, in declaration order.
- Structural commands flush at the end of each system.
- A system that needs configuration reads a resource or module global; resource
  access is engine-defined in v0.
- Coroutines started from systems run in the engine scheduler, not inside the
  query loop.

### 9.6 Component lifecycle

- `e.set(T)` adds `T` if absent, replaces it if present.
- `e.remove(T)` removes it if present.
- Removing a component changes the entity's archetype at the next command flush.
- Destructors are not part of v0; components must not own external resources.
  Use engine handles (`Texture`, ...) for resources; the engine releases them.

---

## 10. Coroutines

A function that contains `yield` is a **yielding function**. Yielding functions
are stackless state machines whose live locals are stored in a coroutine arena.

### 10.1 Suspension forms

```cax
yield;                       // resume next frame
yield wait(0.5);             // resume after 0.5 seconds
yield wait_until(input.pressed("interact"));
yield patrol(e, 2.0);        // run a child coroutine to completion
```

- `yield` suspends until the next frame.
- `yield wait(seconds)` suspends for a duration.
- `yield wait_until(condition)` evaluates `condition` each frame and resumes
  when it is `true`.
- `yield f(args)` runs `f` as a child coroutine and resumes the parent when the
  child completes.
- A bare `yield` and all forms above are statements, not expressions.

### 10.2 Starting coroutines

```cax
start explode(e);
start intro_cutscene();
```

- `start f(args)` schedules a detached coroutine and continues immediately.
- A yielding function MUST NOT be called directly. It is entered with `start`
  or awaited with `yield f(...)`.
- `start` is a statement in v0. A task handle and cancellation API are future
  work.

### 10.3 Lifetimes and safety

- Coroutine locals that live across a `yield` are in the coroutine arena.
- When a coroutine completes or traps, its arena is freed and any engine
  handles it owns are released.
- Despawning an entity does not cancel a coroutine automatically. Check
  `e.is_alive()` after each suspension point:

```cax
while (e.is_alive()) {
    yield wait(1.0);
}
```

- Coroutines run on the engine's scheduler; they cannot preempt a running
  system. Structural commands from a coroutine flush after its resume step.

### 10.4 Restrictions

- `yield` is only valid inside a function that is inferred as yielding.
- `start` requires a yielding function.
- `yield f(args)` requires `f` to be yielding; otherwise call `f(args)`.
- Coroutines cannot be declared inside `@component` types.

---

## 11. Strings, formatting, and conversion

- `str` is immutable. Build strings with interpolation or `+`.
- Interpolation is compile-time lowered to text plus `str(expr)` conversions and
  a string builder. No format string is parsed at runtime.
- `log.info`, `log.warn`, `log.error` take one `str`.
- Engine-provided conversions:
  - `to_int(s) !i32`
  - numeric constructors: `i32(x)`, `u32(x)`, `f32(x)`, `f64(x)`, ...
  - `str(x)` for primitives, enums, handles, and optionals.
- User structs are not interpolated implicitly. Provide a method and call it:
  `log.info("enemy: {enemy.describe()}")`.

`str(expr)` and interpolation use the same display rules:

| Type | Display form |
|---|---|
| `bool` | `true` or `false` |
| integers | decimal, with `-` for negative values |
| floats | shortest decimal that round-trips to the same value; `NaN`, `inf`, `-inf` |
| `char` | the character itself, without quotes; control characters use escapes (`\n`, `\t`, ...) |
| `str` | unchanged |
| enum unit variant | the variant name, e.g. `Red` |
| enum payload variant | `Variant(a, b)` with each payload formatted recursively |
| engine handle | engine-defined stable text, e.g. an entity or asset id |
| `T?` | `null` or the contained value formatted recursively |
| structs, arrays, closures, functions | not displayable |
| `void`, `!T` | not displayable; use `try`/`catch` first |

Floats use round-trip formatting so that parsing the displayed text produces the
same value. The exact spelling of handles is engine-defined but stable within an
engine version. Enum payload formatting fails to type-check if any payload type
is not displayable.

---

## 12. Memory model

This section defines the v0 surface. The full arena/ownership design is in
[`docs/memory-model.md`](memory-model.md).

### 12.1 Values and managed values

- Primitive values, structs, enums, fixed arrays, and handles live inline or on
  the stack and copy on assignment.
- `str`, `T[]`, closures, and coroutine tasks are managed values: the visible
  value is a handle, and the backing storage is managed by the runtime.
- `str` and `T[]` use copy-on-write.
- Engine handles are reference-counted by the engine, not by the language.

### 12.2 Allocation contexts

| Context | Lifetime | Use |
|---|---|---|
| Stack / inline | Function frame | value types |
| Coroutine arena | Coroutine completion or trap | locals live across `yield` |
| Heap | Last managed reference | escaped values, module globals |

v0 implements inline values, heap COW, and coroutine arenas.

### 12.3 Escape

- Returning a managed value, or storing it into a longer-lived location, moves
  its backing storage to the heap when necessary.
- This heap copy is an implementation detail inserted by the compiler; the user
  does not write it.
- `consume` and `move` are reserved for future ownership-transfer
  optimizations; they are not part of v0.

### 12.4 Classes, cycles, and threads

Not in v0:

- `class` reference types,
- non-atomic or atomic reference counting,
- cycle collection,
- `shared`/`Send`/threads,
- Perceus drop/reuse and escape-analysis elision.

These are specified as the v1 target in
[`docs/memory-model.md`](memory-model.md).

### 12.5 Module initialization and reload

- Module globals are initialized once, in import order, before `onLoad`.
- Module `var`s are ordinary globals and are not re-initialized on reload.
- Hot reload is not supported in v0. If it is added later, it will need an
  explicit re-initialization protocol.

### 12.6 Raw mode

Engine bindings may opt into hidden raw mode with `#![raw]` as the first item
in a file. Raw mode is not inherited by importers and is restricted by the
build allowlist.

- Raw files may use `*T`/`*const T`, unary `&` and `*`, pointer arithmetic,
  `extern fn`, and explicit engine allocation APIs.
- The automatic allocation/escape pass is skipped. The raw author must place
  managed storage explicitly.
- Normal modules cannot name raw pointer types.
- A raw module's public API MUST NOT expose raw pointers; expose safe values or
  opaque engine handles instead.
- Bounds checks, type checking, optionals/errors, and query checks remain
  active in safe code.

Full details are in
[`memory-model.md`](memory-model.md#7-raw-mode-and-engine-bindings).

---

## 13. Engine integration and reflection

Cax is compiled ahead of time, so the editor and engine cannot inspect source
at runtime. The compiler MUST emit metadata tables for:

- `@component` types: name, field names, field types, field offsets, defaults,
  and attribute list.
- `@system` functions: name, stage, enabled flag, function pointer.
- Engine entry (`onLoad`) and `@handler` registrations.
- Module globals and their types (for debugging and save metadata).

The metadata format is implementation-defined but must be versioned. The
compiler should emit one compact blob per module, appended to the module
artifact.

Engine ABI additions (queries, component registration, arenas, coroutine
scheduler, async assets, string return ownership) are listed in the
[ABI notes](memory-model.md#8-engine-abi-notes).

---

## 14. Implementation status

The compiler in this repository is written in Coral and is currently a
skeleton:

- `src/main.crl` is a hello-world harness, not the Cax compiler entry point.
- `src/common/lib.crl` contains a token vocabulary that predates this spec.
- `src/lexer/base.crl` is incomplete and is not reachable from the build.
- No parser, type checker, or code generator exists yet.

The build file `coral.crlb` builds `build/cax` as the compiler executable.
Until the lexer/parser land, `coralc build` only validates the Coral skeleton.

### Roadmap

1. Lexer + token vocabulary matching §2.
2. Parser + AST for §5–§6.
3. Name resolution, types, optionals, errors.
4. ECS type checking: components, queries, systems, structural commands.
5. Coroutine lowering.
6. Runtime and engine ABI.
7. Automatic allocation/escape optimization (v1).
8. Classes, shared data, cycle collection (v1+).

---

## 15. Decision log

These are the decisions this revision locks for v0. Change them deliberately,
not by drifting examples.

| Topic | Decision |
|---|---|
| Extension | `.cax` |
| Statements | Semicolon-terminated; newlines are whitespace; loop statements are self-delimiting |
| Block values | Final expression without `;` is the value; a trailing `;` makes the block `void` |
| Fields/variants | Comma-separated |
| Conditional patterns | `switch` and `if`/`else` are expressions; no `match` |
| String interpolation | `{expr}` full expressions; nested strings; `{{`/`}}` and `\{`/`\}`; no format specifiers or `#{...}` |
| Imports | `import`, dot paths, quoted local paths, `as`, `{...}` |
| Functions | `fn f(params) Ret`; methods in type body |
| Mutation | `let`/`var` + inferred mutating methods; no `inout` |
| Arrays | `T[]` dynamic; `T[N]` fixed |
| Strings | Immutable COW `str`; plain literals interned, interpolated literals managed |
| Optionals | `T?`, `null`, `??`, `?.`, flow narrowing |
| Errors | `!T`, prefix `try`, `catch |err|`, `error(str)` |
| Systems | Zero user parameters; `stage`/`enabled` attributes |
| Entry | Engine-called exported functions; `onLoad` is the load hook |
| ECS writes | Query refs immediate; structural commands deferred |
| Coroutines | `yield`, `start`, `yield child()` |
| Memory v0 | Values + COW managed values + heap/coroutine arenas |
| Classes/shared/GC | v1 |

### Open questions

1. Should system parameters be injected from resources, or remain zero-arg?
2. Should `@system` support explicit ordering (`after`/`before`) in v0 or later?
3. Should `str` support byte indexing, code-point indexing, or both?
4. How should `@handler` payloads be typed?
5. Do we need a postfix error-propagation operator for fluency, given `try`
   already works?
6. When classes arrive, do we keep `struct` value semantics exactly as-is and
   add `class` as a separate reference type, or introduce a single type with an
   allocation annotation?
7. Is hot reload a hard requirement? If so, module initialization and resource
   lifetime must be redesigned.

---

## 16. Archived material

The old design document is preserved at
[`docs/archive/lang-chat-notes.md`](archive/lang-chat-notes.md), along with
the stale `math.mu` and `component.gs` samples at
[`docs/archive/`](archive/). They are historical context, not specification.
