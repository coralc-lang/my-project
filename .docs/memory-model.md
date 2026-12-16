# Cax memory model and smart allocator

Status: draft v0.1. This document defines where Cax values live, how managed
values are copied and released, what the smart allocator is allowed to infer,
and how hidden raw-mode engine bindings bypass automatic allocation.

Companion documents: [`lang.md`](lang.md), [`semantics.md`](semantics.md),
[`grammar.md`](grammar.md), and [`parser.md`](parser.md).

---

## 1. Goals

Cax is a scripting language for a game engine. Its memory model must be:

- **deterministic** enough for frame-based gameplay,
- **predictable** enough that a gameplay programmer can reason about copies,
- **fast** for small values and ECS components,
- **simple** at the language surface,
- **isolated** from manual memory management except in trusted engine bindings.

The design is value-first:

- small, flat data is inline and copies by value,
- strings and dynamic arrays are managed copy-on-write handles,
- ECS component storage is owned by the world, not by local variables,
- coroutine suspension state uses a coroutine arena,
- escaping values use the engine heap,
- raw pointers exist only in `#![raw]` engine-binding files.

There is no tracing GC, no general reference type, and no user-visible pointer
type in normal Cax code.

---

## 2. Value categories

| Category | Examples | Copy behavior | Storage |
|---|---|---|---|
| Inline value | primitives, structs, enums, fixed arrays, handles | bitwise/field copy | stack, inline in structs, ECS storage |
| Managed value | `str`, `T[]`, closures, coroutine state | handle copy; COW or refcount | heap, coroutine arena, static |
| Component value | `@component struct` | copied by `get`/query collect | ECS archetype storage |
| Engine handle | `Entity`, `Texture`, `Mesh`, ... | handle copy | engine-owned |
| Raw value | `*T`, `*const T` | pointer copy | raw mode only, manual |

### 2.1 Inline values

These are copied directly:

- primitives,
- structs and enums,
- fixed arrays `T[N]`,
- `Entity` and other engine handles (the handle bits, not the resource).

Inline values do not allocate. A struct containing only inline values is itself
inline. A fixed array of inline values is inline. Recursive inline layouts are
compile errors.

### 2.2 Managed values

These have a visible handle and backing storage:

- `str`,
- `T[]`,
- closures,
- coroutine state (internal, not a user-visible value).

A managed handle is a small record containing a pointer/tag and metadata. A
copy increments a reference count (or shares an immutable interned string). A
mutation of a shared mutable value detaches first (copy-on-write). A drop
decrements the count and frees storage when it reaches zero.

### 2.3 Component storage

Components are not owned by script locals. `e.get(T)` copies a component value
out of archetype storage. Query bindings are references into that storage. A
component value held in a local is an ordinary inline value, not a live ECS
reference.

A component may contain inline values only, including fixed arrays. It may not
contain managed handles (`str`, `T[]`, closures). This keeps archetype rows
relocatable and reflection-friendly.

### 2.4 Engine handles

Engine handles are opaque values. They may refer to engine-owned resources with
their own lifetime policy. The Cax runtime does not refcount or free the
underlying resource; it only copies/drops the handle according to the engine
binding contract. A handle may be used after the resource is destroyed unless
the binding validates it; bindings should expose `is_valid()` or use
generation-checked handles.

---

## 3. Allocation contexts

Cax has three allocation contexts: static storage, the coroutine arena, and the engine heap.

| Context | Created | Freed | Typical use |
|---|---|---|---|
| Static | compile time | process exit | plain string literals, module metadata |
| Coroutine arena | `start` | coroutine completion/trap | locals live across `yield` |
| Engine heap | on demand | last managed reference | module globals, escaped values |

### 3.1 Static storage

- String literals with no interpolation are interned. Interpolated literals are
  built into managed storage at runtime.
- Component/system metadata is static.
- Static managed values have a sentinel refcount and are never freed by script
  code.

### 3.2 Coroutine arena

