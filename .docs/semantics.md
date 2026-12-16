# Cax semantics

Status: draft v0.1. This document defines what a valid Cax program means. It is
the companion to [`lang.md`](lang.md), [`grammar.md`](grammar.md),
[`parser.md`](parser.md), and [`memory-model.md`](memory-model.md).

The parser decides whether the source has the right shape. Semantics decides
whether that shape is legal and what happens when it runs. Keeping these
separate is important: most "weird parser bugs" are really unresolved semantic
questions.

---

## 0. Compilation pipeline

```text
source
  -> lex
  -> parse
  -> name resolution
  -> type checking
  -> ECS validation
  -> coroutine lowering
  -> allocation analysis
  -> code generation
```

Every stage may report diagnostics. A compilation unit is accepted only if all
stages succeed. The allocation stage is described in
[`memory-model.md`](memory-model.md); raw-mode files skip that stage.

Semantic analysis works on an HIR, not the raw AST. HIR nodes carry resolved
names, types, mutability facts, and source spans. Query and coroutine rewrites
are explicit HIR nodes; they are not hidden inside code generation.

---

## 1. Names and scopes

### 1.1 Modules

- A file is a module. Its path is its import identity.
- A module may be compiled as part of a crate/root set.
- Imports are declared at the top of the module.
- Imported modules are initialized before the importing module.
- Module globals are initialized once, in source order, after all imported
  modules are initialized.
- A module initializer may call functions, but it may not read a global that
  has not been initialized yet.
- Import cycles are errors in v0. They make initialization order and raw-mode
  allowlisting hard to reason about.

### 1.2 Visibility

- Top-level declarations are private unless marked `pub`.
- Struct fields are always public to code that can name the struct. There is no
  field-level visibility in v0.
- Methods are public if the struct is visible. There is no private method.
- `self` is only available inside a method and is not a module name.

### 1.3 Prelude

A small prelude is always in scope:

```text
bool char str void i8 i16 i32 i64 isize u8 u16 u32 u64 usize f32 f64
fn let var if else switch while loop for in return break continue
try catch error null true false start yield
Entity log math time input camera dialog assets world frame
```

The prelude may grow, but it should stay small. Names in the prelude can be
shadowed by local bindings and explicit imports.

### 1.4 Local scopes

- A block introduces a scope.
- Locals are visible after their declaration, not before it.
- Shadowing an outer local is allowed.
- Duplicate names in the same scope are errors.
- `return`, `break`, `continue`, and `yield` affect the nearest applicable
  construct, not a named label. Labeled loops are not in v0.
- A closure captures by value. Captures are visible inside the closure body but
  the closure cannot mutate the original binding through the capture.

### 1.5 Resolution order

For a name used in an expression:

1. local bindings in enclosing scopes, innermost first,
2. parameters and `self`,
3. query bindings,
4. imported names,
5. module-level declarations,
6. prelude.

If two imports introduce the same name, the module must alias one of them. It
is an error to silently prefer one import over another.

---

## 2. Types

### 2.1 Primitive types

| Type | Meaning |
|---|---|
| `bool` | `true` or `false` |
| `i8/i16/i32/i64/isize` | signed two's-complement integers |
| `u8/u16/u32/u64/usize` | unsigned integers |
| `f32/f64` | IEEE-754 binary32/binary64 floats |
| `char` | one Unicode scalar value |
| `str` | immutable UTF-8 string (copy-on-write storage) |
| `void` | no value; valid only as a return type |

No implicit numeric conversions exist between variables. Numeric literals are
polymorphic: an integer literal takes the expected integer type, otherwise
`i32`; a float literal takes the expected float type, otherwise `f64`.

Integer overflow traps in debug builds and wraps in release builds. This is a
deliberate scripting tradeoff; use explicit checked arithmetic when the engine
needs deterministic failure.

### 2.2 Strings

`str` is an immutable, copy-on-write UTF-8 string.

- Plain string literals are interned for the life of the process. Literals with
  interpolation are built at runtime and produce a managed string.
