# Cax grammar

This is the human-readable grammar for the v0 language. It is written to be
implemented. The lexer guide is in [`lexer.md`](lexer.md), the parser guide in
[`parser.md`](parser.md), and the normative language rules in
[`lang.md`](lang.md).

Notation:

```text
x y        x followed by y
{ x }      zero or more x
[ x ]      optional x
( x | y )  x or y
"x"        literal token
;          statement terminator
```

---

## 1. The language in one page

A Cax file is:

1. An optional hidden file attribute (`#![raw]`, engine bindings only).
2. Zero or more imports.
3. Zero or more declarations.

A declaration is a function, struct, enum, or module global, optionally
preceded by attributes (`@component`, `@system`, ...).

A function body is a block. A block is a sequence of semicolon-terminated
statements; a final expression without `;` is the block's value. `if`/`else`
and `switch` are expressions and need `;` when used as statements. Loop
statements are self-delimiting. `return;` exits early.

Types are written after the parameter list, with no arrow:

```cax
fn add(a: i32, b: i32) i32 { a + b }
```

Statements end with `;`. Newlines are whitespace and carry no syntactic
meaning. Commas separate list items. Braces delimit blocks.

The five type constructors are:

```text
T?        optional T
!T        error union: T or Error
T[]       dynamic array of T
T[N]      fixed array of N T
fn(A) R   function type
```

The five control constructs are:

```text
if (cond) { ... } else { ... }          // expression
switch value { pattern => expr, ... }   // expression
while (cond) { ... }
loop { ... }
for pattern in iterable { ... }
```

The three ECS constructs are:

```text
@component struct T { ... }
query(A, B, ...).without(C).changed_since(tick)
e.get(T) / e.set(t)
```

The two coroutine constructs are:

```text
start f(args);      // detached
yield wait(0.5);     // suspend
```

Deliberately absent: `match`, `use`, `::`, `->`, `async`/`await`, `inout`,
`#{}` interpolation, `Array<T>`, classes, and user-visible raw
pointers. Raw pointers exist only in `#![raw]` engine-binding files.

---

## 2. Lexical grammar

The lexer turns bytes into tokens. Trivia (whitespace, line breaks, and
comments) is skipped. Newlines are not tokens; statements are separated by `;`.

```ebnf
source        = { whitespace | comment | token } ;

comment       = "//" { any_except_newline } newline
              | "/*" { any_except_close_comment } "*/" ;

ident         = (letter | "_") { letter | digit | "_" } ;

int_lit       = decimal | "0x" hex_digit { hex_digit | "_" }
              | "0b" bin_digit { bin_digit | "_" }
              | "0o" oct_digit { oct_digit | "_" } ;

float_lit     = digit { digit | "_" } "." digit { digit | "_" } [ exponent ]
              | digit { digit | "_" } exponent ;

exponent      = ("e" | "E") [ "+" | "-" ] digit { digit | "_" } ;

char_lit      = "'" (char | escape) "'" ;
string_lit    = '"' { string_char | escape | interpolation | "{{" | "}}" } '"' ;
interpolation = "{" expr "}" ;
escape        = "\" ( "n" | "r" | "t" | "\\" | "\"" | "'" | "{" | "}" | "0"
                    | "u{" hex_digit { hex_digit } "}" ) ;
```

Notes:

- The `expr` inside an interpolation is a full expression, tokenised by the
  lexer in interpolation mode. Nested braces are balanced, so struct literals,
  blocks, `if`, and `switch` are legal inside.
- A nested string literal inside interpolation is written normally; the lexer
  mode stack keeps it distinct from the outer string.
- String text cannot contain a raw line break. Interpolation expressions may
  span lines because newlines are whitespace in normal mode.
- `{{`/`}}` and `\{`/`\}` produce literal braces. A lone `}` in string text is
  a lexical error. `{}` is a parse error.
- Interpolation has no format specifiers: `{0}` is the integer expression `0`,
  and `expr:spec` is not part of the grammar.
