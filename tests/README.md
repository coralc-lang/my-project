# Cax tests

No Cax compiler exists yet, so this directory is a placeholder for the test
suite. The lexer design is intentionally left to the user; tests should be
added alongside the implementation.

## Placnned suites

- **Lexer:** tokens, spans, semicolon tokens, newline-as-whitespace, comments,
  string interpolation modes, nested strings/interpolations, doubled braces and
  escapes, lone `}` errors, unterminated interpolation recovery, raw file
  attribute, UTF-8.
- **Parser:** declarations, attributes, imports, expression precedence,
  closures, `switch`, query/for patterns, interpolation AST segments,
  empty/malformed interpolation, diagnostics and recovery.
- **Types and semantics:** name resolution, mutability, optional narrowing,
  errors, switch exhaustiveness, if/switch expression typing, interpolation
  displayability and lowering, method receiver inference.
- **ECS:** component layout restrictions, query type checking, nested query
  rejection, structural command ordering, change tracking, dead entities.
- **Coroutines:** yield inference, `start`/`yield`/`wait`, child completion,
  trap propagation, arena lifetime.
- **Memory:** COW isolation, refcount/drop behavior, coroutine escape copies,
  allocation counters.
- **Raw mode:** lexer/parser gating, allowlist enforcement, public-boundary
  checks, raw pointer smoke tests.
- **Examples:** parse and type-check `examples/*.cax` once the compiler can do
  so; `examples/future/` is excluded until those features exist.

## Running

There is no test command yet. When the compiler exists, prefer a single
entrypoint:

```sh
coralc test
```

Use golden diagnostics for lexer/parser errors and allocation counters for
memory tests. Avoid asserting on unspecified query iteration order.