- `s.length` is a byte length.
- `s[i]` is a byte as `u8`; it is bounds-checked.
- Concatenation and interpolation allocate managed storage on the heap or in
  the current coroutine arena.
- Strings are never mutated in place. Operations that appear to modify a string
  produce a new string.

Byte indexing is intentional: UTF-8 code-point iteration is a library concern,
not a primitive. A future revision may add `s.chars()`; it must not silently
change `s[i]`.

#### 2.2.1 Interpolation and display

A `StringLit` with `Expr` parts is checked as follows:

- Each interpolation expression is type-checked as an ordinary expression.
- Its type must be displayable: `bool`, an integer type, a float type, `char`,
  `str`, an enum with displayable payloads, an engine handle, or an optional of
  a displayable type.
- Structs, arrays, closures, function values, `void`, and `!T` are not
  displayable. `!T` must be unwrapped with `try` or handled with `catch` first.
- The display rules and exact spellings are in
  [`lang.md`](lang.md#11-strings-formatting-and-conversion). `str(expr)` uses
  the same rules, so interpolation and explicit conversion cannot drift.
- An enum payload variant is displayable only when every payload type is
  displayable. Unit variants display as their name.
- An optional displays as `null` or its contained value.
- A user struct needs an explicit method returning `str`, for example
  `enemy.describe()`.

Interpolation is lowered at compile time to a string builder fed by text parts
and `str(expr)` calls:

```text
"hp: {hp}/{max}"
→ builder.push("hp: "); builder.push(str(hp));
  builder.push("/"); builder.push(str(max)); builder.finish()
```

Consequences:

- There is no runtime format string and no runtime format parser.
- `{0}` is the integer expression `0`; `expr:spec`, width, precision, and
  alignment are not format syntax.
- Expressions are evaluated once, left to right, before or during the builder
  calls. Text parts are compile-time constants.
- A literal with no `Expr` parts is interned. A literal with any `Expr` part
  produces one managed `str` in the current allocation context.
- A non-displayable type is a compile-time error at the expression span, not a
  trap and not a runtime formatting error.

Interpolation is forbidden in import paths and attribute string arguments;
those are plain string literals.

### 2.3 Arrays

- `T[]` is a dynamic array. It is a copy-on-write managed value.
- `T[N]` is a fixed array. It is an inline value; assignment copies all `N`
  elements.
- Array literals are written `[a, b, c]`.
- An empty array literal needs an expected type: `var xs: i32[] = []`.
- Fixed array lengths must be positive integer literals. `T[0]` is not allowed
  in v0.
- Indexing is bounds-checked and produces `T`. Assignment to an index requires
  a mutable place.
- `T[N]` does not implicitly convert to `T[]`. Copy explicitly through a
  constructor or an API that accepts a fixed array.

VLA-style lengths and runtime-sized fixed arrays are not in v0.

### 2.4 Optionals

`T?` is either a `T` or `null`.

- `null` is only valid where an optional type is expected.
- `T` coerces to `T?`; `T?` never coerces back to `T` implicitly.
- `??` returns the left value if non-null, otherwise the right value.
- `?.` short-circuits: if the receiver is null, the whole chain is null.
- `e.get(T)` returns `T?`.

Narrowing rules are in §5.

### 2.5 Error unions

`!T` is either a `T` or an `Error`.

- `error(message: str)` produces an `Error`.
- `try expr` requires `expr: !T` and a current function returning `!U`.
  On success it produces `T`; on failure it returns the error immediately.
- `expr catch |err| handler` handles the error. The whole expression has the
  success type of `expr`; the handler must produce that type or diverge.
- `Error` has a public `message: str`.
- There is no postfix `?` operator.
- An uncaught error traps the system, engine entry function, or coroutine
  boundary that caused it.

### 2.6 Structs, enums, and handles

- A `struct` is a value type with named fields and methods.
- An `enum` is a tagged union with optional payload fields.
- An `@component struct` is a struct with ECS layout restrictions.
- Engine handles are opaque values. Copying a handle copies the handle, not
  the engine resource.
- There are no generics, traits, inheritance, operator overloading, or method
  overloading in v0.
- Tuples are not first-class types. Tuple syntax exists only in `for`
  destructuring of query rows.

Struct construction:

```cax
let v = Vec3 { x: 0.0, y: 0.0, z: 0.0 };
let hp = Health { };
```

- Omitted fields use their defaults.
- A field without a default must be supplied.
- Unknown and duplicate fields are errors.
- Defaults are evaluated at the construction site, left to right.
- A default cannot refer to another field of the same struct.

### 2.7 Function types

```cax
fn(i32) i32
fn(Vec3, f32) void
```

Named functions and closures share function types. Functions are values and can
be stored, passed, and returned. Closures capture by value and have no explicit
environment type.

### 2.8 Query row types

A query row is an internal composite of an `Entity` plus references to the
listed components. It is not a first-class type. Rows can only appear in:

- `for` destructuring of a query,
- `for` destructuring of `query(...).collect()`.

A collected row contains copies, not references. The row type cannot be named,
stored in a variable, or passed to a function.

---

## 3. Places and mutation

A **place** is a location that can be assigned to:

- a local or global binding,
- a field path rooted at a place,
- an index rooted at a place,
- a query binding,
- a `self` receiver.

Only mutable places can be assigned or passed to mutating methods.

- `let` bindings are immutable places.
- `var` bindings are mutable places.
- A field is mutable if its root place is mutable.
- An index is mutable if its root place is mutable.
- Query bindings are mutable places into ECS storage.
- A `self` receiver is mutable only when the method is mutating and the caller's
  receiver place is mutable.

```cax
var hp = Health { current: 100.0 };
hp.damage(10.0);              // ok

let copy = hp;
copy.damage(10.0);            // error: copy is let

e.get(Health).heal(5.0);      // error: temporary is not a place
```

### 3.1 Method receiver inference

A method is **mutating** if its body assigns to a field of `self`, calls a
mutating method on `self` or on one of its fields, or passes `self` to a
mutating method.

Inference is a fixed point over the call graph:

1. Seed every method that directly writes `self`.
2. Mark callers that invoke a mutating method on their receiver.
3. Repeat until stable.
4. Cycles are allowed; if any method in a cycle mutates, the whole cycle is
   mutating.

A mutating method requires a mutable receiver place. Non-mutating methods may
be called on anything, including temporaries.

### 3.2 Copying

- Primitives, structs, enums, fixed arrays, and handles copy by value.
- `str` and `T[]` copy as managed handles; storage is shared until mutation.
- Passing an argument copies it, except `self`, which is an implicit reference.
- There are no explicit reference types in normal Cax code.

### 3.3 `e.get` versus query bindings

- `e.get(T)` copies the component out. Mutate the copy and write it back with
  `e.set(copy)`.
- A query binding is a reference into ECS storage. Field writes and mutating
  methods apply immediately.
- A component value obtained from `e.get` is not linked to storage.

---

## 4. Name and type checking of declarations

### 4.1 Functions

- Parameters are `name: Type`.
- The return type is required unless it is `void`.
- Function bodies must return a value on every reachable path when the return
  type is not `void`.
- `return` with no value is only valid in a `void` function.
- Statements are semicolon-terminated.
- A final expression without `;` defines the block's value.
- `return expr;` and tail expressions must match the declared return type.
- `if`/`else` and `switch` are expressions. In statement position they end with
  `;`; as a block tail they omit `;`.
- Recursive functions are allowed.
- Functions may be `@system` or `@handler`; those attributes add restrictions
  described in §8. The engine calls exported entry functions by name, including
  the `onLoad` load hook.

### 4.2 Structs

- Field and method names share one namespace.
- Fields are declared before methods in the source, but methods may be declared
  in any order relative to each other.
- A struct may not contain itself by value, directly or through a fixed array
  or another value struct. This is a layout cycle error.
- A struct may contain an engine handle that refers to it; handles are opaque.

### 4.3 Enums

- Variants are named.
- Payload fields are named and typed.
- Payload fields are positional in construction and patterns:
  `Color.Rgb(r, g, b)`.
- Variant names must be unique within the enum.
- Enum values are values and copy like structs.

### 4.4 Globals

- Module globals are `let` or `var`.
- Initializers are evaluated once during module initialization.
- A global initializer cannot read a later global from the same module.
- Globals may be `pub`.
- Component-like values stored in globals are ordinary values, not ECS
  components.

### 4.5 Closures

- Closure parameters may have explicit types. Missing parameter types are
  inferred from the expected function type when available; otherwise it is an
  error.
- A closure captures the values of referenced locals at creation time.
- A closure cannot mutate its captures.
- A closure cannot contain `yield` or `start` in v0. Coroutine bodies must be
  named functions.
- A closure that escapes its defining scope is a managed value and is handled
  by the allocator.

---

## 5. Optionals and narrowing

Narrowing applies to **stable local bindings**:

```cax
let p = find_player(id);
if (p != null) {
    log.info(p.name);     // p is Player here
};
```

Rules:

- A local `let` or `var` is stable if it is not reassigned anywhere in the
  function after the check. `var` bindings can still narrow if the compiler can
  prove no assignment is reachable before the use.
- Narrowing is invalidated by any assignment to the binding.
- Fields, indexes, and query bindings do not narrow in v0. Copy to a local
  first.
- `&&` and `||` propagate narrowing through their right operand.
- `??` can supply a fallback, a `return`, a `break`, or a `continue`.
- `p?.field` produces an optional; the chain short-circuits at the first null.
- Interpolating an optional prints `null` or the contained value.

There is no implicit unwrap. This is deliberate: optionals represent missing
game data, not unchecked nulls.

---

## 6. Errors

Error handling is explicit:

```cax
fn setup_player(s: str) {
    let age = parse_age(s) catch |err| {
        log.error("setup failed: {err.message}");
        return;
    };
    log.info("player age = {age}");
}
```

- `try` is prefix and has lower precedence than arithmetic/calls.
- `catch` binds an `Error`. The binding is scoped to the handler.
- A handler may diverge with `return`, `break`, `continue`, or `error(...)`.
- `catch` does not catch traps. Traps are unrecoverable runtime failures.
- `!void` means "may fail, produces nothing".
- Systems, engine entry functions, and handlers must not let errors escape:
  either catch them or omit `!` from the signature. If an error does escape, the
  engine reports a trap and stops that boundary.
- An error from a child coroutine traps the parent when the parent is waiting
  on that child.

Error messages are free-form `str`; the engine prefixes them with the module,
function, and source span when reporting.

---

## 7. Switch

`switch` is the pattern-dispatch expression. `if`/`else` handle boolean conditions.

```cax
fn describe(c: Color) str {
    return switch c {
        Color.Red => "warm",
        Color.Blue => "cool",
        else => "mixed",
    };
}
```

Rules:

- The scrutinee is evaluated once.
- Arms are tested in order.
- `else` must be last and matches everything.
- Literal patterns are bool, integer, char, string, and `null`. Float patterns
  are rejected because NaN equality is a trap for readers.
- A plain identifier binds the scrutinee value.
- An enum path with a payload destructures that payload.
- There are no pattern guards and no tuple patterns in `switch`.
- All arms must produce the same type, or diverge.
- Exhaustiveness:
  - `bool`: `true` and `false`, or `else`.
  - `enum`: every variant, or `else`.
  - optional: `null` and `else`, or use `??`.
  - integer/string/char: `else` is required.
- An arm after `else` is a reachability error.
- Duplicate enum arms for the same variant are an error.
- Switch arms are expressions. A block arm uses its tail expression; statements
  inside a block arm are semicolon-terminated.
- Used as a statement, `switch` ends with `;`.

---

## 8. Attributes and engine registration

### 8.1 Attribute validation

| Attribute | Target | Arguments | Rules |
|---|---|---|---|
| `@component` | struct | none | Struct becomes an ECS component |
| `@system` | function | `stage`, `enabled` | Zero parameters, `void` return |
| `@handler` | function | event name | Zero parameters, `void` return |

- Unknown attributes are errors.
- Duplicate attributes are errors.
- `stage` must be one of `pre_update`, `update`, `post_update`, `render`.
- `enabled` must be a bool literal.
- The handler name must be a string literal.
- Attribute arguments are metadata. They must be compile-time constants.
- A system or handler cannot be mutating a `self` because it has no receiver.

### 8.2 Components

A component struct:

- must be a top-level struct,
- must have a fixed reflectable layout,
- may contain primitives, enums, plain structs, fixed arrays of allowed types,
  optionals of allowed types, `Entity`, and engine handles,
- must not contain `str`, dynamic arrays, closures, or function values,
- must not contain itself by value,
- may have methods and field defaults,
- may be empty (a tag component).

Dynamic arrays are excluded because they have a managed handle and cannot be
stored inline in an archetype. Fixed arrays are allowed because their layout is
known at compile time.

### 8.3 Systems and engine entry

- Systems take no parameters in v0. Data enters through ECS queries and module
  globals.
- Systems return `void`. A system that needs to report failure must catch its
  errors and log or trap deliberately.
- Systems execute in registration order within their stage.
- Stage order is `pre_update`, `update`, `post_update`, `render`.
- The engine calls `fn onLoad()` once after module initialization and before the
  first frame. It takes no parameters and returns `void`.
- Other engine lifecycle hooks are engine-defined and may be absent. Mu
  recognizes `onUpdate(dt: f32)`, `onEvent()`, and `onUnload()`; they follow
  the engine ABI rather than the zero-argument `@system` rules.
- `onLoad` and `@system` functions cannot contain `yield` and cannot be inferred
  as yielding.
- `@handler` payload typing is not defined in v0; handlers are zero-argument.
- Registration order across modules follows module initialization order, then
  source order within a module.

---

## 9. ECS semantics

### 9.1 Entities

- `Entity` is a value handle containing an index and a generation.
- `world.spawn()` returns an `Entity` immediately.
- `e.despawn()` destroys the entity.
- `e.is_alive()` checks the generation.
- `e.get(T) T?` copies the component value.
- `e.set(v: T)` copies a component value in or adds the component.
- `e.remove(T)` removes the component.
- Operations on a dead entity:
  - `get` returns `null`,
  - `set` and `remove` are no-ops with a debug warning,
  - `despawn` is a no-op.

Entity handles remain comparable and copyable after death; they do not become
dangling pointers.

### 9.2 Queries

```cax
for (e, pos, player) in query(Transform, Player) {
    pos.position = pos.position + vec3(0.0, 0.0, player.speed);
}
```

- Every component argument must be an `@component` type.
- The row binds `Entity` first, then components in argument order.
- Bindings are references. Field writes and mutating methods apply immediately.
- The number of bindings must equal the number of component arguments plus one.
- Duplicate component types in one query are errors.
- `.without(C, ...)` excludes entities with any listed component.
- `.without` types must be components and must not already be in the query.
- `.changed_since(tick)` keeps rows where at least one queried component was
  written at or after `tick`. Newly added components count as changed.
- `.count()` counts rows without exposing references.
- `.collect()` copies rows into an internal `Row[]`. Row values can only be
  destructured in a `for`; mutating a collected component does not write back.
  Use `e.set` to write a collected value back.
- Query iteration order is unspecified.
- Acquiring a query binding alone does not mark a component changed; writing a
  field or calling a mutating method does.
- Query bindings cannot be stored or returned. They are valid only for the
  current row.

### 9.3 Nested queries

Nested live query loops must have entirely disjoint component sets:

```cax
for (b, bpos, bullet) in query(Transform, Bullet) {
    for (e, hp) in query(Health).without(Bullet) {
        let epos = e.get(Transform) ?? continue;
        ...
    }
}
```

The outer query borrows `Transform` and `Bullet`. The inner query borrows
`Health`; it reads `Transform` through a copied `e.get` value. An inner query
that listed `Transform` or `Bullet` would be rejected even if it only read
them. This conservative rule keeps v0 alias-free without a general borrow
checker.

A loop over `query(...).collect()` is not a live query loop; collected rows are
values. Nested queries inside such a loop are checked against the other live
loops, not against the collected values.

### 9.4 Structural commands

`world.spawn()`, `e.despawn()`, `e.set(...)`, and `e.remove(...)` are structural
commands.

- Outside a query loop they apply immediately.
- Inside a query loop they are queued and applied after the current system or
  coroutine resume finishes.
- `e.get` observes committed component storage, not pending `e.set` commands.
- Direct query-binding writes are immediate.
- Spawned entities are not visible to the query that is currently iterating.
- `is_alive` remains true for an entity whose despawn is queued.
- If several commands touch the same component, they apply in FIFO order; the
  last write wins.
- A queued `e.set` copies its value at call time. Later direct writes through a
  query binding are not retroactively included; the queued command wins when it
  is flushed.

This rule keeps archetype storage stable while a query iterates and makes
structural changes deterministic.

### 9.5 Systems and queries

- A system may run any number of queries.
- A query's result is not cached between systems.
- Commands queued by a system are flushed at the end of that system.
- Systems cannot yield; long-running work belongs in a coroutine.
- Nested queries inside a system follow the same disjointness rule.

---

## 10. Coroutines

A coroutine is a named function that can suspend.

```cax
fn explode(e: Entity) {
    var t = 0.0;
    while (t < 1.0) {
        t = t + 0.05;
        yield;
    }
    e.despawn();
}
```

- `yield` suspends until the next scheduler pass.
- `yield wait(seconds)` suspends for a duration.
- `yield wait_until(condition)` suspends until the bool condition is true.
- `yield f(args)` runs `f` as a child coroutine and resumes the parent when the
  child finishes.
- `start f(args)` starts a detached coroutine.
- `wait` and `wait_until` are suspension constructors; they are only valid
  directly under `yield`.

### 10.1 Yielding inference

A function is **yielding** if it contains `yield`, or directly calls a yielding
function outside a `start`/`yield` context.

- Calling a yielding function normally is an error; use `start` or `yield`.
- `start f(args)` requires `f` to be yielding.
- `yield f(args)` makes the caller yielding.
- Systems, engine entry functions, and handlers cannot be yielding.
- Closures cannot contain `yield` or `start` in v0.

### 10.2 State and lifetime

- Locals that live across a `yield` are stored in the coroutine's arena.
- Managed values are copied normally; COW handles keep their storage alive.
- Entity handles are values and do not keep a despawned entity alive.
- When a coroutine completes or traps, its arena is released at the next safe
  point.
- Despawning an entity does not cancel coroutines that hold its handle. Check
  `e.is_alive()` or use a cancellation flag.

### 10.3 Scheduler

- The coroutine scheduler runs once per frame after the update-stage systems
  and before render.
- Newly started coroutines begin on the next scheduler pass.
- A coroutine runs until it yields, completes, or traps.
- Ready coroutines resume in start order.
- `wait(seconds)` uses frame delta; `wait(0.0)` resumes on the next pass.
- A child created by `yield f()` is scheduled like a new coroutine; the parent
  resumes after the child completes.
- If a child traps, the parent waiting on it traps too. The engine reports both
  spans.
- There are no priorities or cancellation APIs in v0.

---

## 11. Raw mode

Raw mode is a hidden, trusted implementation mode for engine bindings. It is
not part of normal user code.

- The first item in a file may be `#![raw]`.
- Raw files must be listed under an allowlisted bindings root in the build
  configuration. An imported raw file outside that set is an error.
- Raw mode is not inherited. Importing a raw module does not make the importer
  raw.
- Raw mode enables:
  - `*T` and `*const T` types,
  - unary `&` (address-of) and `*` (dereference),
  - pointer arithmetic,
  - pointer/integer pointer casts,
  - `extern fn` declarations.
- Raw mode disables the automatic allocation stage for that file.
  Managed values must use explicit allocation APIs or documented runtime
  operations. The compiler will not silently apply placement optimizations.
- Raw pointers are nullable, unchecked, and unowned. The binding author is
  responsible for validity, alignment, aliasing, and lifetime.
- Normal modules cannot name raw pointer types, use raw operators, or call
  `extern fn` directly.
- A raw module's normal `pub` API must use safe types only. `pub extern fn`
  declarations may use raw pointer types because they are C ABI entry points,
  not Cax-callable APIs.
- The compiler does not verify the safety contract. Raw modules are trusted
  code and should be small, reviewed, and isolated.

Pointers and manual allocation are specified further in
[`memory-model.md`](memory-model.md#7-raw-mode-and-engine-bindings).

---

## 12. Evaluation order

Evaluation is left-to-right and deterministic unless explicitly stated.

- Function callee, then arguments left-to-right.
- Binary operands left-to-right; `&&`, `||`, and `??` short-circuit.
- Assignment evaluates the right side before storing.
- Method receiver, then arguments.
- Array literal elements and struct literal fields are evaluated in source
  order.
- Interpolation expression parts are evaluated left-to-right and each is
  converted once with `str`; text parts are compile-time constants.
- `switch` evaluates its scrutinee once, then the selected arm.
- `let`/`var` evaluates the initializer before binding the name.
- Closures capture values when the closure expression is evaluated.
- Module initializers run in dependency order; globals within a module run in
  source order.
- System order is deterministic as described in §8.3.
- Query iteration order and `.collect()` row order are unspecified.
- Structural commands flush in FIFO order.
- Coroutine resume order is deterministic as described in §10.3.

---

## 13. Traps

A trap is an unrecoverable runtime failure. It is not catchable with `catch`.

| Condition | Behavior |
|---|---|
| Index out of bounds | Trap |
| Division by zero | Trap |
| Integer overflow in debug | Trap |
| Integer overflow in release | Wraps |
| Float-to-int NaN/out-of-range | Trap |
| Uncaught error at a boundary | Trap |
| Coroutine trap | Coroutine ends; waiting parent traps |
| Null/dangling raw pointer use | Undefined; debug checks may trap |
| Allocation failure | Trap |
| Dead entity `set`/`remove` | No-op plus debug warning |
| Dead entity `get` | `null` |

The engine catches traps at the system/engine-entry/coroutine boundary, reports
the module, function, and span, and keeps the engine running unless the failure
is in critical engine initialization code.

---

## 14. Compile-time diagnostics

At minimum, the compiler reports:

- unknown name,
- duplicate name in scope,
- private module member,
- import cycle,
- type mismatch,
- missing return,
- wrong number/type of arguments,
- unknown field or method,
- mutating a `let` or temporary,
- mutating method on an immutable receiver,
- optional used without narrowing,
- `try` outside an error-returning function,
- non-exhaustive `switch`,
- unreachable switch arm,
- interpolation of a non-displayable type,
- interpolation in an import path or attribute argument,
- invalid attribute target/argument,
- component layout violation,
- duplicate/overlapping query component,
- nested query overlap,
- `yield` in a non-yielding or forbidden context,
- raw syntax outside a raw file,
- raw file outside the allowlist,
- raw type in a safe public API,
- allocation failure in normal mode.

Every diagnostic should include a primary span and a short "what to change"
message. Secondary spans are used for related declarations.

---

## 15. Resolved contradictions

These were the biggest inconsistencies in the old chatbot design:

| Old problem | Resolution |
|---|---|
| `.gs`, `.mu`, and `.cax` examples mixed | `.cax` only; old files archived |
| `match` and `switch` both specified | `switch` only |
| `#{expr}` and `{expr}` interpolation | `{expr}` only |
| Interpolation as runtime printf-style formatting | compile-time lowering; no format specifiers |
| Nested strings in interpolation escaping their quotes | direct nested strings via the lexer mode stack |
| `[T]` fixed, `[T; N]` fixed, `Array<T>` mixed | `T[]` dynamic, `T[N]` fixed |
| `str` described as both value and reference | immutable COW value |
| `self` by reference but `let` mutation unclear | explicit place/mutability rules and receiver inference |
| Query refs and `e.get` treated as the same | refs are live; `get` copies |
| Nested queries allowed to overlap | disjoint component sets required |
| Structural changes during iteration undefined | FIFO command queue |
| `class`/`shared`/GC mixed into v0 | deferred to v1; v0 is value+COW+arenas |
| Implicit arena inference implied | Cut from v0; managed storage is heap/coroutine |
| Undefined `@system` parameters | zero-parameter systems in v0 |
| `@handler` payload typing undefined | zero-argument handlers in v0 |
| Raw pointers leaking into user code | hidden `#![raw]` engine bindings only |
| TokenKind and examples out of sync | spec is canonical; implementation TODO |
| Tuples assumed everywhere | not first-class; only `for` row destructuring |

---

## 16. Deliberately cut / too costly for v0

These are not impossible. They are deferred because they add semantic surface
area before the core language is usable.

| Feature | Why deferred | Workaround |
|---|---|---|
| Classes | Reference semantics, cycles, inheritance, GC/RC design | Structs + `Entity` handles |
| `shared` / threads | Data races, atomics, synchronization rules | Single-threaded systems/jobs |
| RC/GC/Perceus | Needs cycle collector or borrow analysis; memory model grows | COW + arenas + deterministic release |
| Automatic escape analysis | Complex and error-prone; needs whole-program facts | Heap until the optimization is proven; no surface syntax |
| Borrow checker / lifetimes | Large compiler investment; raw mode covers bindings | Value semantics + query disjointness |
| Generics/traits | Monomorphization/dictionary design; not needed for ECS | Concrete types; code duplication |
| Operator overloading | Resolution/ambiguity; readability | Named methods |
| Method overloading | Needs overload resolution | Distinct names |
| Default arguments / variadics | Call-site complexity; reflection metadata | Struct options |
| Labeled loops | Parser/flow complexity | Helper functions or flags |
| Pattern guards | Exhaustiveness complexity | Nested `if` in arm body |
| First-class tuples | Type system and ABI surface | Structs; `for` row destructuring |
| Postfix `?` | Ambiguity with `T?` | Prefix `try` |
| Hot reload | Module init/resource lifetime redesign | Restart; future feature |
| Async asset loading | Scheduler and ownership design | Coroutine polling wrapper |
| Reflection defaults/serialization | Metadata format and editor design | Component registration later |
| User-defined allocators | ABI and safety surface | Engine allocator; raw bindings |
| User-facing arena/lifetime syntax | Adds visible lifetime complexity before the core language works | Heap + COW + coroutine arenas |
| Multiple return values | Tuple/ABI surface | Struct return |
| Implicit numeric conversions | Silent precision/overflow bugs | Numeric constructor functions |
| Float switch patterns | NaN equality traps | `else` with comparisons |

If a feature is listed here, it must not appear in examples as if it already
works.

---

## 17. Open questions

1. Should system parameters be injected from resources, or remain zero-arg?
2. Should `@system` support explicit ordering (`after`/`before`) in v0?
3. Should `str` expose code-point iteration in the prelude, or stay byte-only?
4. How should `@handler` payloads be typed and validated?
5. Should `wait(0.0)` mean "next scheduler pass" or "immediately this pass"?
6. Do we need cancellation handles for coroutines tied to entities?
7. When classes arrive, should they be a separate reference type or an
   allocation annotation on a single type?
8. Is hot reload a hard requirement? If so, module initialization and resource
   lifetime must be redesigned.
