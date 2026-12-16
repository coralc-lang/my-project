# Writing the Cax parser

This is the implementation guide for the Cax parser. It explains what the
parser does, the AST it should build, every method it needs, how to parse
expressions with precedence climbing, and how to recover from errors. The
grammar is in [`grammar.md`](grammar.md); the token vocabulary is in
[`lexer.md`](lexer.md).

The parser is the second compiler stage:

```text
[Token] ──▶ ┌─────────┐ ──▶ AST + diagnostics
             │ parser  │
             └─────────┘
```

The parser does:

- group tokens into declarations, statements, expressions, and patterns,
- build a typed AST with source spans,
- resolve syntactic ambiguities (`if` vs struct literal, `|` vs bitwise OR),
- parse source-order structure and literals,
- recover from syntax errors so later stages can still run,
- enforce purely syntactic rules (`self` first, attributes on declarations).

The parser does **not**:

- resolve names,
- type-check,
- decide whether a query's component sets overlap,
- validate mutability,
- check whether an attribute is allowed on a declaration,
- evaluate constants,
- expand string interpolation,
- run the allocator.

Those belong to the semantic stages.

---

## 1. Inputs and outputs

Input:

```text
[Token] + source text (for spans and slicing) + FileId
```

Output:

```text
Program { file_attr, imports, decls, span }
[Diagnostic]
```

Every AST node SHOULD carry a `Span`. Spans are used by the type checker,
editor, formatter, and runtime error reporting.

A parser error must never panic. A malformed file produces an `Error` AST node
and one or more diagnostics.

---

## 2. AST design

The exact AST representation is up to you. These are the nodes the rest of the
compiler needs. Use enums/structs; every node has a `span`.

### 2.1 Program

```text
Program {
    file_attr: ?FileAttr,       // only #![raw] in v0
    imports: [ImportDecl],
    decls: [Decl],
    span: Span,
}

FileAttr { raw: bool, span: Span }

ImportDecl {
    path: ImportPath,           // dotted or quoted
    alias: ?Ident,
    named: ?[Ident],            // {A, B}
    span: Span,
}

enum ImportPath {
    Dotted([Ident]),            // engine.math
    Quoted(str),                // "systems/combat"
}
```

### 2.2 Declarations

```text
enum Decl {
    Fn(FnDecl),
    Struct(StructDecl),
    Enum(EnumDecl),
    Global(GlobalDecl),
    ExternFn(ExternFnDecl),     // raw mode only
}

FnDecl {
    attrs: [Attribute],
    is_pub: bool,
    name: Ident,
    params: [Param],
    ret: ?Type,                 // null means void
    body: Block,
    span: Span,
}

Param {
    name: Ident,                // "self" is represented as Param::Self
    ty: ?Type,                  // null only for self
    span: Span,
}

StructDecl {
    attrs: [Attribute],
    is_pub: bool,
    name: Ident,
    items: [StructItem],
    span: Span,
}

enum StructItem {
    Field(FieldDecl),
    Method(FnDecl),             // no attrs on methods in v0
}

FieldDecl {
    name: Ident,
    ty: Type,
    default: ?Expr,
    span: Span,
}

EnumDecl {
    attrs: [Attribute],
    is_pub: bool,
    name: Ident,
    variants: [Variant],
    span: Span,
}

Variant {
    name: Ident,
    payload: [Type],            // empty for unit variants
    span: Span,
}

GlobalDecl {
    attrs: [Attribute],
    is_pub: bool,
    is_mut: bool,               // var = true, let = false
    name: Ident,
    ty: ?Type,
    init: Expr,
    span: Span,
}

ExternFnDecl {
    is_pub: bool,
    name: Ident,
    params: [Param],
    ret: Type,
    span: Span,
}

Attribute {
    name: Ident,
    args: [AttrArg],
    span: Span,
}

enum AttrArg {
    Positional(Expr),
    Named(Ident, Expr),
}
```

### 2.3 Types

```text
enum Type {
    Prim(PrimType, Span),
    Path([Ident], Span),        // engine.math.Vec3
    Optional(Box<Type>, Span),  // T?
    Error(Box<Type>, Span),     // !T
    Array(Box<Type>, Span),     // T[]
    FixedArray(Box<Type>, Expr, Span), // T[N]
    Fn([Type], Box<Type>, Span),
    RawPtr(Box<Type>, bool, Span), // *T or *const T (raw mode)
    ErrorNode(Span),
}
```

### 2.4 Statements