- A started coroutine owns an arena for locals that live across suspension.
- Values that do not cross a `yield` may remain in the coroutine's stack frame.
- The arena is released when the coroutine completes or traps.
- A parent waiting on a child keeps its own arena alive. The child's arena is
  independent.
- Engine handles captured across a yield are copied handles; they do not keep
  the underlying engine resource alive.

### 3.3 Engine heap

The heap is the default destination for managed values that are not isolated to
a coroutine:

- module globals and globals' nested managed values,
- values returned from functions,
- closures stored beyond their defining scope,
- query results that escape a system or coroutine,
- any managed value that escapes a coroutine arena.

The heap is reference-counted. There is no tracing GC in v0.

---

## 4. Managed value representation

A typical managed header:

```text
ManagedHeader {
    refcount: usize,        // or immutable sentinel for literals
    capacity: usize,        // T[] only
    len: usize,             // T[] only, or str byte length
    kind: AllocKind,        // static, heap, coroutine
    drop_fn: ?fn(*u8),
}
```

The exact layout is an implementation detail, but the runtime must be able to:

- increment/decrement a reference count,
- distinguish static/interned storage from owned storage,
- detach a shared mutable value,
- run element drops for `T[]` elements that are managed,
- release the backing allocation through the correct arena.

### 4.1 Strings

- `str` is immutable.
- Literals with no interpolation use static interned storage.
- Interpolated literals produce one managed string through a builder, allocated
  in the current context (heap or coroutine arena). Text parts do not allocate.
- Concatenation produces a new string.
- There is no in-place string mutation, so `str` never needs detach.
- A `str` value may be a shared handle; copying is cheap.
- Byte indexing is bounds-checked.

### 4.2 Dynamic arrays

- `T[]` is a growable buffer with length and capacity.
- Copying a `T[]` copies the handle and increments the refcount.
- Mutating a `T[]` when the refcount is greater than one clones the buffer
  first (copy-on-write detach).
- Mutating a unique buffer writes in place.
- Cloning a buffer copies each element. If `T` contains managed values, their
  handles are copied; they are not deep-cloned unless the operation is an
  explicit deep copy.
- `push`, `pop`, `insert`, `remove`, `clear`, `truncate`, and index assignment
  go through the same detach path.

### 4.3 Fixed arrays and structs

- `T[N]` and structs are inline. Copying them copies their fields.
- A struct containing a managed field is still an inline value: copying the
  struct copies the managed handle and increments the underlying refcount.
- Such a struct cannot be stored in a component.

### 4.4 Closures

- A closure value contains a function pointer plus a captured environment.
- Captures are copied by value at closure creation.
- The environment is immutable; a closure cannot mutate its captures.
- The environment is managed storage and lives on the heap in v0.
- Closures cannot contain `yield` or `start` in v0, so their environments do
  not need coroutine suspension support.

### 4.5 Cycles

Managed values are acyclic in v0:

- there are no classes or general references,
- closures capture by value and cannot capture themselves,
- dynamic arrays and structs can only contain handles to values that already
  exist; creating a cycle would require a mutable self-reference,
- engine handles are opaque engine-owned values, not Cax managed values.

Therefore reference counting is sufficient; no cycle collector is required in
v0. If classes or mutable shared references are added, the memory model must
gain either a cycle collector or a borrow/ownership system.

---

## 5. Copy, detach, and drop

### 5.1 Copy

```cax
let a: i32[] = [1, 2, 3];
let b = a;         // copy handle; refcount = 2
```

### 5.2 Detach on write

```cax
b.push(4);         // b refcount > 1: clone [1,2,3], then append
                   // a still sees [1,2,3]
```

The detach allocation uses the current allocation context. In v0 that is the
heap or a coroutine arena. A unique heap array grows in place.

### 5.3 Drop

- Inline values drop trivially, except managed fields inside structs/fixed
  arrays, which drop their handles.
- Managed values decrement their refcount at scope exit and at container
  element removal.
