## 5. Lexer methods

The names are suggestions. This version uses a pull lexer: `next_token` produces one token and `tokenize` loops over it. Errors use `DiagKind`.

### 5.1 Construction and driver

```text
new(src, file):
    return Lexer { src, file, pos: 0, line: 1, col: 1,
                   modes: [Normal], diagnostics: [] }   // then check_utf8()

check_utf8():                          // run once, from new()
    while not at_end():
        n = utf8_len_at(pos)           // 0 if invalid: bad lead or continuation,
        if n == 0:                     // truncated, overlong, surrogate, > U+10FFFF
            start = mark(); bump()
            while peek_byte() is a UTF-8 continuation byte: bump()
            error(span_from(start), InvalidUtf8)
        else: bump n times
    pos = 0; line = 1; col = 1

tokenize():
    tokens = []
    loop:
        t = next_token()
        tokens.push(t)
        if t.kind == Eof: return tokens

next_token():
    if at_end() and top(modes) != Normal:
        return close_at_eof()

    if top(modes) == String:          // whitespace is text here: no skip_trivia
        return next_string_token()

    skip_trivia()
    if at_end():
        if top(modes) != Normal: return close_at_eof()
        return Token(Eof, span_here())

    start = mark()
    c = peek_byte()

    if is_ident_start(c):   kind = lex_identifier_or_keyword()
    else if is_digit(c):    kind = lex_number()
    else if c == '"':       kind = lex_string()
    else if c == '\'':      kind = lex_char()
    else if c == '{' and top(modes) is Interpolation:
        top(modes).brace_depth += 1
        bump()
        kind = LBrace
    else if c == '}' and top(modes) is Interpolation:
        kind = lex_interp_end()
    else:
        kind = lex_operator_or_punctuation()

    return Token(kind, span_from(start))

at_end():
    return pos >= src.len

take_diagnostics():
    out = diagnostics
    diagnostics = []
    return out
```

### 5.2 Cursor

```text
peek():        return peek_byte_at(0)

peek_byte(n):
    if pos + n >= src.len: return 0
    return src[pos + n]

bump():
    if at_end(): return 0
    c = src[pos]
    pos += 1
    if c == '\n': line += 1; col = 1
    else:         col += 1            // byte column
    return c

bump_if(predicate):
    if at_end() or not predicate(peek_byte()): return false
    bump()
    return true

eat(byte):
    if at_end() or peek_byte() != byte: return false
    bump()
    return true

expect(byte, error_kind):
    if eat(byte): return true
    error_here(error_kind)
    return false

finish_utf8_scalar():                 // consume continuation bytes of the scalar
    while not at_end() and (peek_byte() & 0xC0) == 0x80:
        bump()

bump_scalar():                        // consume one whole UTF-8 scalar
    bump()                            // lead byte
    finish_utf8_scalar()

mark():                return Position { offset: pos, line, col }
span_from(start):      return Span { start, end: mark() }
span_here():           return Span { start: mark(), end: mark() }
slice(start, end):     return src[start..end]
```

### 5.3 Trivia

```text
skip_trivia():
    loop:
        c = peek()
        if c is ' ', '\t', '\r' or '\n':             bump()
        else if c == '/' and peek_byte(1) == '/': consume_line_comment()
        else if c == '/' and peek_byte(1) == '*': consume_block_comment()
        else: return

consume_line_comment():
    while not at_end() and peek_byte() != '\n':
        bump()

consume_block_comment():
    start = mark()
    bump(); bump()                    // "/*"
    while not at_end():
        if peek_byte() == '*' and peek_byte_at(1) == '/':
            bump(); bump()
            return
        bump()
    error(span_from(start), UnterminatedComment)
```

### 5.4 Identifiers and keywords

```text
is_ident_start(c):     return c is 'a'..'z', 'A'..'Z' or '_'
is_ident_continue(c):  return is_ident_start(c) or is_digit(c)
is_digit(c):           return c is '0'..'9'

lex_identifier():
    start = pos
    bump()
    while bump_if(is_ident_continue): pass
    return slice(start, pos)

```