```text
Block {
    stmts: [Stmt],
    tail: ?Expr,                // final expression without `;`
    span: Span,
}

enum Stmt {
    Let(LetStmt),
    Var(VarStmt),
    Assign(AssignStmt),
    While(WhileStmt),
    Loop(LoopStmt),
    For(ForStmt),
    Return(ReturnStmt),
    Break(BreakStmt),
    Continue(ContinueStmt),
    Start(StartStmt),
    Yield(YieldStmt),
    Expr(Expr),                 // semicolon-terminated expression statement
    Error(Span),
}

LetStmt { name: Ident, ty: ?Type, init: Expr, span: Span }
VarStmt { name: Ident, ty: ?Type, init: Expr, span: Span }
AssignStmt { target: Expr, op: AssignOp, value: Expr, span: Span }
WhileStmt { cond: Expr, body: Block, span: Span }
LoopStmt { body: Block, span: Span }
ForStmt { pattern: ForPattern, iter: Expr, body: Block, span: Span }
ReturnStmt { value: ?Expr, span: Span }
BreakStmt { span: Span }
ContinueStmt { span: Span }
StartStmt { call: Expr, span: Span }
YieldStmt { value: ?Expr, span: Span }

enum ForPattern {
    Binding(Ident),
    Tuple([Ident]),
}
```

### 2.5 Expressions

```text
enum Expr {
    Int(IntLit),
    Float(FloatLit),
    Char(char),
    String(StringLit),
    Bool(bool),
    Null,
    Ident(Ident),
    SelfExpr(Span),
    Array([Expr], Span),
    StructLit(Path, [FieldInit], Span),
    Block(Block),
    If(IfExpr),
    Switch(SwitchExpr),
    Closure(ClosureExpr),
    Call(Box<Expr>, [Expr], Span),
    Field(Box<Expr>, Ident, Span),
    Index(Box<Expr>, Box<Expr>, Span),
    OptionalField(Box<Expr>, Ident, bool, [Expr], Span), // ?.field or ?.method(args)
    Unary(UnaryOp, Box<Expr>, Span),
    Binary(BinaryOp, Box<Expr>, Box<Expr>, Span),
    Try(Box<Expr>, Span),
    Catch(Box<Expr>, Ident, Box<Expr>, Span),
    Coalesce(Box<Expr>, Box<Expr>, Span),
    Cast(Box<Expr>, Type, Span), // raw mode only
    Error(Span),
}

IfExpr { cond: Expr, then_branch: Block, else_branch: ?ElseBranch, span: Span }
enum ElseBranch { Block(Block), If(Box<IfExpr>) }

SwitchExpr { scrutinee: Expr, arms: [SwitchArm], span: Span }
SwitchArm { pattern: Pattern, body: Expr, span: Span }

ClosureExpr {
    params: [ClosureParam],
    body: ClosureBody,
    span: Span,
}
ClosureParam { name: Ident, ty: ?Type, span: Span }
enum ClosureBody { Expr(Expr), Block(Block) }

StringLit { parts: [StringPart], span: Span }
enum StringPart {
    Text { text: str, span: Span }, // decoded; no escapes or {{ }} remain
    Expr { expr: Expr, span: Span }, // span of the expression, not the braces
}

FieldInit { name: Ident, value: Expr, span: Span }

enum UnaryOp { Not, Neg, Pos, TryOp, AddrOf, Deref } // AddrOf/Deref raw only
enum BinaryOp {
    Add, Sub, Mul, Div, Rem,
    Shl, Shr, BitAnd, BitOr, BitXor,
    Eq, Ne, Lt, Le, Gt, Ge,
    And, Or,
}
enum AssignOp { Assign, AddAssign, SubAssign, MulAssign, DivAssign, RemAssign,
                BitAndAssign, BitOrAssign, BitXorAssign, ShlAssign, ShrAssign }
```

### 2.6 Patterns

```text
enum Pattern {
    Literal(Expr),              // int/float/char/string/bool/null
    Binding(Ident),             // x
    Enum([Ident], ?[Pattern]),  // Color.Red, Color.Rgb(r,g,b)
    Else(Span),                 // switch catch-all
    Wildcard(Span),             // optional; use else in v0
    Error(Span),
}
```

### 2.7 AST invariants

- Every node has a non-empty span, except synthetic recovery nodes.
- `Block.tail` is the final expression when it is not followed by `;`. An
  expression followed by `;` is an `Expr` statement and the block is `void`.
- `Param` with `name == self` has no type and is only the first parameter of a
  struct method.
- `Else` is only valid as the last `switch` arm.
- `StringPart::Text` is decoded: escapes and doubled braces are gone.
  `StringPart::Expr` contains the parsed expression and retains its span.
- Interpolation is only valid in ordinary expression string literals. Import
  paths and attribute string arguments must be plain strings.
- `FileAttr` is only present at the start of the program.
- `ExternFnDecl` only exists in raw mode.
- `RawPtr` types and `AddrOf`/`Deref` only exist in raw mode.
- No AST node stores token indices; store spans instead.
- Parentheses are not preserved in v0. The formatter can re-print according to
  precedence.

