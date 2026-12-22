The idea is that the type checker only records facts, and a separate renderer turns them into text.

```rust
struct Span { file: FileId, start: u32, end: u32 }   // byte offsets

struct Diag {
    severity: Severity,        // Error, Warning
    code:     &'static str,    // "E0308"
    message:  String,          // "expected Int, found String"
    primary:  Span,            // where the caret goes
    label:    String,          // "this is a String"
    why:      Option<Note>,
    fix:      Option<Fix>,
}

struct Note { text: String, span: Option<Span> }
struct Fix  { text: String, edit: Option<(Span, String)> }  // edit enables auto-apply
```

To get `why`, each type needs to remember where it came from:

```rust
struct Typed { ty: Type, origin: Span }
```

The checking logic:

```
check_assign(target, value):
    want = lookup(target)          // Typed
    got  = infer(value)            // Typed

    if got.ty == Error or want.ty == Error:
        return                     // already reported, don't cascade

    if got.ty != want.ty:
        emit Diag {
            primary: value.span,
            message: "expected {want.ty}, found {got.ty}",
            label:   "this is a {got.ty}",
            why:     "`{target}` is a {want.ty}", at want.origin,
            fix:     suggest(value, want.ty),
        }
```

`suggest` should be conservative. For your example, it checks whether `value` is a record with exactly one field of the wanted type, and returns `None` if there are zero or several.

Rendering:

```
render(d):
    line, col = source_map.locate(d.primary)   // computed only now
    print "{file}:{line}:{col}: {severity}: {d.message} [{d.code}]"
    print source line
    print padding(col) + "^" * width + " " + d.label
    if d.why: print "why:  " + text (+ "line N: <source>" if it has a span)
    if d.fix: print "fix:  " + text
```

Collect diagnostics in a list, then sort by file and position before printing. Watch out for tabs and wide Unicode characters, since byte offsets won't match screen columns and your carets will drift.

cart.ml:9:19: error: expected Int, found String [E0308]

   9 |  total = total + item.label
     |                  ^^^^^^^^^^ this is a String

why:  `total` is an Int (set on line 4: let total = 0)
fix:  did you mean `item.price`?