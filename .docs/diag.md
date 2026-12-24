# Diagnostics

The lexer, parser and checker record facts in a `Diag`. `Render` turns them into text. The definitions live in `lib.crl`.

- `kind` chooses the message, error code and caret label.
- `span` is where the carets go.
- `why` and `fix` are optional notes.
- `UnexpectedToken { expected }` takes the spelling from the parser, such as `"';'"`. The found token is read from the source.
- `TypeMismatch { want, got }` takes type names from the checker.

Output:

```text
cart.cax:9:19: error: expected i32, found str [E0308]

9 | total = total + item.label;
  |                 ^^^^^^^^^^ this is str

why:  `total` is i32 (line 4: let total = 0;)
fix:  did you mean `item.price`?
```

Codes: `E00xx` lexer, `E01xx` parser, `E02xx` and `E03xx` semantic.

Not done yet: sorting diagnostics by file and position before printing.