- Dropping a value allocated in a coroutine arena does not free storage
  individually; the arena reset frees it. The refcount/drop logic must not
  double-free.
- Dropping the last heap reference calls the destructor and frees the backing
  storage.
- Drop order is reverse declaration order within a scope.
- Module globals live until process exit.

### 5.4 No finalizers

There are no user-defined finalizers, destructors, or `Drop` traits in v0.
Engine resource cleanup must be explicit or handled by the engine handle's
lifetime contract.

---

## 6. Smart allocator

The smart allocator is a compiler pass that assigns managed values to an
allocation context and inserts copy operations. It runs after type
checking, ECS validation, and coroutine lowering.

### 6.1 Inputs

- HIR with resolved types and call graph.
- Function kind: normal, system, handler, onLoad entry, coroutine, raw.
- Scope structure: blocks, loops, `yield` points.
- Escape facts from assignments, returns, calls, captures, and `start`.
- Query/ECS operations that copy or store components.
- Raw mode: the whole pass is skipped for raw files.

### 6.2 Allocation kinds

```text
AllocKind =
    Inline
  | Static
  | Coroutine(id)
  | Heap
  | Unknown
```

### 6.3 Escape analysis

A managed value **escapes** a context if it can outlive that context. Sources:

- returned from the current function,
- stored into a module global,
- stored into a field reachable from a longer-lived root,
- captured by a closure that escapes,
- passed as an argument to a function whose parameter escapes,
- passed to `start` (the coroutine outlives the caller),
- stored into an engine resource through an API that retains it,
- assigned to a variable declared in an outer scope.

The analysis builds constraints:

```text
value -> destination
destination lifetime >= value lifetime
```

It propagates escape facts through the call graph using function summaries:

```text
fn summary:
    param_escapes: [bool]
    return_escapes: bool
    allocates: bool
```

Recursion and mutual recursion use a fixed point. A conservative summary is
always safe: if analysis is unsure, allocate on the heap.

### 6.4 Placement rules

1. Inline values never allocate.
2. Plain string literals are static; interpolated literals are managed values.
3. A managed value created in a yielding function and live across `yield`
   belongs to the coroutine arena.
4. A managed value that escapes goes to the heap. The compiler copies it out of
   the coroutine arena when necessary.
5. A non-escaping managed value in a non-yielding function also uses the heap
   in v0. A future compiler may keep it frame-local.
6. When in doubt, use the heap. Correctness beats cleverness.

### 6.5 Inserted operations

The pass may insert:

- heap copies when a coroutine-arena value escapes,
- refcount increments for copies,
- detach calls before mutation,
- coroutine arena enter/leave,
- drop calls at scope exits and element removals,
- deep-copy helpers for arrays of managed values,
- diagnostics when a value cannot be placed safely.

The pass must not change observable evaluation order. Inserted drops happen
after the last use in the scope; inserted heap copies happen at the escape
point.

### 6.6 v0 scope

v0 implements:

- stack/inline values,
- heap COW for `str` and `T[]`,
- coroutine arenas,
- automatic heap copies when coroutine-local values escape,
- conservative placement when analysis is unsure.

v0 does not implement:

- user-facing arena blocks or lifetime syntax,
- automatic frame-local allocation optimization,
- whole-program escape optimization,
- Perceus drop/reuse,
- cross-thread allocation,
- user-defined allocators.

---

## 7. Raw mode and engine bindings

Raw mode is the escape hatch for engine libraries. It is deliberately hidden
and deliberately unsafe.

### 7.1 File attribute

```cax
#![raw]

// engine binding code
```

- `#![raw]` must be the first item in the file.
- The file must be under a raw allowlist root in the build configuration.
- Raw mode is not inherited by importers.
- A normal module cannot parse or name raw types.
- The attribute is hidden from normal language documentation and tooling
  completion.

### 7.2 What raw mode enables