- Interpolation is not allowed in import paths or attribute string arguments.
- A block comment may contain newlines; comments emit no tokens.
- Newlines are whitespace everywhere, including inside `(...)`, `[...]`, and
  `{...}`. The parser never treats a line break as a separator.
- Primitive type names (`i32`, `f64`, `str`, ...) are keywords, not identifiers.
- Reserved future keywords produce a `Reserved` token and a parse error if
  used.

Operator and punctuation tokens:

```text
( ) { } [ ] , ; . : :: -> => @ # !
+ - * / % & | ^ < > = !
+= -= *= /= %= &= |= ^= <<= >>=
== != <= >= && || << >> ?. ?? !
```

`::`, `->`, `..`, and `...` are **not** Cax tokens. Dot is the only path
separator. `=>` is the switch arm arrow. `#` is only used for the file attribute.
`;` terminates statements and declarations that are not block-bodied.

---

## 3. Complete syntax grammar

### 3.1 Files, imports, attributes

```ebnf
program        = [ file_attr ] { import_decl } { top_decl } EOF ;

file_attr      = "#" "!" "[" "raw" "]" ;

import_decl    = "import" import_path import_tail ";" ;
import_path    = dotted_path | string_lit ;
import_tail    = "as" ident
               | "." "{" [ ident_list ] "}"
               | ε ;
ident_list     = ident { "," ident } [ "," ] ;

top_decl       = { attribute } declaration ;
attribute      = "@" ident [ "(" [ attr_args ] ")" ] ;
attr_args      = attr_arg { "," attr_arg } [ "," ] ;
attr_arg       = ident "=" expr | expr ;

declaration    = function_decl
               | struct_decl
               | enum_decl
               | global_decl ;
```

`file_attr` is reserved for engine binding files. It is parsed first because it
switches the parser into raw mode (raw pointer types, `extern fn`, pointer
operators). It is not inherited by importers.

### 3.2 Functions and globals

```ebnf
function_decl  = [ "pub" ] "fn" ident "(" [ param_list ] ")" [ type ] block ;

param_list     = param { "," param } [ "," ] ;
param          = ident ":" type | "self" ;

global_decl    = ( "let" | "var" ) ident [ ":" type ] "=" expr ";" ;
```

`self` is only valid as the first parameter of a method inside a struct. The
return type may be omitted, which means `void`.

### 3.3 Structs

```ebnf
struct_decl    = "struct" ident "{" { struct_item } "}" ;

struct_item    = field_list | method_decl ;
field_list     = field_decl { "," field_decl } [ "," ] ;
field_decl     = ident ":" type [ "=" expr ] ;
method_decl    = [ "pub" ] "fn" ident "(" [ param_list ] ")" [ type ] block ;
```

Fields are comma-separated; a trailing comma is allowed. Methods end with a
block and take no `;`. Methods may be interleaved with fields.

### 3.4 Enums

```ebnf
enum_decl      = "enum" ident "{" [ variant_list ] "}" ;
variant_list   = variant { "," variant } [ "," ] ;
variant        = ident [ "(" [ type_list ] ")" ] ;
type_list      = type { "," type } [ "," ] ;
```

Variants with payloads use positional types. Construction and matching use call
syntax: `Color.Rgb(255, 0, 0)` and `Color.Rgb(r, g, b)`.

### 3.5 Raw mode additions

These productions exist only in a file with `#![raw]`:

```ebnf
extern_decl    = [ "pub" ] "extern" "fn" ident
                 "(" [ param_list ] ")" type ";" ;

raw_type       = "*" [ "const" ] type ;
```