```coral
TokenKind KeywordKind(str& s) {
    switch (s.len) {
        2 => {
            if (s == "as") return TokenKind::As;
            if (s == "fn") return TokenKind::Fn;
            if (s == "if") return TokenKind::If;
            if (s == "in") return TokenKind::In;
            if (s == "i8") return TokenKind::I8;
            if (s == "u8") return TokenKind::U8;
        },
        3 => {
            if (s == "for") return TokenKind::For;
            if (s == "let") return TokenKind::Let;
            if (s == "pub") return TokenKind::Pub;
            if (s == "try") return TokenKind::Try;
            if (s == "var") return TokenKind::Var;
            if (s == "str") return TokenKind::Str;
            if (s == "i16") return TokenKind::I16;
            if (s == "i32") return TokenKind::I32;
            if (s == "i64") return TokenKind::I64;
            if (s == "u16") return TokenKind::U16;
            if (s == "u32") return TokenKind::U32;
            if (s == "u64") return TokenKind::U64;
            if (s == "f32") return TokenKind::F32;
            if (s == "f64") return TokenKind::F64;
            if (s == "any") return TokenKind::Reserved;
            if (s == "dyn") return TokenKind::Reserved;
        },
        4 => {
            if (s == "else") return TokenKind::Else;
            if (s == "enum") return TokenKind::Enum;
            if (s == "loop") return TokenKind::Loop;
            if (s == "null") return TokenKind::Null;
            if (s == "self") return TokenKind::Self;
            if (s == "true") return TokenKind::True;
            if (s == "bool") return TokenKind::Bool;
            if (s == "char") return TokenKind::Char;
            if (s == "void") return TokenKind::Void;
            if (s == "type") return TokenKind::Reserved;
            if (s == "move") return TokenKind::Reserved;
        },
        5 => {
            if (s == "break") return TokenKind::Break;
            if (s == "catch") return TokenKind::Catch;
            if (s == "false") return TokenKind::False;
            if (s == "while") return TokenKind::While;
            if (s == "yield") return TokenKind::Yield;
            if (s == "isize") return TokenKind::Isize;
            if (s == "usize") return TokenKind::Usize;
            if (s == "async") return TokenKind::Reserved;
            if (s == "await") return TokenKind::Reserved;
            if (s == "class") return TokenKind::Reserved;
            if (s == "const") return TokenKind::Reserved;
            if (s == "share") return TokenKind::Reserved;
            if (s == "trait") return TokenKind::Reserved;
        },
        6 => {
            if (s == "import") return TokenKind::Import;
            if (s == "return") return TokenKind::Return;
            if (s == "struct") return TokenKind::Struct;
            if (s == "switch") return TokenKind::Switch;
            if (s == "extend") return TokenKind::Reserved;
            if (s == "extern") return TokenKind::Reserved;
            if (s == "shared") return TokenKind::Reserved;
        },
        7 => {
            if (s == "consume") return TokenKind::Reserved;
        },
        8 => {
            if (s == "continue") return TokenKind::Continue;
        },
        else => {},
    }
    return TokenKind::Ident;
}
```

```text
lex_identifier_or_keyword():
    return KeywordKind(lex_identifier())
```

### 5.5 Literals

This rejects `0x_ff`. It reports integer literals that do not fit in `u64`; narrower range checks and value conversion happen later.

```text
fits_u64(digits, radix):
    value = 0
    for c in digits:
        if c == '_': continue
        d = hex_value(c)
        if value > (U64_MAX - d) / radix: return false
        value = value * radix + d
    return true

lex_number():
    start = mark()
    if peek_byte() == '0' and peek_byte_at(1) is 'x', 'b' or 'o':
        bump()
        radix = 16, 2 or 8 according to bump()
        if lex_int_body(radix):
            if is_digit(peek_byte()):
                error_here(InvalidDigit)          // e.g. 0b12
                while bump_if(is_ident_continue): pass
            else if not fits_u64(slice(start.offset + 2, pos), radix):
                error(span_from(start), NumberOverflow)
        return Int

    ok = lex_int_body(10)
    kind = Int

    if peek_byte() == '.' and is_digit(peek_byte_at(1)):
        bump()
        lex_int_body(10)
        kind = Float

    if peek_byte() is 'e' or 'E':
        lex_exponent()
        kind = Float

    if ok and kind == Int and not fits_u64(slice(start.offset, pos), 10):
        error(span_from(start), NumberOverflow)

    return kind

lex_int_body(radix):
    start = mark()
    digits = 0
    last_was_sep = false
    bad_sep = false
    loop:
        c = peek_byte()
        if c is a digit of radix:
            bump(); digits += 1; last_was_sep = false
        else if c == '_':
            if digits == 0 or last_was_sep: bad_sep = true
            bump(); last_was_sep = true
        else: break

    if digits == 0:
        error(span_from(start), MissingDigits)
        while bump_if(is_ident_continue): pass
        return false
    if bad_sep or last_was_sep:
        error(span_from(start), InvalidDigitSeparator)
        return false
    return true

lex_exponent():
    bump()                             // e or E
    if peek_byte() is '+' or '-': bump()
    if not is_digit(peek_byte()):
        error_here(MissingExponentDigits)
        return false
    return lex_int_body(10)

lex_char():
    start = mark()
    bump()                             // opening '
    if eat('\''):
        error(span_from(start), EmptyChar)
        return CharLit
    if at_end() or peek_byte() is '\n' or '\r':
        error(span_from(start), UnterminatedChar)
        return CharLit

    if peek_byte() == '\\':
        lex_escape()                   // false: incomplete or already reported; fall through,
                                       // the closing checks below report an unclosed char
    else:
        bump_scalar()

    if eat('\''): return CharLit

    // not closed: either too long, or the escape stopped at EOF/newline
    while not at_end() and peek_byte() is not '\'', '\n' or '\r':
        if bump() == '\\' and peek_byte() is not '\n' and peek_byte() is not '\r':
            bump()
    if eat('\''): error(span_from(start), CharTooLong)
    else:         error(span_from(start), UnterminatedChar)
    return CharLit

lex_string():
    bump()                             // opening "
    modes.push(String)
    return StringStart

next_string_token():
    start = mark()
    c = peek_byte()

    if c == '"':
        bump(); modes.pop()
        return Token(StringEnd, span_from(start))
    if c is '\n' or '\r':              // close here so one missing quote
        error_here(NewlineInString)    // does not swallow the whole file
        modes.pop()
        return synthetic(StringEnd, span_here())
    if c == '{' and peek_byte_at(1) != '{':
        kind = lex_interp_start()
    else:
        kind = lex_string_text()
    return Token(kind, span_from(start))

lex_string_text():
    while not at_end():
        c = peek_byte()
        if c is '"', '\n' or '\r': break
        if c == '{':
            if peek_byte_at(1) != '{': break
            bump(); bump()             // {{
        else if c == '}':
            if peek_byte_at(1) == '}': bump(); bump()
            else:
                s = mark(); bump()
                error(span_from(s), UnescapedBraceInString)
        else if c == '\\':
            if not lex_escape(): break // incomplete: caller reports the open literal
        else: bump()
    return StringText

lex_escape():
    start = mark()
    bump()                                // backslash

    if at_end() or isNewline(peek_byte()):
        return false                      // incomplete: caller reports the open literal

    c = bump()
    switch (c) {
        'n' | 'r' | 't' | '\\' | '"' | '\'' | '{' | '}' | '0' => return true,
        'u' => {
            if eat('{'):
                value: u32 = 0
                count = 0
                while not at_end() and isHexDigit(peek_byte()):
                    d = bump()
                    if count < 6:
                        value = value * 16 + digitValue(d)
                    count += 1
                if eat('}') and 1 <= count and count <= 6 and charIsValid(value):
                    return true
            // falls through on missing '{', empty or long hex, missing '}', or non-scalar
        },
        else => {
            finish_utf8_scalar()          // keep an invalid multi-byte scalar intact
        },
    }

    error(span_from(start), InvalidEscape)
    return false

// `false` means one of two things, and the caller must treat them alike by
// returning to a token boundary and letting the next call report the open
// literal: incomplete (no diagnostic yet) or invalid (InvalidEscape already
// pushed). `true` is the only "consumed, carry on" case.

lex_interp_start():
    bump()                             // {
    modes.push(Interpolation { brace_depth: 0 })
    return InterpStart

lex_interp_end():                      // any } in Interpolation mode
    bump()
    if top(modes).brace_depth > 0:
        top(modes).brace_depth -= 1
        return RBrace
    modes.pop()
    return InterpEnd
```

