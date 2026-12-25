# Writing the Cax lexer

This is the implementation guide for the Cax lexer. It explains what a lexer
is, what it is responsible for, the token model, every method the lexer needs,
and the edge cases that will bite you. The grammar it must produce tokens for
is in [`grammar.md`](grammar.md).

The lexer is the first compiler stage:

```text
source bytes
    │
    ▼
┌─────────┐     [Token]     ┌─────────┐     AST     ┌──────────────┐
│  lexer  │ ──────────────▶ │ parser  │ ──────────▶ │ name resolve │
└─────────┘                 └─────────┘             └──────────────┘
    │                           │
    ▼                           ▼
 diagnostics                 diagnostics
```

The lexer does **not**:

- decide whether `foo(bar)` is a call or a declaration,
- resolve types,
- build the AST,
- evaluate constants,
- format error messages about grammar.

It does:

- turn bytes into tokens,
- classify identifiers and keywords,
- parse literals into values or literal spans,
- preserve source spans for diagnostics,
- handle the two context-sensitive lexical regions: **string interpolation**
  and the **file attribute**,
- report lexical errors and recover enough to keep going.

---

## 1. What a token is

A token is a small classified piece of source. Cax tokens are:

```text
Token {
    kind: TokenKind,
    span: Span,
}
```

`TokenKind` is the classification. `Span` says where the token came from.

The lexer MUST preserve exact byte spans. The parser, type checker, formatter,
and editor all depend on them.

Do not store an owned `str` in every token. Store the span and slice the source
when text is needed. This keeps tokenization O(n) with no per-token heap
allocation.

```text
Position { offset: usize, line: u32, col: u32 }
Span     { start: Position, end: Position }
```

`offset` is a byte offset into the source. `line` is 1-based. `col` is a
1-based byte column (or Unicode scalar column if you prefer; pick one and use
it everywhere). The lexer maintains `line`/`col` as it bumps bytes; tooling can
build its own offset-to-line table later if it needs one. Do not keep both a
cursor line/column and a `line_starts` table in the lexer.

---

## 2. The token vocabulary

This is the complete v0 token set. The names are suggestions; the important
part is that the parser and lexer agree.

### 2.1 Structural and literal tokens

| Token | Meaning |
|---|---|
| `Eof` | End of file |
| `Semicolon` | Statement terminator |
| `Unknown` | Invalid byte; diagnostic already emitted |
| `Reserved` | Reserved future keyword; parser reports it |
| `Ident` | Identifier |
| `Int` | Integer literal |
| `Float` | Float literal |
| `CharLit` | Character literal |
| `StringStart` | Opening `"` of a string literal |
| `StringText` | Literal text chunk inside a string |
| `StringEnd` | Closing `"` of a string literal |
| `InterpStart` | `{` opening an interpolation expression |
| `InterpEnd` | `}` closing an interpolation expression |

String interpolation is tokenised as a small token stream, not as one opaque
token. See §5.7.

### 2.2 Keywords

```text
As        Break     Catch     Continue  Else      Enum
False     Fn        For       If        Import    In
Let       Loop      Null      Pub       Return    Self
Struct    Switch    True      Try       Var       While     Yield
```

### 2.3 Primitive type keywords

```text
Bool      Char      Str       Void
I8        I16       I32       I64       Isize
U8        U16       U32       U64       Usize
F32       F64
```

Primitive type names are keywords. `let i32 = 3` is a parse error, not a
shadowing of a type.

### 2.4 Punctuation

```text
LParen    RParen    LBrace    RBrace    LBracket    RBracket
Comma     Semicolon Dot       Colon     At          Hash        Bang
```

There is no `::`, no `->`, no `..`, and no `...` in v0.

### 2.5 Operators

```text
Plus      Minus     Star      Slash     Percent
Amp       Pipe      Caret     Less      Greater
Equal
AmpAmp    PipePipe
EqualEqual  NotEqual  LessEqual  GreaterEqual
Shl       Shr
PlusEqual MinusEqual StarEqual SlashEqual PercentEqual
AmpEqual  PipeEqual  CaretEqual ShlEqual ShrEqual
Question  QuestionQuestion  QuestionDot
FatArrow
```

Notes:

- `Question` is the optional type suffix (`T?`).
- `QuestionQuestion` is `??`.
- `QuestionDot` is `?.`.
- `Bang` is unary `!` and the error-union prefix (`!T`).
- `FatArrow` is `=>` for switch arms.
- `Amp` is both bitwise AND and, in raw mode, address-of.
- `Star` is both multiply and, in raw mode, pointer type/dereference.
- `Pipe` is both bitwise OR and the start of a closure.
- `PipePipe` is both logical OR and the empty closure.

The parser resolves the context-sensitive uses. The lexer only produces the
longest matching token.

### 2.6 Reserved future keywords

These are lexed as `Reserved` with their original text:

```text
any async await class const consume dyn extend extern move
share shared trait type
```

`const` and `extern` are accepted by the parser only inside `#![raw]` files.
Everything else is a hard error in v0.

---

## 3. Lexer state

```text
Lexer {
    src: str,
    file: FileId,
    pos: usize,          // current byte offset
    line: u32,           // 1-based
    col: u32,            // 1-based
    modes: [Mode],       // growable stack (Vec<Mode>); top is current mode
    diagnostics: [Diagnostic], // growable list (Vec<Diagnostic>)
}
```

`FileId`:

```text
type FileId = u32
```

An opaque `u32` index/handle into the compiler's source file table (used to
attach a file identity to spans and diagnostics without copying file paths).

`Mode`:

```text
enum Mode {
    Normal,
    String,
    Interpolation { brace_depth: u32 },
}
```

- `Normal` — ordinary Cax tokens.
- `String` — inside a string literal; emits `StringText`/`StringEnd` and
  pushes `Interpolation { brace_depth: 0 }` on `{`.
- `Interpolation { brace_depth }` — inside `{...}` in a string; emits normal
  tokens, increments `brace_depth` on `{`, and on `}` either decrements
  `brace_depth` (if `> 0`) or pops back to `String` (if `0`).

Why these fields and no others:

| Field | Why it is in the lexer |
|---|---|
| `src` | Source bytes; every token stores a span, not a copied string |
| `file` | File identity for diagnostics |
| `pos` | Cursor into `src` |
| `line`, `col` | Cursor position stamped into token spans |
| `modes` | Interpolation can nest strings, which can nest interpolation |
| `diagnostics` | Lexical errors are collected while scanning |

`brace_depth` lives inside `Mode::Interpolation`, not as a separate field. A
token list is returned by `tokenize()`, not stored on the lexer. `line_starts`,
`raw_mode`, attributes, and the parser's block/statement state do not belong in
the lexer. Apart from source/diagnostic bookkeeping, if a field does not affect
the next token, it does not belong here.

Keep a **mode stack**, not a single mode, because interpolation can contain a
nested string that contains another interpolation:

```cax
"outer { "inner {x}" } end"
```

---

## 4. The main loop

The driver is pull-based: `tokenize()` calls `next_token()` until it returns
`Eof`. `next_token()` checks the mode stack first, because whitespace is text
inside a string. See [the methods](lexer_methods.md) for the full loop.

`skip_trivia` is responsible for whitespace and comments only. It must be
careful not to loop forever on an invalid byte; if it cannot make progress,
return and let the main loop emit `Unknown`.

### 4.1 Semicolon and whitespace policy

Statements are terminated by `;`. Newlines are whitespace and are **not**
tokens.

Rules:

- Spaces, tabs, `
`, `
`, and `
` are skipped as trivia everywhere.
- The lexer emits a `Semicolon` token for each `;`.
- The lexer never inserts, removes, or infers semicolons.
- Line breaks inside `(...)`, `[...]`, and `{...}` have no special meaning.
- Loop statements (`while`, `loop`, `for`) do not require a trailing `;`.
  `if`/`else` and `switch` are expressions and do require `;` when used as
  statements. The parser enforces this; the lexer only emits tokens.
- A missing `;` between simple statements is a parser error, never repaired by
  a line break.

### 4.2 Comments

- `//` consumes through the end of the line. The line break is ordinary
  whitespace.
- `/* ... */` consumes through `*/`; it may contain line breaks.
- Block comments do not nest in v0. Document this; nested comments are a
  common source of confusion.
- An unterminated block comment is an error. Emit the diagnostic and continue
  at `Eof` so the parser can recover.