---

## 3. Parser state

```text
Parser {
    tokens: [Token],
    pos: usize,
    source: str,
    file: FileId,
    diagnostics: [Diagnostic],

    raw_mode: bool,
    no_struct_literal: bool,
    loop_depth: u32,
    fn_depth: u32,
    struct_depth: u32,
}
```

- `raw_mode` is set by `#![raw]` before parsing anything else.
- `no_struct_literal` is set while parsing the head of `switch` and the iterable
  of `for`, and restored afterwards. Parentheses clear it inside the group.
- `loop_depth`/`fn_depth` are optional early checks. The semantic phase owns
  the real rules.
- `struct_depth` distinguishes method declarations from free functions.

---

## 4. Parser methods

This is the full API. The names are suggestions; the responsibilities are not.

### 4.1 Construction and driver

| Method | Purpose |
|---|---|
| `new(tokens: [Token], source: str, file: FileId) Parser` | Create parser |
| `parse_program() Program` | Parse the whole file |
| `parse_file_attr() ?FileAttr` | Recognise `#![raw]` at the top |
| `parse_import() ImportDecl` | Parse one import |
| `parse_decl() Decl` | Parse one top-level declaration |
| `parse_attributes() [Attribute]` | Parse `@...` attributes |
| `finish(program: Program) (Program, [Diagnostic])` | Return AST + errors |

`parse_program` should:

1. Parse the optional file attribute.
2. Parse imports until a non-import token.
3. Parse declarations until `Eof`.
4. Append a diagnostic for trailing `Eof`-adjacent garbage.

### 4.2 Cursor

| Method | Purpose |
|---|---|
| `peek(k: usize) Token` | Look ahead `k` tokens; returns `Eof` past the end |
| `kind(k: usize) TokenKind` | Token kind at offset `k` |
| `at(kind: TokenKind) bool` | Check current token |
| `at_any(kinds: [TokenKind]) bool` | Check a set |
| `at_ident(name: str) bool` | Check current identifier text |
| `bump() Token` | Consume and return current token |
| `eat(kind: TokenKind) bool` | Consume if current matches |
| `expect(kind: TokenKind) Token` | Consume or report a diagnostic |
| `expect_semicolon()` | Consume `;` or report a missing terminator |
| `eat_semicolon() bool` | Consume `;` if present |
| `at_eof() bool` | Current token is `Eof` |
| `start() Marker` | Snapshot current token index |
| `finish_span(marker: Marker) Span` | Span from marker to previous token |
| `span_here() Span` | Span of current token |

Do not let `peek` read past the `Eof` sentinel. Return `Eof` repeatedly.

### 4.3 Types

| Method | Purpose |
|---|---|
| `parse_type() Type` | Full type, including `!` and postfix suffixes |
| `parse_type_suffix() Type` | One `[]`/`[N]`/`?` suffix |
| `parse_type_primary() Type` | Atom: primitive, path, fn |
| `parse_type_list() [Type]` | Comma-separated types |
| `parse_raw_pointer_type() Type` | `*T` / `*const T` in raw mode |
| `at_type_start() bool` | Whether current token can begin a type |

Type parsing details:

- `!` is a prefix error type: `!i32`, `!void`.
- `?` is a postfix optional suffix: `i32?`.
- `T[]` is a dynamic array; `T[N]` is a fixed/inline array.
- Suffixes are parsed in a loop, left to right:
  `i32?[]` is a dynamic array of optional `i32`; `i32[]?` is an optional
  dynamic array.
- There is no `[T]`, `[T; N]`, or `Array<T>` syntax.
- `fn(A, B) R` is a function type.
- Tuples are not first-class types in v0; only `for` patterns destructure rows.
- `*T` is raw mode only.
- `void` is a valid return type but not a variable type.

`parse_type` sketch:

```text
parse_type:
    if eat Bang: return Error(parse_type())     // prefix
    ty = parse_type_primary()
    loop:
        if at LBracket:
            consume
            if at RBracket: size = null            // T[]
            else: size = parseIntLiteral()         // T[N]
            expect RBracket
            ty = size == null ? Array(ty) : FixedArray(ty, size)
        else if eat Question:
            ty = Optional(ty)
        else:
            break
    return ty
```

### 4.4 Declarations and attributes