- `*T` and `*const T` types,
- unary `&` (address-of),
- unary `*` (dereference),
- pointer arithmetic,
- pointer/integer pointer casts,
- `extern fn` declarations,
- explicit engine allocation and memory APIs.

Raw mode does **not** disable:

- bounds checks on safe arrays/strings,
- type checking,
- query overlap checks in safe code,
- normal error/optional semantics.

### 7.3 What raw mode disables

The automatic allocation pass is skipped for the raw file:

- no automatic placement optimization on escape,
- no automatic arena selection for managed values,
- no implicit copying to satisfy a longer-lived destination.

The raw author must use explicit allocation. Managed values in
raw code are still subject to runtime COW/refcount behavior, but the compiler
will not silently move their backing storage to a different arena.

### 7.4 Safety contract

Raw pointers are:

- nullable,
- unchecked,
- unowned,
- not lifetime-checked,
- not alias-checked,
- not automatically aligned or bounds-checked.

The binding author is responsible for:

- validity and lifetime,
- alignment,
- aliasing,
- initialization,
- thread affinity (if the engine ever supports threads),
- converting raw data into safe values only after validation.

Raw files should be small, reviewed, and isolated. Prefer a safe wrapper:

```cax
#![raw]

extern fn engine_texture_load(
    path: *const u8,
    path_len: usize,
    out: *mut Texture
) bool;

pub fn load_texture(path: str) Texture? {
    // validate path, call the extern binding, return an opaque handle
}
```

Normal modules see only `load_texture`, never `*const u8` or `*mut Texture`.

### 7.5 Public boundary rules

- A raw module's `pub fn` and `pub struct` API must not expose raw pointer
  types.
- `pub extern fn` declarations may use raw pointers; they are C ABI entry
  points, not normal Cax-callable functions.
- Raw types cannot appear in component fields, system signatures, onLoad
  signatures, or handler signatures.
- A safe wrapper may construct an opaque engine handle from raw data only
  through an engine API that validates ownership.

### 7.6 Explicit allocation API

Normal Cax code never calls an allocator directly. Raw bindings may use a small
engine-provided memory API, for example:

```text
mem.alloc(size: usize, align: usize) *u8
mem.alloc_zeroed(size: usize, align: usize) *u8
mem.realloc(ptr: *u8, old_size: usize, new_size: usize, align: usize) *u8
mem.free(ptr: *u8, size: usize, align: usize)
mem.copy(dst: *u8, src: *const u8, len: usize)
mem.set(dst: *u8, byte: u8, len: usize)
```

The exact names and signatures belong to the engine ABI. The important point is
that raw mode has no implicit allocator: every allocation is an explicit call
with an explicit lifetime.

A raw binding that needs Cax-managed storage should return a safe handle or a
safe `str`/array constructed through a validating runtime helper. It should not
hand raw buffers to normal Cax code.

### 7.7 Why a file attribute?

A file attribute is better than a per-function `unsafe` block here because:

- the parser must know before parsing a type whether `*T` is legal,
- the allocator pass needs a whole-file trust boundary,
- engine bindings are audited as files, not scattered expressions,
- normal code cannot accidentally opt in,
- the build system can allowlist exact files or directories.

The attribute is hidden: it is for the standard library/engine binding authors,
not gameplay code.

---

## 8. Engine ABI notes

The compiler emits metadata and calls engine entry points. This section records
what the runtime must provide; it is not a stable C ABI yet.

### 8.1 Components

- Stable component ID per module/type.
- Size, alignment, field offsets, field types.
- Enum layout and optional layout.
- Fixed arrays inline; no `str`/`T[]`/closures inside.
- Component registration on module init.
- Archetype/migration support for add/remove.
- Change tick per component.

### 8.2 Systems and engine entry

- System registration: name, stage, enabled, function pointer.
- Engine entry (`onLoad`) export: name, function pointer, order.
- Handler registration: event name, function pointer.
- Module init order and registration order are deterministic.
- A system or engine-entry call boundary catches traps and reports them.