- Comments are trivia; they do not become tokens, but their spans should still
  be available to the formatter/tooling through the trivia table if you keep
  one.

---

## 5. Lexer methods

This is the full API. You do not have to use these exact names, but you need
these operations somewhere.

### 5.1 Construction and driver

| Method | Purpose |
|---|---|
| `new(src: str, file: FileId) Lexer` | Store source/file, initialise cursor and mode stack |
| `tokenize() [Token]` | Run to EOF and return the token list |
| `next_token() Token` | Produce one token (pull-based variant) |
| `at_end() bool` | Cursor is at EOF |
| `take_diagnostics() [Diagnostic]` | Return collected diagnostics and clear them |

If you prefer a pull lexer, `next_token` is the driver and `tokenize` loops
over it. If you prefer a push lexer, `tokenize` is the driver and `next_token`
is an internal helper. Pick one.

**Recommendation:** tokenise eagerly into a `[Token]`. It makes the parser
simpler to write, easier to test, and lets the parser index/peek freely. The
cost is one array, which is negligible.

### 5.2 Cursor

| Method | Purpose |
|---|---|
| `peek_byte() u8` | Current byte; `0` at EOF |
| `peek_byte_at(n: usize) u8` | Byte `pos + n`; `0` if out of range |
| `bump() u8` | Consume and return current byte, updating line/col |
| `bump_if(predicate: fn(u8) bool) bool` | Consume only if predicate matches |
| `eat(byte: u8) bool` | Consume an exact byte |
| `expect(byte: u8, kind: DiagKind) bool` | Consume if present, else emit an error |
| `mark() Position` | Snapshot current position |
| `span_from(start: Position) Span` | Span from `start` to now |
| `slice(start: usize, end: usize) str` | Source slice for token text |
| `span_here() Span` | Span for the current token position |

Use byte comparisons, not `char` comparisons, for ASCII syntax. Cax's syntax is
ASCII; only string contents and char literals need Unicode decoding.

### 5.3 Trivia

| Method | Purpose |
|---|---|
| `skip_trivia()` | Skip whitespace and comments; emit nothing |
| `consume_line_comment()` | Consume `//...` |
| `consume_block_comment()` | Consume `/*...*/`, report if unterminated |

`skip_trivia` treats `\r`, `\n`, and `\r\n` as whitespace. There is no
newline token and no statement-separator inference.

### 5.4 Identifiers and keywords

| Method | Purpose |
|---|---|
| `is_ident_start(c: u8) bool` | ASCII letter or `_` |
| `is_ident_continue(c: u8) bool` | ASCII letter, digit, or `_` |
| `lex_identifier() str` | Consume an identifier and return its slice |
| `keyword_kind(text: str) TokenKind` | Map text to keyword / primitive / `Reserved` |
| `lex_identifier_or_keyword() TokenKind` | Combined helper |

For v0, identifiers are **ASCII only**. This avoids Unicode normalisation and
homoglyph issues. Strings remain UTF-8. If you later add Unicode identifiers,
use XID_Start/XID_Continue and define normalisation rules.

### 5.5 Literals

| Method | Purpose |
|---|---|
| `lex_number() TokenKind` | Integer or float |
| `lex_int_body(radix: u32) bool` | Digits with `_` separators |
| `lex_exponent() bool` | `e`/`E` with optional sign |
| `lex_char() TokenKind` | `'x'` or `'\n'` etc. |
| `lex_string() TokenKind` | Consume the opening quote and enter string mode |
| `lex_string_text() TokenKind` | Consume one raw text span until a string/interpolation delimiter |
| `lex_escape() bool` | Consume one escape sequence; `false` = incomplete or invalid, caller must stop at a token boundary and let the open literal be reported |
| `lex_interp_start() TokenKind` | Handle `{` inside a string; push interpolation mode |
| `lex_interp_end() TokenKind` | Handle `}` at interpolation depth zero; pop mode |

Details:

- Integer literals: decimal, `0x`, `0b`, `0o`; underscores allowed between
  digits, not leading/trailing and not adjacent to the prefix. Decide whether
  `0x_ff` is legal; pick one rule and test it.
- Float literals require a digit on both sides of `.`: `1.0`, not `.5` and not
  `1.`. This keeps `.` unambiguous for field access and import paths.