| Method | Purpose |
|---|---|
| `parse_fn_decl(attrs, is_pub) FnDecl` | Parse `fn name(params) ret body` |
| `parse_struct_decl(attrs, is_pub) StructDecl` | Parse `struct name { ... }` |
| `parse_enum_decl(attrs, is_pub) EnumDecl` | Parse `enum name { ... }` |
| `parse_global_decl(attrs, is_pub) GlobalDecl` | Parse `let`/`var` |
| `parse_extern_fn() ExternFnDecl` | Raw mode `extern fn` |
| `parse_field() FieldDecl` | Field with type/default |
| `parse_variant() Variant` | Enum variant |
| `parse_params() [Param]` | Function params |
| `parse_param() Param` | `self` or `name: Type` |
| `parse_attribute() Attribute` | One `@...` |
| `parse_attr_args() [AttrArg]` | Attribute args |
| `parse_attr_arg() AttrArg` | Named or positional |

Rules:

- `pub` is accepted on top-level `fn`, `struct`, `enum`, `let`, and `var`.
- `pub` on methods is not part of v0; reject it with a clear error or ignore
  it consistently. The spec says type visibility covers methods.
- Attributes are only on top-level declarations in v0.
- `@` must be followed by an identifier.
- Attribute args allow `name = expr` or positional `expr`.
- `self` is only valid as the first parameter, only in a struct method.
- A non-void function type is written explicitly; an omitted return means
  `void`.
- Fields are comma-separated. Methods end with `}` and take no `;`.

### 4.5 Statements and blocks

| Method | Purpose |
|---|---|
| `parse_block() Block` | `{ ... }` with tail expression |
| `parse_statement() Stmt` | Dispatch on the first token |
| `parse_let() LetStmt` | `let name [: Type] = expr` |
| `parse_var() VarStmt` | `var name [: Type] = expr` |
| `parse_expr_or_assign() Stmt` | Expression or assignment |
| `parse_while() WhileStmt` | `while (cond) {}` |
| `parse_loop() LoopStmt` | `loop {}` |
| `parse_for() ForStmt` | `for pattern in iter {}` |
| `parse_return() ReturnStmt` | `return [expr]` |
| `parse_break() BreakStmt` | `break` |
| `parse_continue() ContinueStmt` | `continue` |
| `parse_start() StartStmt` | `start expr` |
| `parse_yield() YieldStmt` | `yield [expr]` |
| `parse_for_pattern() ForPattern` | Ident or tuple of idents |

Block parsing algorithm:

```text
expect LBrace
stmts = []
tail = null
while not at(RBrace) and not at_eof():
    if at_statement_keyword():
        stmts.push(parse_statement())       // consumes its own `;`
    else:
        expr = parse_expr()
        if at_any(assign_ops):
            op = bump()
            value = parse_expr()
            expect_semicolon()
            stmts.push(Assign(expr, op, value))
        else if eat(Semicolon):
            stmts.push(Expr(expr))          // statement; value discarded
        else if at(RBrace):
            tail = expr                     // block value
            break
        else:
            error_expected(Semicolon)
            stmts.push(Expr(expr))
expect RBrace

return Block { stmts, tail }
```

Consequences:

- A final expression without `;` is the block's value.
- Adding `;` to a final expression makes it a statement and the block `void`.
- `if`/`else` and `switch` are expressions. In statement position they go
  through the expression path and require `;`.
- `while`, `loop`, and `for` are statements, not expressions, and take no `;`.
- A trailing `return`, `let`, loop, or assignment makes the block `void`.
- Empty block: `void`.
- Empty statements (`;;`) are not part of v0.
- `at_statement_keyword()` covers `let`, `var`, `while`, `loop`, `for`,
  `return`, `break`, `continue`, `start`, and `yield`. `if`/`switch` are
  expressions, so they go through the expression path and either become a
  semicolon-terminated statement or a tail expression.

`parse_expr_or_assign`:

```text
expr = parse_expr()
if at_any(assign_ops):
    op = bump()
    value = parse_expr()
    return Assign(expr, op, value)
else:
    return Expr(expr)
```

After building an assignment, the semantic phase checks that `expr` is a place.
The caller decides whether the expression is a tail or a semicolon-terminated
statement.

### 4.6 Expressions

| Method | Purpose |
|---|---|
| `parse_expr() Expr` | Start precedence climbing at the lowest binding power |
| `parse_bp(min_bp: u8) Expr` | Pratt parser |
| `parse_prefix() Expr` | Unary/literals/`if`/`switch`/closures |
| `parse_postfix(base: Expr) Expr` | Calls, fields, indexes, `?.` |
| `parse_primary() Expr` | Identifiers, literals, groups, arrays, blocks |
| `parse_call_args() [Expr]` | `(a, b, c)` |
| `parse_struct_literal(path) Expr` | `Foo { field: value }` |
| `parse_array_literal() Expr` | `[a, b, c]` |
| `parse_string_literal() StringLit` | `"a {x} b"` token stream |
| `parse_string_parts() [StringPart]` | Decode text and parse interpolation expressions |
| `decode_string_text(span) str` | Decode escapes and doubled braces in a text span |
| `parse_closure() Expr` | `|x| ...`, `|| ...` |
| `parse_if_expr() Expr` | `if (...) ... else ...` |
| `parse_switch_expr() Expr` | `switch expr { arms }` |
| `parse_switch_arms() [SwitchArm]` | Arms until `}` |
| `parse_switch_arm() SwitchArm` | One pattern/body pair |
| `parse_pattern() Pattern` | Pattern |
| `parse_pattern_list() [Pattern]` | Comma-separated patterns |
| `parse_catch_handler() (Ident, Expr)` | `|err| handler` |
| `parse_cast() Expr` | `expr as Type` in raw mode |
| `at_expr_start() bool` | Whether current token can begin an expression |