### 5.6 Operators and punctuation

```text
match_two(a, b):
    return peek_byte() == a and peek_byte_at(1) == b

match_three(a, b, c):
    return match_two(a, b) and peek_byte_at(2) == c

lex_operator_or_punctuation():
    for (text, kind) in THREE:          // <<=  >>=
        if match_three(text[0], text[1], text[2]):
            bump three times; return kind

    for (text, kind) in TWO:            // ??  ?.  =>  ==  !=  <=  >=  &&  ||
        if match_two(text[0], text[1]): // <<  >>  +=  -=  *=  /=  %=  &=  |=  ^=
            bump twice; return kind

    if peek_byte() is in ONE:           // + - * / % & | ^ < > = ! ? . , : ; ( ) { } [ ] @ #
        return ONE[bump()]

    return recover_unknown()
```

### 5.7 String interpolation

The methods are in §5.5. The only one left is end-of-file recovery, which returns one missing closer per call.

```text
close_at_eof():
    frame = modes.pop()
    if no unterminated error has been reported at this offset:
        if frame == String: error_here(UnterminatedString)
        else:               error_here(UnclosedInterpolation)

    if frame == String: return synthetic(StringEnd, span_here())
    return synthetic(InterpEnd, span_here())
```

### 5.8 Attributes and the file attribute

These are covered by the `ONE` table. Separate methods are optional.

```text
lex_at():    bump(); return At
lex_hash():  bump(); return Hash
lex_bang():  bump(); return Bang       // only after != has been ruled out
```

### 5.9 Diagnostics and recovery

```text
error(span, kind):     diagnostics.push(Diag { severity: Error, kind, file, span, why: None, fix: None })
error_here(kind):      error(span_here(), kind)      // empty span at the cursor; consumes nothing
warn(span, kind):      diagnostics.push(Diag { severity: Warning, kind, file, span, why: None, fix: None })

synthetic(kind, span): return Token { kind, span }      // span is empty

recover_unknown():
    start = mark()
    c = bump()
    finish_utf8_scalar()                                 // one error per character
    if no InvalidUtf8 was reported at start.offset:
        error(span_from(start), UnknownChar { c })
    return Unknown
```

### 5.10 Debug and testing helpers

```text
span_text(span):    return slice(span.start.offset, span.end.offset)
token_text(token):  return span_text(token.span)

dump_tokens(tokens):
    out = ""
    for t in tokens:
        out += "{t.kind}({token_text(t)}) @ {t.span.start.line}:{t.span.start.col}\n"
    return out

dump_diagnostics(path):
    for d in diagnostics:
        Render(d, path, src)
```