- A float may have an exponent: `1e9`, `1.5e-3`.
- `1.foo` must lex as `Int(1)`, `Dot`, `Ident(foo)`, not as a malformed float.
- Character literals contain exactly one Unicode scalar or one escape.
- String literals may not contain an unescaped line break in v0. Use `\n`.
- Escapes: `\n \r \t \\ \" \' \{ \} \0 \u{...}`.
- `{{` and `}}` inside a string produce literal `{` and `}` text.
- Invalid escape → diagnostic + `Unknown` token or a best-effort text token.
  Never panic.

Numeric literal values are not converted by the lexer unless you decide to
store a parsed integer/float in the token. The lexer does report `NumberOverflow` for an integer literal that
does not fit in `u64`. Storing the span and letting the
parser/type checker parse is fine; storing a value is faster. Either is
acceptable.

### 5.6 Operators and punctuation

| Method | Purpose |
|---|---|
| `lex_operator_or_punctuation() TokenKind` | Maximal-munch operator scanner |
| `match_two(a: u8, b: u8) bool` | Lookahead helper |
| `match_three(a: u8, b: u8, c: u8) bool` | Lookahead helper |

Maximal munch order matters. Check longer operators first:

```text
<<=  >>=  ??  ?.  =>  ==  !=  <=  >=  &&  ||  <<  >>
+=  -=  *=  /=  %=  &=  |=  ^=  ...
```

Then single characters:

```text
+ - * / % & | ^ < > = ! ? . , : ; ( ) { } [ ] @ #
```

`#!` is not a single token. Emit `Hash`, `Bang`, and let the parser recognise
the file attribute at the top of the file. `!` followed by `=` is `NotEqual`,
so check that before single `Bang`.

### 5.7 String interpolation

A string is not one opaque token. The lexer emits a small token stream so the
parser can build a `StringLit` with text and expression parts without re-lexing.
This is the only reason the lexer needs a mode stack.

#### 5.7.1 Simple token streams

```cax
"hello {name}!"
```

```text
StringStart
StringText("hello ")
InterpStart
Ident(name)
InterpEnd
StringText("!")
StringEnd
```

An interpolation contains normal Cax tokens. Braces inside it are ordinary
`LBrace`/`RBrace` tokens, not interpolation delimiters:

```cax
"a {Vec3 { x: 1 }} b"
```

```text
StringStart
StringText("a ")
InterpStart
Ident(Vec3)
LBrace
Ident(x)
Colon
Int(1)
RBrace
InterpEnd
StringText(" b")
StringEnd
```

`StringText` is a raw source span. The parser decodes escapes and doubled braces
when it builds the text parts. The lexer validates that the escapes are legal.

#### 5.7.2 Nested strings and interpolations

Because interpolation can contain any expression, it can contain another
string. That string can itself interpolate:

```cax
"outer { "inner {x}" } end"
```

Token stream:

```text
StringStart
StringText("outer ")
InterpStart
StringStart
StringText("inner ")
InterpStart
Ident(x)
InterpEnd
StringEnd
InterpEnd
StringText(" end")
StringEnd
```

The mode stack is:

```text
Normal
String                 "outer ...
Interpolation          { ...
String                 "inner ...
Interpolation          {x}
String                 after x
Interpolation          after the nested string
String                 after }
Normal                 after the final quote
```

The nested quotes are not escaped. In `Interpolation` mode, `"` starts a nested
string. In `String` mode, `\"` is a literal quote character.

#### 5.7.3 String-mode rules

In `String` mode, the next token is the end of a text chunk, the opening of an
interpolation, or `StringEnd`:

- `"` emits `StringEnd`, pops the string mode, and consumes the quote.
- `\` starts an escape. Validate it and include it in the current `StringText`
  span. `\{` and `\}` produce literal braces.
- `{` followed by `{` emits a `StringText` span for the doubled brace.
- `}` followed by `}` emits a `StringText` span for the doubled brace.
- `{` otherwise emits `InterpStart`, pushes
  `Interpolation { brace_depth: 0 }`, and consumes `{`.
- `}` otherwise is an error: a lone `}` in string text must be written `}}` or
  `\}`. Report it and recover as text.
- Any other byte is part of a `StringText` chunk. A newline is not allowed in a
  normal string; use `\n`.

Adjacent text should be accumulated into one `StringText` token when possible.
Do not emit one token per character.

#### 5.7.4 Interpolation-mode rules

In `Interpolation { brace_depth }` mode, the lexer is lexing ordinary Cax
tokens, with two special brace cases:

- `{` increments the top interpolation frame's `brace_depth` and emits `LBrace`.
- `}` at `brace_depth > 0` decrements it and emits `RBrace`.
- `}` at `brace_depth == 0` emits `InterpEnd` and pops back to `String`.

Everything else follows normal mode. This includes:

- `"` pushes `String` and emits `StringStart`; that nested string returns to
  the interpolation when its `StringEnd` is emitted.