### 4.7 Error recovery

| Method | Purpose |
|---|---|
| `error(span: Span, message: str)` | Record a diagnostic |
| `error_here(message: str)` | Record at current token |
| `error_expected(expected: TokenKind)` | "expected X, found Y" |
| `synchronize_decl()` | Skip to the next declaration start |
| `synchronize_stmt()` | Skip to the next statement start or `}` |
| `synchronize_expr()` | Skip to `;` or a closing delimiter |
| `is_decl_start() bool` | `@`, `pub`, `fn`, `struct`, `enum`, `let`, `var` |
| `is_stmt_start() bool` | Statement-introducing keyword |

Recovery strategy:

- At declaration level, synchronise on `@`, `pub`, `fn`, `struct`, `enum`,
  `let`, `var`, `import`, and `Eof`.
- At statement level, synchronise on `;`, `}`, and statement keywords.
- At expression level, synchronise on `,`, `)`, `]`, `}`, and `;`.
- On a missing token, insert a synthetic zero-width token and continue.
- Cap cascading errors: if two errors occur at the same token, consume it.
- Never loop forever: every recovery path must make progress.

### 4.8 Debug helpers

| Method | Purpose |
|---|---|
| `dump_ast(program) str` | Deterministic AST dump for snapshot tests |
| `span_text(span) str` | Source slice for diagnostics |
| `dump_diagnostics() str` | Human-readable diagnostics |

---

## 5. Parsing expressions with precedence climbing

Use a Pratt parser (precedence climbing). It is short, fast, and handles
left/right associativity cleanly.

### 5.1 Binding powers

Higher binds tighter. `lbp` is the left binding power; `rbp` is used for the
right-hand side.

| Operator | lbp | rbp | Associativity |
|---|---|---|---|
| `??` | 2 | 1 | right |
| `catch` | 4 | 3 | right (postfix) |
| `||` | 6 | 7 | left |
| `&&` | 7 | 8 | left |
| `==` `!=` | 8 | 9 | left |
| `<` `<=` `>` `>=` | 9 | 10 | left |
| `|` | 10 | 11 | left |
| `^` | 11 | 12 | left |
| `&` | 12 | 13 | left |
| `<<` `>>` | 13 | 14 | left |
| `+` `-` | 14 | 15 | left |
| `*` `/` `%` | 15 | 16 | left |
| `as` | 16 | 17 | left, raw only |
| prefix `! - + try & *` | — | 17 | right |
| postfix `() . [] ?.` | 18 | — | left |

`catch` is not an ordinary binary operator. It is a postfix form with a handler
that is parsed with `min_bp = 3`. This means:

- `a catch |e| b` is a catch expression.
- `a catch |e| b catch |f| c` is right-associative.
- `a catch |e| b ?? c` parses as `(a catch |e| b) ?? c`.
- To use `??` inside the handler, parenthesise it or use a block:
  `a catch |e| (b ?? c)`.

### 5.2 Algorithm

```text
parse_bp(min_bp):
    left = parse_prefix()

    loop:
        if current is postfix (call, field, index, ?.):
            left = parse_postfix(left)
            continue

        if current is "catch" and lbp(catch) > min_bp:
            consume "catch"
            (err_name, handler) = parse_catch_handler()
            left = Catch(left, err_name, handler)
            continue

        op = infix_op(current)
        if op is null or lbp(op) <= min_bp:
            break

        consume op
        right = parse_bp(rbp(op))
        left = Binary(op, left, right)

    return left
```

`parse_catch_handler`:

```text
expect Pipe
err = expect Ident
expect Pipe
handler = parse_bp(catch_lbp - 1)   // 3
return (err, handler)
```

### 5.3 Prefix forms

`parse_prefix` dispatches on the current token:

- literals: int, float, char, `StringStart` (via `parse_string_literal`),
  `true`, `false`, `null`,
- `(`: grouped expression; parse full expression, expect `)`; this clears
  `no_struct_literal` inside the group,
- `[`: array literal,
- `{`: block expression,
- `|` / `||`: closure,
- `if`: if expression,
- `switch`: switch expression,
- `-`, `+`, `!`: unary,
- `try`: try expression,
- `&`, `*`: raw-mode unary address/deref,
- identifier or path: identifier expression, possibly a struct literal,
- `self`: self expression.