Raw mode also enables unary `&` (address-of), unary `*` (dereference), pointer
arithmetic, and `as` casts. None of these are available in normal Cax files.
Normal numeric conversion uses constructor functions such as `i32(x)`.
See [`memory-model.md`](memory-model.md#7-raw-mode-and-engine-bindings).

### 3.6 Types

```ebnf
type           = [ "!" ] type_suffix ;

type_suffix    = type_primary { array_suffix | "?" } ;
array_suffix   = "[" [ int_lit ] "]" ;

type_primary   = primitive_type
               | dotted_path
               | "fn" "(" [ type_list ] ")" type
               | raw_type ;          // raw mode only

primitive_type = "bool" | "char" | "str" | "void"
               | "i8" | "i16" | "i32" | "i64" | "isize"
               | "u8" | "u16" | "u32" | "u64" | "usize"
               | "f32" | "f64" ;
```

Error types are prefix; optionals and arrays are postfix suffixes. Suffixes
apply left to right:

```cax
i32[]        // dynamic array of i32
i32[3]       // fixed array of 3 i32
i32?[]       // dynamic array of optional i32
i32[]?       // optional dynamic array
(i32[])[]    // dynamic array of dynamic arrays
(!i32)[]     // dynamic array of error unions
```

There is no `[T; N]` syntax and no `Array<T>`.

### 3.7 Blocks and statements

```ebnf
block          = "{" { statement } [ tail_expr ] "}" ;

statement      = let_stmt
               | var_stmt
               | assign_stmt
               | while_stmt
               | loop_stmt
               | for_stmt
               | return_stmt
               | break_stmt
               | continue_stmt
               | start_stmt
               | yield_stmt
               | expr_stmt ;

tail_expr      = expr ;

let_stmt       = "let" ident [ ":" type ] "=" expr ";" ;
var_stmt       = "var" ident [ ":" type ] "=" expr ";" ;

assign_stmt    = expr assign_op expr ";" ;
assign_op      = "=" | "+=" | "-=" | "*=" | "/=" | "%="
               | "&=" | "|=" | "^=" | "<<=" | ">>=" ;

while_stmt     = "while" "(" expr ")" block ;
loop_stmt      = "loop" block ;
for_stmt       = "for" for_pattern "in" no_struct_expr block ;
for_pattern    = ident | "(" ident { "," ident } [ "," ] ")" ;

return_stmt    = "return" [ expr ] ";" ;
break_stmt     = "break" ";" ;
continue_stmt  = "continue" ";" ;
start_stmt     = "start" expr ";" ;
yield_stmt     = "yield" [ expr ] ";" ;

expr_stmt      = expr ";" ;
```

A block's value is its optional final `tail_expr`, written without `;`. If the
block has no tail expression, or the tail expression has type `void`, the block
is `void`. Adding `;` to a final expression makes it an `expr_stmt` and the
block becomes `void`.

`if`/`else` and `switch` are expressions. When used as statements, they end
with `;` like any other expression statement. `while`, `loop`, and `for` are
statements, not expressions, and take no trailing `;`.

The LHS of `assign_stmt` must be a place: a local/global, a field path, an
index, or a query binding. This is checked after parsing.

### 3.8 Expressions

```ebnf
expr           = coalesce_expr ;

coalesce_expr  = catch_expr { "??" catch_expr } ;
catch_expr     = logic_or_expr [ "catch" "|" ident "|" catch_expr ] ;

logic_or_expr  = logic_and_expr { "||" logic_and_expr } ;
logic_and_expr = equality_expr { "&&" equality_expr } ;
equality_expr  = compare_expr { ( "==" | "!=" ) compare_expr } ;
compare_expr   = bit_or_expr { ( "<" | "<=" | ">" | ">=" ) bit_or_expr } ;
bit_or_expr    = bit_xor_expr { "|" bit_xor_expr } ;
bit_xor_expr   = bit_and_expr { "^" bit_and_expr } ;
bit_and_expr   = shift_expr { "&" shift_expr } ;
shift_expr     = add_expr { ( "<<" | ">>" ) add_expr } ;
add_expr       = mul_expr { ( "+" | "-" ) mul_expr } ;
mul_expr       = cast_expr { ( "*" | "/" | "%" ) cast_expr } ;
cast_expr      = unary_expr { "as" type } ;          // raw mode only
unary_expr     = ( "!" | "-" | "+" | "try" | "&" | "*" ) unary_expr
               | postfix_expr ;
postfix_expr   = primary_expr { postfix } ;
postfix        = call_suffix | field_suffix | index_suffix | optional_suffix ;

call_suffix    = "(" [ arg_list ] ")" ;
arg_list       = expr { "," expr } [ "," ] ;
field_suffix   = "." ident ;
index_suffix   = "[" expr "]" ;
optional_suffix = "?." ident [ call_suffix ] ;

primary_expr   = literal
               | dotted_path
               | "self"
               | "(" expr ")"
               | array_literal
               | struct_literal
               | closure_expr
               | if_expr
               | switch_expr
               | block ;

array_literal  = "[" [ expr { "," expr } [ "," ] ] "]" ;
struct_literal = dotted_path "{" [ field_init { "," field_init } [ "," ] ] "}" ;
field_init     = ident ":" expr ;

closure_expr   = "|" [ param_list ] "|" ( expr | block )
               | "||" ( expr | block ) ;

if_expr        = "if" "(" expr ")" block [ "else" ( if_expr | block ) ] ;

switch_expr     = "switch" no_struct_expr "{"
                 [ switch_arm { "," switch_arm } [ "," ] ]
                 "}" ;
switch_arm      = pattern "=>" expr ;

literal        = int_lit | float_lit | char_lit | string_lit
               | "true" | "false" | "null" ;
```

`no_struct_expr` is the same as `expr` with one restriction: a bare struct
literal may not begin the expression. This is how `switch x { ... }` and
`for x in items { ... }` know that `{` starts the body, not `x { ... }`. Wrap
the expression in parentheses to use a struct literal there.

### 3.9 Patterns

```ebnf
pattern        = literal
               | dotted_path [ "(" [ pattern_list ] ")" ]
               | ident
               | "else" ;
pattern_list   = pattern { "," pattern } [ "," ] ;
```

- A plain `ident` pattern binds the value.
- A `dotted_path` without payload matches an enum variant such as `Color.Red`.
- A `dotted_path` with payload destructures: `Color.Rgb(r, g, b)`.
- `for (a, b, ...)` destructures query rows; tuples are not first-class types.
- `else` is the catch-all switch arm and must be last.
- There are no pattern guards in v0.

---

## 4. Operator precedence

From highest to lowest:

| Precedence | Operators | Associativity | Notes |
|---|---|---|---|
| 1 | `f(...)`, `.field`, `[...]`, `?.` | left | postfix |
| 2 | `!`, unary `-`, unary `+`, `try`, raw `&`, raw `*` | right | prefix |
| 3 | `as` | left | raw mode only |
| 4 | `* / %` | left | |
| 5 | `+ -` | left | |
| 6 | `<< >>` | left | |
| 7 | `&` | left | bitwise; raw unary handled at level 2 |
| 8 | `^` | left | |
| 9 | `|` | left | bitwise; closure starts only in prefix position |
| 10 | `< <= > >=` | left | |
| 11 | `== !=` | left | |
| 12 | `&&` | left | short-circuit |
| 13 | `||` | left | short-circuit; empty closure only in prefix position |
| 14 | `catch |err|` | postfix | handler parses at catch precedence; parenthesize `??` |
| 15 | `??` | right | coalescing |

Assignment is a statement, not an expression. `a = b = c` is invalid; write two
statements.

Examples:

```cax
a + b * c          // a + (b * c)
a == b && c == d   // (a == b) && (c == d)
x?.a ?? y          // (x?.a) ?? y
f() catch |e| 0 ?? y
                   // ((f() catch |e| 0)) ?? y
try g() + h()      // (try g()) + h()
```

---

## 5. Grammar traps and how to parse them

These are the places where a naive parser breaks.

1. **Closure `|` vs bitwise `|`.** At the start of an expression, `|` begins a
   closure; between two expressions, it is bitwise OR. The parser must check
   position, not just the token.

2. **Empty closure `||` vs logical OR.** Same rule: prefix position is a
   zero-argument closure; infix position is logical OR.

3. **Struct literal vs block.** `Foo { x: 1 }` is a struct literal in
   expression position. `switch x { ... }` and `for x in xs { ... }` parse their
   head with `no_struct_expr` so the `{` starts the body. Parentheses make a
   struct literal legal again: `for x in (Foo { ... }) { ... }`.

4. **Newlines are whitespace.** Calls, arrays, blocks, and declarations may
   span lines freely. A missing `;` is never repaired by a line break.

5. **`?` has three uses.** It is the optional type suffix (`T?`), part of `?.`,
   and part of `??`. Maximal munch in the lexer resolves `?.` and `??`.

6. **`!` has two uses.** Unary logical NOT in expressions and the error-union
   prefix in types. The parser knows which grammar it is in.

7. **`*` and `&` have multiple uses.** Multiply/bitwise AND in normal
   expressions; pointer type/address-of/dereference in raw mode. The file
   attribute decides whether raw forms are legal.

8. **`@` is not an expression.** It only introduces declaration attributes.

9. **`#![raw]` is only at the top.** It must be the first non-comment token in
   the file. It changes the grammar for that file only.

10. **Switch arms require commas.** `pattern => expr,` — a missing comma is a
    parse error. Trailing commas are allowed.

11. **`else` is overloaded.** In `switch`, `else =>` is the catch-all pattern.
    In `if`, `else` introduces the alternative block. Context disambiguates.

12. **Block tail expressions.** A final expression without `;` is the block's
    value. A final expression with `;` is a statement and the block is `void`.
    `if`/`else` and `switch` are expressions; in statement position they need
    `;` like any other expression statement. A missing `;` is a parse error;
    there is no automatic insertion.

---

## 6. Complete example

```cax
import engine.math.{Vec3, vec3};
import "components".{Transform, Health, Player};

let START: Vec3 = vec3(0.0, 0.0, 0.0);

@system(stage = "update")
fn heal_players() {
    for (e, pos, hp, player) in query(Transform, Health, Player).without(Dead) {
        if (hp.current < hp.max) {
            hp.heal(1.0);
            log.info("healed {e} to {hp.current}/{hp.max}");
        };
    }
}

fn onLoad() {
    let e = world.spawn();
    e.set(Transform { position: START });
    e.set(Health { current: 100.0, max: 100.0 });
    e.set(Player { });
}
```

Derivation sketch:

- `import` paths are dotted or quoted.
- `let START: Vec3 = ...` is a module global.
- `@system(stage = "update")` is an attribute with named arguments.
- `fn heal_players()` has no return type, so it is `void`.
- `for (e, pos, hp, player) in query(...)` destructures a query row.
- `.without(Dead)` is a method call on the query value.
- `hp.heal(1.0)` is a mutating method on a query binding.
- `fn onLoad()` is the engine load hook, called by name from the compiled module.
  Other engine entry functions are engine-defined.

---

## 7. What changed from the old `.gs` grammar

| Old | v0 |
|---|---|
| `.gs` / `.mu` examples | `.cax` only |
| Newline-separated statements | Semicolons required; newlines are whitespace |
| `match` and `switch` mixed | `switch` only |
| `#{expr}` interpolation | `{expr}` interpolation |
| `[T]` fixed + `Array<T>` | `T[]` dynamic + `T[N]` fixed |
| `import` and `use` mixed | `import` only |
| `::` paths in some samples | `.` paths |
| `inout` receiver history | `self` + inferred mutability |
| No DLL entry convention | Engine calls exported entry functions such as `onLoad` |
| Bare `info(...)` | `log.info(...)` |
| Undefined `@system` parameters | Zero-argument systems |
| Implicit classes/shared | Deferred to v1 |
| No raw pointer story | Hidden `#![raw]` engine-binding files |

The complete decision list is in [`lang.md`](lang.md#15-decision-log).
