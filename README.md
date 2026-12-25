# Cax

Cax is a statically typed, ahead-of-time-compiled scripting language for the Mu
game engine. It is value-oriented, ECS-native, and designed to keep gameplay
code deterministic and predictable.

This repository currently contains the language design and a Coral-based
compiler skeleton. It does **not** yet contain a working Cax lexer, parser,
type checker, or runtime. The current `build/cax` binary is a Coral demo, not
the Cax compiler.

## Documents

- [`.docs/lang.md`](.docs/lang.md) — canonical v0 language specification
- [`.docs/grammar.md`](.docs/grammar.md) — EBNF grammar, precedence, and parsing traps
- [`.docs/lexer.md`](.docs/lexer.md) — lexer design, tokens, and full method API
- [`.docs/parser.md`](.docs/parser.md) — AST, parser design, and full method API
- [`.docs/semantics.md`](.docs/semantics.md) — static and dynamic semantics
- [`.docs/memory-model.md`](.docs/memory-model.md) — allocator, COW, arenas, raw bindings
- [`.docs/archive/`](.docs/archive/) — non-normative early design notes

The spec is canonical. The archive is kept for history and may contradict the
current design.

## Language in one screen

```cax
import engine.math.{Vec3, vec3};

@component
struct Health {
    current: f32 = 100.0,
    max: f32 = 100.0,
}

@system(stage = "post_update")
fn apply_damage() {
    for (e, health) in query(Health).without(Dead) {
        health.current = health.current - 1.0;
    }
}
```

Key decisions:

- `.cax` source files; semicolon-terminated statements and newline-insensitive parsing.
- `T[]` dynamic arrays, `T[N]` fixed arrays, literals `[...]`.
- Value semantics for structs, enums, fixed arrays, and handles.
- COW for `str` and `T[]`; coroutine arenas for suspension state.
- `if`/`else` and `switch` are expressions; `switch` replaces `match`.
- String interpolation `{expr}` is compile-time lowered with no runtime format
  specifiers; nested strings and expressions are supported.
- `@component`, `@system`, and `@handler` attributes.
- Engine-called DLL entry functions; `onLoad` is the load hook.
- Raw pointers and `extern fn` only in hidden `#![raw]` engine bindings.

## Layout

```text
docs/       language specification and implementation guides
examples/   current v0 syntax examples
examples/future/  deferred features (shared/classes/etc.)
src/        Coral compiler skeleton
tests/      test plan and future test suite
```

## Engine examples

- [`examples/lifecycle.cax`](examples/lifecycle.cax) — Mu lifecycle hooks,
  staged systems, and event handlers.
- [`examples/input_actions.cax`](examples/input_actions.cax) — rebindable named
  actions, axis pairs, and mouse buttons.
- [`examples/physics_character.cax`](examples/physics_character.cax) — spawn a
  character, apply movement and jumps, and probe the ground.
- [`examples/assets_handles.cax`](examples/assets_handles.cax) — fallible asset
  loading into an engine-handle component.
- [`examples/debug_draw.cax`](examples/debug_draw.cax) — render-stage debug
  grid, axes, and lines.
- [`examples/events_cvars.cax`](examples/events_cvars.cax) — cvars, events, and
  a toggle handler.

## Build

The Coral build file builds the current executable:

```sh
coralc build
```

That produces `build/cax`, which is currently a hello-world demo. It is not a
Cax compiler and does not accept `.cax` files.

## Status

- Language spec: draft v0.1
- Lexer: design only; implementation is intentionally left to the user
- Parser: design only
- Semantic analysis: specified, not implemented
- Allocator/runtime: specified, not implemented
- Examples: normalized to v0 syntax, not yet machine-validated