- Identifiers, numbers, keywords, operators, comments, and punctuation are
  lexed normally. Newlines inside interpolation are ordinary whitespace, so a
  multiline expression or block is legal even though raw string text cannot
  contain a newline.
- `if`, `switch`, struct literals, and block expressions work because their
  braces are counted.
- A backslash is not a string escape here. It is only special inside a string.
  `\"` inside interpolation is not a valid way to write a nested string; write
  `"..."` instead.

The brace counter is per interpolation frame. It is stored in
`Mode::Interpolation { brace_depth }`, not in a separate lexer field. A nested
string's interpolation gets its own frame and therefore its own depth.

#### 5.7.5 Empty, unclosed, and malformed cases

- `"{}"` is lexically valid: `InterpStart`, `InterpEnd`. The parser rejects the
  empty expression.
- `"a } b"` is a lexical error at the lone `}`. Use `"a }} b"` or
  `"a \} b"`.
- `"a {hp` (no closing quote) reaches EOF in `Interpolation` mode. Report one unterminated
  interpolation, synthesise `InterpEnd`, then synthesise `StringEnd`. With a quote after `hp`,
  that quote opens a nested string, so the error is `UnterminatedString`.
- An unterminated nested string is reported at the string that is still open;
  do not report the outer string separately unless it is also unclosed.
- An invalid escape reports one diagnostic at the escape and keeps the text as
  best it can.
- At EOF with a non-empty mode stack, report only the innermost unclosed frame
  and synthesise all the missing close tokens so the parser can finish.

#### 5.7.6 Spans and parser contract

- `StringStart`/`StringEnd` spans include the quote characters.
- `InterpStart`/`InterpEnd` spans include the brace characters.
- `StringText` spans cover the raw source text, including escapes and doubled
  braces.
- Expression tokens inside interpolation have their normal spans. Diagnostics
  for an interpolation expression point at the expression, not the whole
  string.
- The lexer does not build a string value, decode escapes, parse expressions,
  or enforce displayable types. Those are parser, type-checker, and lowering
  jobs.

No runtime format string is involved. The lexer never looks for `{}` format
specifiers; `{0}` is just `InterpStart`, `Int(0)`, `InterpEnd`.

### 5.8 Attributes and the file attribute

| Method | Purpose |
|---|---|
| `lex_at() TokenKind` | Emit `At` for `@` |
| `lex_hash() TokenKind` | Emit `Hash` for `#` |
| `lex_bang() TokenKind` | Emit `Bang` for `!` (also file attr) |

The lexer does not know whether `@system` is valid. It only emits `At`,
`Ident(system)`. The parser validates placement and attribute names.

The file attribute `#![raw]` is also just tokens:

```text
Hash Bang LBracket Ident(raw) RBracket
```

The parser checks that this sequence occurs at the very top of the file, before
imports. The lexer must allow `#` to be tokenised; in normal Cax code the parser
then rejects it.

### 5.9 Diagnostics and recovery

| Method | Purpose |
|---|---|
| `error(span: Span, kind: DiagKind)` | Record a diagnostic |
| `error_here(kind: DiagKind)` | Record a diagnostic at the current position |
| `warn(span: Span, kind: DiagKind)` | Optional warning |
| `synthetic(kind: TokenKind, span: Span) Token` | Create a recovery token |
| `recover_unknown()` | Consume one character and emit `Unknown` |

Rules:

- Every lexical error produces a diagnostic with a precise span.
- Invalid bytes become `Unknown` tokens; advance at least one byte.
- Unterminated strings/comments produce one diagnostic, not one per character.
- Do not cascade errors. If a string is unterminated, report it once and
  synthesise the closing token.