### 5.4 Postfix forms

After parsing a primary, loop:

- `(` → call; parse comma-separated args; build `Call`.
- `.` → field; expect ident; build `Field`. If followed by `(`, the next loop
  iteration turns it into a method call.
- `[` → index; parse expr; expect `]`.
- `?.` → optional access; expect ident; if followed by `(`, parse args; build
  `OptionalField`.
- `as` → raw-only cast; parse type; build `Cast`. Handled as an infix op with
  binding power 16.

Stop at any token that is not a postfix form.

### 5.5 `if`

```text
if_expr:
    expect "if"
    expect "("
    cond = parse_expr()
    expect ")"
    then = parse_block()
    if eat "else":
        if at "if": else_branch = parse_if_expr()
        else:       else_branch = parse_block()
    return If(cond, then, else_branch)
```

`if` is an expression. In statement position it must end with `;` and the
value is discarded. In expression position without `else`, the result is
`void`.

### 5.6 `switch`

```text
switch_expr:
    expect "switch"
    with no_struct_literal = true:
        scrutinee = parse_expr()
    expect "{"
    arms = []
    while not at "}" and not at_eof():
        pattern = parse_pattern()
        expect "=>"
        body = parse_expr()
        arms.push(SwitchArm(pattern, body))
        expect_comma_or_end_arm()
    expect "}"
    return Switch(scrutinee, arms)
```

Rules:

- `no_struct_literal` prevents `switch Foo {` from parsing `Foo {` as a struct
  literal.
- Arms require commas. A trailing comma is allowed.
- `else` is a pattern and must be the last arm; this is checked semantically.
- The body expression stops at `,` or `}`. Newlines are whitespace and do not
  terminate an arm.

### 5.7 `for`

```text
for_stmt:
    expect "for"
    pattern = parse_for_pattern()      // ident or (a, b, ...)
    expect "in"
    with no_struct_literal = true:
        iter = parse_expr()
    body = parse_block()
    return For(pattern, iter, body)
```

Again, `no_struct_literal` makes `{` start the body.

### 5.8 Struct literals

```text
parse_struct_literal(path):
    expect "{"
    fields = []
    while not at "}" and not at_eof():
        name = expect Ident
        expect ":"
        value = parse_expr()
        fields.push(FieldInit(name, value))
        if not eat ",":
            break
    expect "}"
    return StructLit(path, fields)
```

- `Foo { }` is legal for an all-default struct.
- Fields require `name: value`; positional struct construction is not in v0.
- Duplicate/unknown fields are semantic errors.
- If `no_struct_literal` is true, `parse_primary` must not call this. The
  identifier is parsed normally, and the `{` is left for the caller.

### 5.9 Closures

```text
closure:
    if at "||": consume; params = []
    else:
        expect "|"
        params = parse_closure_params()
        expect "|"
    if at "{": body = Block(parse_block())
    else:       body = Expr(parse_expr())

parse_closure_param:
    name = expect Ident
    ty = eat(":") ? parse_type() : null
```

- Closure parameter types are optional.
- `||` is an empty closure only in prefix position; in the infix loop it is
  logical OR.
- `|` is a closure introducer only in prefix position; in the infix loop it is
  bitwise OR.
- Captures are implied by name resolution, not by parser syntax.

### 5.10 String literals and interpolation

The lexer already split the string into `StringStart`, `StringText`,
`InterpStart`, expression tokens, `InterpEnd`, and `StringEnd`. The parser does
not re-lex. It decodes text spans and recursively parses interpolation
expressions.

```text
parse_string_literal:
    m = start()
    expect StringStart
    parts = []

    while not at(StringEnd) and not at_eof():
        if at(StringText):
            tok = bump()
            text = decode_string_text(tok.span)
            if text is not empty:
                parts.push(Text(text, tok.span))
        else if at(InterpStart):
            interp_start = bump()
            if at(InterpEnd):
                error(interp_start.span, "empty interpolation")
                bump()
                continue
            expr = parse_expr()
            expect(InterpEnd)
            parts.push(Expr(expr, expr.span))
        else:
            error_here("expected string text or interpolation")
            bump()                              // guarantee progress

    expect StringEnd
    return StringLit(parts, finish_span(m))
```

`decode_string_text(span)` reads the raw source slice and returns cooked text:

- `{{` → `{`, `}}` → `}`.
- `\n`, `\r`, `\t`, `\\`, `\"`, `\'`, `\0`, `\{`, `\}`, and `\u{...}` are
  decoded. For example, `"{{x}} \{y\}"` decodes to `{x} {y}`.
- Bytes that are not part of an escape are copied through. UTF-8 source text
  is never split.