### 8.3 Queries

- Query descriptor: required components, excluded components, changed-since
  filter.
- Stable iteration protocol that keeps archetype storage alive during the loop.
- Command buffer for spawn/despawn/set/remove.
- Flush point after each system or coroutine resume.
- Change tracking on write.

### 8.4 Coroutines

- Coroutine object with state, arena, start order, wake time, and child link.
- Scheduler pass once per frame after update systems.
- Suspension kinds: next frame, timer, condition, child.
- Trap propagation to waiting parent.
- Deterministic release of coroutine arenas.

### 8.5 Strings and memory

- Interned literal table for strings with no interpolation.
- String-builder support for interpolated literals; the final result is one
  managed allocation in the current context.
- COW string/array helpers with refcounts.
- Allocation context hooks (static, coroutine, heap).
- Bounds-checked indexing helpers.
- Trap/report hooks for allocation failure and memory faults.

### 8.6 Raw bindings

- Explicit allocator entry points.
- C ABI calling convention for `extern fn`.
- Opaque handle construction/validation.
- Debug checks for raw pointer misuse where cheap.
- No automatic managed-value bridging across the raw boundary.

### 8.7 Async assets

Not in v0. Future async asset loading should be built on coroutines and
explicitly owned asset handles, not on hidden GC or callbacks that capture
managed values indefinitely.

---

## 9. What not to do

These are tempting but deliberately excluded from v0:

| Idea | Why not | Alternative |
|---|---|---|
| Tracing GC | Frame hitches, nondeterminism, engine integration pain | COW + arenas + refcount |
| RC for everything | Cycles, atomic overhead, hidden costs | Inline values + explicit managed handles |
| Cycle collector | Complexity; no class references yet | Defer with classes |
| Perceus | Aggressive but hard to debug; needs ownership | Study for v1 |
| Automatic borrow checker | Big compiler project; user DID not ask for Rust | Query disjointness + values |
| Automatic frame-local allocation | Unsafe if analysis is wrong; hard diagnostics | Heap until the optimization is proven |
| Hidden escape copies everywhere | Hides allocation and can retain memory | Copy only at explicit safe boundaries |
| Finalizers | Nondeterministic cleanup; engine lifecycle mismatch | Explicit handles/cleanup |
| User-defined allocators | ABI and safety surface | Engine allocator; raw bindings |
| Shared managed values across threads | Data races and atomic cost | No threads in v0 |
| Raw pointers in normal code | Memory safety and optimizer assumptions | Hidden `#![raw]` files |
| Reusing component memory for managed values | Relocation and reflection problems | Inline-only components |

---

## 10. Testing plan

The memory model needs tests that are easy to reason about:

- copy a string/array and mutate one side; assert COW isolation,
- drop order and refcount release,
- escaping coroutine-local values are copied to the heap,
- coroutine locals across yield and arena release,
- array of strings detach/drop,
- fixed array of managed handles in a struct,
- query collect copies and `e.set` write-back,
- nested query rejection,
- allocation failure trap,
- raw pointer debug checks and extern call smoke tests,
- raw file outside allowlist rejection,
- raw type leaking into a safe public signature rejection,
- module global initialization order,
- component layout rejects `str`/`T[]`/closures but accepts `T[N]`.

Where possible, tests should assert both behavior and allocation counters
(allocations, frees, escape copies, detaches). Allocation counters are the easiest
way to catch a "smart" allocator that is silently wrong.

---

## 11. Open questions

1. Should a future compiler infer frame-local allocation for non-escaping
   temporaries, or keep all managed values on the heap?
2. Should raw mode expose a typed allocator, or only byte-based `mem.*` calls?
3. How should component change ticks interact with deferred `e.set` commands?
4. Do we need a `deep_copy` builtin?
5. What is the ABI for returning `str` from an `extern fn`?
6. Should coroutine arenas be pooled and reused, or allocated per coroutine?