- The lexer never panics on malformed input. Fuzz it.

### 5.10 Debug and testing helpers

| Method | Purpose |
|---|---|
| `token_text(token: Token) str` | Source slice for a token |
| `span_text(span: Span) str` | Source slice for a span |
| `dump_tokens() str` | Debug rendering, e.g. `Ident("foo") @ 1:1` |
| `dump_diagnostics() str` | Human-readable diagnostics |

These are not part of the language but make the lexer testable.

---

## 6. Worked examples

### 6.1 Simple tokens

```cax
let x: f32 = 1.5e-3;
```

```text
Let
Ident("x")
Colon
F32
Equal
Float("1.5e-3")
Semicolon
Eof
```

### 6.2 Raw file attribute

```cax
#![raw]
extern fn mu_alloc(size: usize, align: usize) *u8;
```

```text
Hash
Bang
LBracket
Ident("raw")
RBracket
Reserved("extern")
Fn
Ident("mu_alloc")
LParen
Ident("size")
Colon
Usize
Comma
Ident("align")
Colon
Usize
RParen
Star
U8
Semicolon
Eof
```

`extern` and `*` are legal only because the parser saw `#![raw]` first. The
lexer does not need to enforce that.

### 6.3 Whitespace and semicolons

```cax
let v = Vec3 {
    x: 1.0,
    y: 2.0,
};
foo(
    1,
    2,
);
```

Every line break here is whitespace. The `;` after the struct literal and the
`;` after the call are the only statement terminators.

### 6.4 Comments

```cax
let x = 1; /* comment
with a newline */
let y = 2;
```

The block comment contains a line break, but line breaks emit nothing. The two
`;` tokens are what separate the statements.

---

## 7. Common mistakes

1. **Emitting newline tokens.** Cax has no newline tokens. Newlines are
   whitespace; `;` is the statement terminator.
2. **Inferring semicolons from line breaks.** The lexer must not insert `;`.
   Report missing semicolons in the parser.
3. **Lexing `?.` as `?` then `.`.** Use maximal munch.
4. **Lexing `??` as `?` then `?`.** Same.
5. **Lexing `=>` as `=` then `>`.** Check `=>` first.
6. **Treating `|` as an operator when starting a closure.** The lexer cannot
   know. It emits `Pipe`; the parser decides from position.
7. **Treating `||` as `Pipe Pipe`.** Emit `PipePipe` and let the parser use
   context.
8. **Trying to parse interpolation expressions in the lexer.** Emit
   interpolation tokens and let the parser parse.
9. **Allocating a new string per identifier.** Slice the source.
10. **Panicking on invalid UTF-8.** The source should be validated as UTF-8 on
    load; if not, report `InvalidUtf8` and continue with byte tokens.
11. **Forgetting `Eof`.** The parser relies on a sentinel token.
12. **Using `char` for ASCII syntax.** Byte-based scanning is simpler and faster
    for the ASCII grammar.

---

## 8. Recommended implementation order

1. Cursor, spans, diagnostics, `Eof`.
2. Whitespace, comments, and semicolons.
3. Identifiers and keywords.
4. Punctuation and operators (maximal munch).
5. Integer and float literals.
6. Char literals and escapes.
7. String literals without interpolation.
8. String interpolation modes.
9. File-attribute token sequence (no special casing in the lexer).
10. Recovery and fuzz tests.

 Milestone: tokenising `examples/*.cax` without panics or unknown tokens, with
snapshot tests for every token kind.

---

## 9. Contract with the parser

The parser expects:

- one `Eof` token at the end,
- `Semicolon` terminators where statements end,
- `StringStart`/`StringText`/`InterpStart`/`InterpEnd`/`StringEnd` for strings,
- precise `Span`s on every token,
- `Reserved` for reserved future keywords,
- no trivia tokens; whitespace and comments are skipped,
- no semantic filtering (the lexer does not drop `@` attributes or raw-mode
  keywords).

The parser owns:

- whether `|` is a closure or bitwise OR,
- whether `{` starts a block or struct literal,
- whether `@foo` is a legal attribute,
- whether `#![raw]` is legal and what it enables,
- all grammar errors.

This split keeps the lexer simple, fast, and independently testable.