- The lexer has already reported invalid escapes. The decoder is still
  defensive: an unexpected trailing `\` is copied literally after the lexer
  diagnostic.

Details:

- An empty string is `StringLit { parts: [] }`.
- A plain string may be one `Text` part; do not create an expression part for
  it.
- Adjacent `Text` parts may be merged as an optimisation.
- A text span can be empty between `InterpStart`/`InterpEnd`; do not emit empty
  `Text` parts.
- The expression inside interpolation is parsed by the ordinary `parse_expr`.
  A nested string is just another prefix form, so `"a { "b" }"` works without
  special parser support.
- The lexer owns brace balancing. The parser never counts braces inside an
  interpolation; a block or struct literal has already been closed by the time
  `InterpEnd` is emitted.
- `parse_expr` must stop at `InterpEnd`; it is not an infix, postfix, or
  primary token.
- If `parse_expr` reports an error, still try to consume `InterpEnd` so the
  rest of the string can parse. If it is missing, synchronise on `InterpEnd` or
  `StringEnd`.
- `StringPart::Expr.span` is the expression span, not the surrounding braces.
  `StringLit.span` covers both quotes.
- Import paths and attribute string arguments are parsed with a plain-string
  path. If `InterpStart` appears there, report
  `interpolation is not allowed in import paths` or
  `interpolation is not allowed in attribute arguments` as appropriate.

### 5.11 Optionals and errors

- `T?` is parsed by the type parser, not the expression parser.
- `x?.field` is postfix `QuestionDot` followed by an identifier, optionally
  followed by call parentheses.
- `a ?? b` is the lowest-precedence binary operator and is right-associative.
- `try expr` is prefix unary.
- `expr catch |err| handler` is postfix `catch`.
- There is no postfix `?` operator.

### 5.12 Raw mode

The file attribute is parsed before anything else:

```text
parse_file_attr:
    if at Hash and peek(1) is Bang:
        start = marker
        bump Hash; bump Bang
        expect LBracket
        name = expect Ident
        if name.text != "raw": error
        expect RBracket
        raw_mode = true
        return FileAttr { raw: true, span }
    return null
```

In raw mode:

- `parse_type_primary` accepts `*T` and `*const T`.
- `parse_prefix` accepts unary `&` and `*`.
- The infix loop accepts `as` casts.
- Top-level parsing accepts `extern fn`.
- `const` and `extern` are `Reserved` tokens; raw mode reinterprets them.
- Nothing else changes. Raw mode does not relax semicolons, commas, or block
  rules.

Outside raw mode, `#` at the top is an error, `extern` is an error, and raw
pointer syntax is a parse error.

---

## 6. Worked parse examples

### 6.1 A function

```cax
pub fn add(a: i32, b: i32) i32 {
    return a + b;
}
```

```text
FnDecl {
    is_pub: true,
    name: "add",
    params: [a: i32, b: i32],
    ret: i32,
    body: Block {
        stmts: [],
        tail: Binary(Add, Ident("a"), Ident("b")),
    },
}
```

### 6.2 A switch

```cax
let name = switch color {
    Color.Red => "red",
    Color.Rgb(r, g, b) => rgb(r, g, b),
    else => "other",
};
```

```text
Let {
    name: "name",
    init: Switch {
        scrutinee: Ident("color"),
        arms: [
            Pattern::Enum(["Color","Red"], null) => "red",
            Pattern::Enum(["Color","Rgb"], [Binding(r), Binding(g), Binding(b)])
                => Call(Ident("rgb"), [r, g, b]),
            Pattern::Else => "other",
        ],
    },
}
```

### 6.3 Precedence

```cax
a + b * c == d && e ?? f
```

Parses as:

```text
Coalesce(
    Binary(And,
        Binary(Eq,
            Binary(Add, a, Binary(Mul, b, c)),
            d),
        e),
    f)
```

### 6.4 Error handling

```cax
let age = parse_age(s) catch |err| {
    log.error("{err.message}");
    return;
};
```

```text
Let {
    name: "age",
    init: Catch(
        Call(parse_age, [s]),
        "err",
        Block {
            stmts: [Expr(Call(log.error, [StringLit(...)]))],
            tail: null,
        })
}
```

The interpolated argument is a `StringLit` with one `Expr` part whose
expression is `Field(Ident("err"), "message")`. It is not a format string.

### 6.5 String interpolation

```cax
let msg = "hp: {hp}/{max}";
```

```text
Let {
    name: "msg",
    init: StringLit {
        parts: [
            Text("hp: "),
            Expr(Ident("hp")),
            Text("/"),
            Expr(Ident("max")),
        ],
        span: "...",
    },
}
```

A nested string in an interpolation is parsed by the ordinary prefix path:

```cax
let msg = "{if (ok) { "yes" } else { "no" }}";
```

```text
StringLit {
    parts: [
        Expr(If {
            cond: Ident("ok"),
            then_branch: Block { tail: StringLit([Text("yes")]) },
            else_branch: Block { tail: StringLit([Text("no")]) },
        }),
    ],
}
```

---

## 7. What the parser should not do

- Do not resolve `Color.Red` as an enum variant. It is a path/identifier AST;
  name resolution decides.
- Do not reject `hp.damage(...)` because `hp` is immutable. The type checker
  owns mutability.
- Do not check query component overlap. The ECS checker owns that.
- Do not validate `@component`/`@system` combinations. The attribute checker
  owns that.
- Do not expand string interpolation into `+` calls. The lowering stage owns
  that.
- Do not allocate arenas or insert heap copies. The allocator pass owns that.
- Do not discard spans to "simplify" the AST. Diagnostics will suffer.

---

## 8. Error recovery examples

### 8.1 Missing type

```cax
fn f(x:) i32 { return 0; }
```

- Parse `x:`, see `)` where a type is expected.
- Emit "expected type, found `)`".
- Insert `Type::ErrorNode` and continue.
- The function still has a body and return type, so later stages can continue.

### 8.2 Missing comma in a switch

```cax
switch x {
    A => 1
    B => 2
};
```

- Parse `A => 1`; expect comma; see `B`.
- Emit "expected `,` or `}` after switch arm".
- Do not consume `B`; let the loop parse the next arm.
- Cap the error so the user sees one diagnostic, not three.

### 8.3 Missing closing brace

```cax
fn f() {
    let x = 1;
```

- Parse the block; reach `Eof` instead of `}`.
- Emit "unclosed block started at line N".
- Return the block with an `Error` statement or a synthetic close.
- Do not swallow the whole file.

### 8.4 Unclosed interpolation

```cax
log.info("hp: {hp");
```

- The lexer reports the unterminated interpolation at EOF and synthesises
  `InterpEnd` and `StringEnd`.
- The parser parses `hp`, consumes the synthetic `InterpEnd`, and builds the
  `StringLit`.
- The user sees the lexical "unclosed interpolation" diagnostic, not a cascade
  of "expected `}`" errors.

---

## 9. Testing the parser

Minimum test suite:

1. **Expression precedence.** Parse each operator pair and assert the AST.
2. **Associativity.** `a - b - c` is `(a - b) - c`; `a ?? b ?? c` is
   `a ?? (b ?? c)`.
3. **Blocks and tails.** Tail vs no-tail; empty block; missing semicolon after
   a statement; `if`/`switch` as expression statements.
4. **Struct literal ambiguity.** `switch x {}`, `for x in xs {}`, and
   `if (Vec3 { ... }) {}`.
5. **Closures vs operators.** `|x| x | y`, `a || b`, `|| { 1 }`.
6. **String interpolation.** Text/expression alternation, empty interpolation,
   doubled braces, escapes, nested string literals, nested interpolation, and
   synthetic closing tokens after a lexical error.
7. **Optionals/errors.** `a?.b ?? c`, `try f()`, `f() catch |e| g()`.
8. **Patterns.** Nested enum patterns and `else` last; tuple patterns are only for `for` bindings.
9. **Raw mode.** `#![raw]`, `*T`, `extern fn`, `as`, unary `&`/`*`.
10. **Recovery.** Malformed inputs produce diagnostics and an AST, never a
    panic or infinite loop.
11. **Snapshots.** Dump ASTs to deterministic text and diff them.
12. **Fuzzing.** Random token streams must terminate.

---

## 10. Recommended implementation order

1. Token cursor + spans + diagnostics.
2. Types and patterns.
3. Expressions: literals, identifiers, unary, binary, calls, fields, index.
4. Blocks and statements.
5. Structurally ambiguous forms: struct literals, closures, `if`, `switch`,
   `for`.
6. Imports, declarations, attributes.
7. String interpolation AST.
8. Raw mode.
9. Error recovery.
10. Snapshot and fuzz tests.

Milestone: parse every file in `examples/` into an AST with no diagnostics
(except examples explicitly marked as future).

---

## 11. Contract with later stages

The parser guarantees:

- syntactic structure only,
- spans on every node,
- `Block.tail` separated from statements,
- `self` only as the first method parameter,
- `else` only as a switch arm or `if` alternative,
- raw mode flags and nodes only when `#![raw]` is present,
- no name/type/mutability conclusions.

The semantic stages guarantee:

- names resolve,
- types check,
- optional narrowing and error propagation are valid,
- methods and mutability rules hold,
- query sets are disjoint,
- attribute usage is legal,
- allocator decisions and heap copies are inserted.

This boundary is what keeps the parser small and the semantics testable.
