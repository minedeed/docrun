use std::collections::BTreeSet;

/// Sentinel emitted by DocRun Notebook mode when stitching preceding blocks.
const NOTEBOOK_CTX_SENTINEL: &str = "__DOCRUN_NB_CTX_START__";

/// Result of preparing a raw user/tutorial code block for execution.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PreparedSnippet {
    /// Final runnable source code written to `main.<ext>`.
    pub code: String,
    /// Whether DocRun automatically wrapped or cleaned a partial snippet.
    pub wrapped: bool,
    /// Number of synthetic header lines prepended before the user's code
    /// (used to remap compiler error line numbers back to the user's editor).
    pub line_offset: usize,
    /// Short human-friendly note describing the auto-completion applied.
    pub note: Option<String>,
}

impl PreparedSnippet {
    fn unchanged(code: &str) -> Self {
        Self {
            code: code.to_string(),
            wrapped: false,
            line_offset: 0,
            note: None,
        }
    }
}

/// Automatically normalize & wrap partial code snippets so tutorial fragments
/// (without `main()`, `#include`, `package main`, `class Main`, non-`main` functions/methods,
/// bare expressions, top-level `await`, or REPL/`$` prompts) run out of the box.
/// Complete standalone programs are returned completely untouched.
pub fn prepare_snippet(lang_id: &str, raw_code: &str) -> PreparedSnippet {
    if raw_code.trim().is_empty() {
        return PreparedSnippet::unchanged(raw_code);
    }

    match lang_id.trim().to_lowercase().as_str() {
        "rust" | "rs" => prepare_rust(raw_code),
        "c" | "gcc" => prepare_c(raw_code),
        "cpp" | "c++" | "cc" | "cxx" => prepare_cpp(raw_code),
        "go" | "golang" => prepare_go(raw_code),
        "java" | "jdk" => prepare_java(raw_code),
        "zig" => prepare_zig(raw_code),
        "python" | "py" | "python3" => prepare_python(raw_code),
        "javascript" | "js" | "mjs" | "node" => prepare_js_or_ts(raw_code, false),
        "typescript" | "ts" | "tsx" => prepare_js_or_ts(raw_code, true),
        "ruby" | "rb" => prepare_ruby(raw_code),
        "bash" | "sh" | "shell" | "zsh" => prepare_bash(raw_code),
        _ => PreparedSnippet::unchanged(raw_code),
    }
}

/// Adjust compiler/interpreter stderr line numbers back to user snippet coordinates
/// when synthetic header lines were prepended.
pub fn remap_stderr_lines(stderr: &str, filename: &str, line_offset: usize) -> String {
    if line_offset == 0 || stderr.is_empty() {
        return stderr.to_string();
    }

    let mut out = String::with_capacity(stderr.len());
    let mut rest = stderr;
    let needle = format!("{filename}:");

    while let Some(pos) = rest.find(&needle) {
        out.push_str(&rest[..pos + needle.len()]);
        rest = &rest[pos + needle.len()..];

        let digits_len = rest.bytes().take_while(|b| b.is_ascii_digit()).count();
        if digits_len > 0 {
            if let Ok(line_no) = rest[..digits_len].parse::<usize>() {
                let mapped = line_no.saturating_sub(line_offset).max(1);
                out.push_str(&mapped.to_string());
                rest = &rest[digits_len..];
                continue;
            }
        }
    }
    out.push_str(rest);
    out
}

// ---------------------------------------------------------------------------
// Shared Helpers
// ---------------------------------------------------------------------------

/// Pick the most intuitive zero-argument entry function when a snippet defines
/// one or more functions without a `main` or top-level executable statements.
fn pick_preferred_entry<'a, T>(candidates: &'a [T], name_of: impl Fn(&T) -> &str) -> Option<&'a T> {
    if candidates.is_empty() {
        return None;
    }
    const PREFERRED: &[&str] = &[
        "run", "demo", "example", "test", "solve", "start", "app", "execute", "entry",
    ];
    for pref in PREFERRED {
        if let Some(found) = candidates
            .iter()
            .find(|c| name_of(c).eq_ignore_ascii_case(pref))
        {
            return Some(found);
        }
    }
    // Helper functions are typically placed above the main entry function.
    candidates.last()
}

fn is_valid_ident(s: &str) -> bool {
    let mut chars = s.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !(first.is_ascii_alphabetic() || first == '_') {
        return false;
    }
    chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

fn is_only_comments_or_blank(code: &str, hash_comments: bool) -> bool {
    let mut in_block_comment = false;
    for line in code.lines() {
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        if in_block_comment {
            if let Some(end) = t.find("*/") {
                in_block_comment = false;
                if !t[end + 2..].trim().is_empty() {
                    return false;
                }
            }
            continue;
        }
        if hash_comments && t.starts_with('#') {
            continue;
        }
        if !hash_comments && t.starts_with("//") {
            continue;
        }
        if !hash_comments && t.starts_with("/*") {
            if let Some(end) = t[2..].find("*/") {
                if !t[2 + end + 2..].trim().is_empty() {
                    return false;
                }
            } else {
                in_block_comment = true;
            }
            continue;
        }
        return false;
    }
    true
}

/// Split parameter list by top-level commas (ignoring commas inside `<>`, `()`, `[]`, `{}`).
fn split_top_level_params(params: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let mut cur = String::new();
    let mut depth = 0i32;
    let mut in_single = false;
    let mut in_double = false;
    let chars: Vec<char> = params.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if in_single {
            cur.push(c);
            if c == '\\' && i + 1 < chars.len() {
                i += 1;
                cur.push(chars[i]);
            } else if c == '\'' {
                in_single = false;
            }
            i += 1;
            continue;
        }
        if in_double {
            cur.push(c);
            if c == '\\' && i + 1 < chars.len() {
                i += 1;
                cur.push(chars[i]);
            } else if c == '"' {
                in_double = false;
            }
            i += 1;
            continue;
        }
        match c {
            '\'' => {
                in_single = true;
                cur.push(c);
            }
            '"' => {
                in_double = true;
                cur.push(c);
            }
            '(' | '[' | '{' | '<' => {
                depth += 1;
                cur.push(c);
            }
            ')' | ']' | '}' | '>' => {
                depth = (depth - 1).max(0);
                cur.push(c);
            }
            ',' if depth == 0 => {
                let p = cur.trim();
                if !p.is_empty() {
                    parts.push(p.to_string());
                }
                cur.clear();
            }
            _ => cur.push(c),
        }
        i += 1;
    }
    let p = cur.trim();
    if !p.is_empty() {
        parts.push(p.to_string());
    }
    parts
}

/// Return true if parameter string has zero required arguments (empty, `void`, or all defaults).
fn params_callable_without_args(params: &str, allow_void: bool, allow_defaults: bool) -> bool {
    let trimmed = params.trim();
    if trimmed.is_empty() {
        return true;
    }
    if allow_void && trimmed == "void" {
        return true;
    }
    if !allow_defaults {
        return false;
    }
    let parts = split_top_level_params(trimmed);
    !parts.is_empty()
        && parts.iter().all(|p| {
            let t = p.trim();
            t.contains('=') || t.starts_with('*') || t.starts_with("...")
        })
}

fn brace_delta(line: &str) -> i32 {
    let mut delta = 0i32;
    let mut in_str = false;
    let mut in_char = false;
    let mut escaped = false;
    let chars: Vec<char> = line.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if !in_str && !in_char && c == '/' && i + 1 < chars.len() && chars[i + 1] == '/' {
            break;
        }
        if in_str {
            if escaped {
                escaped = false;
            } else if c == '\\' {
                escaped = true;
            } else if c == '"' {
                in_str = false;
            }
        } else if in_char {
            if escaped {
                escaped = false;
            } else if c == '\\' {
                escaped = true;
            } else if c == '\'' {
                in_char = false;
            }
        } else if c == '"' {
            in_str = true;
        } else if c == '\'' {
            // Avoid treating Rust lifetimes like `'a` as char literals
            if i + 2 < chars.len() && (chars[i + 2] == '\'' || chars[i + 1] == '\\') {
                in_char = true;
            }
        } else if c == '{' {
            delta += 1;
        } else if c == '}' {
            delta -= 1;
        }
        i += 1;
    }
    delta
}

/// Compute net delimiter depth (`()`, `[]`, `{}`) across lines, ignoring comments and strings.
fn delimiter_delta(line: &str, hash_comments: bool) -> i32 {
    let mut delta = 0i32;
    let mut in_single = false;
    let mut in_double = false;
    let mut in_backtick = false;
    let mut escaped = false;
    let chars: Vec<char> = line.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if !in_single && !in_double && !in_backtick {
            if hash_comments && c == '#' {
                break;
            }
            if !hash_comments && c == '/' && i + 1 < chars.len() && chars[i + 1] == '/' {
                break;
            }
        }
        if in_single || in_double || in_backtick {
            if escaped {
                escaped = false;
            } else if c == '\\' {
                escaped = true;
            } else if in_single && c == '\'' {
                in_single = false;
            } else if in_double && c == '"' {
                in_double = false;
            } else if in_backtick && c == '`' {
                in_backtick = false;
            }
        } else {
            match c {
                '\'' => in_single = true,
                '"' => in_double = true,
                '`' if !hash_comments => in_backtick = true,
                '(' | '[' | '{' => delta += 1,
                ')' | ']' | '}' => delta -= 1,
                _ => {}
            }
        }
        i += 1;
    }
    delta
}

fn has_top_level_assignment(s: &str) -> bool {
    let chars: Vec<char> = s.chars().collect();
    let mut depth = 0i32;
    let mut in_single = false;
    let mut in_double = false;
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if in_single {
            if c == '\\' {
                i += 2;
                continue;
            }
            if c == '\'' {
                in_single = false;
            }
            i += 1;
            continue;
        }
        if in_double {
            if c == '\\' {
                i += 2;
                continue;
            }
            if c == '"' {
                in_double = false;
            }
            i += 1;
            continue;
        }
        match c {
            '\'' => in_single = true,
            '"' => in_double = true,
            '(' | '[' | '{' => depth += 1,
            ')' | ']' | '}' => depth -= 1,
            '=' if depth == 0 => {
                let prev = i.checked_sub(1).and_then(|k| chars.get(k)).copied();
                let next = chars.get(i + 1).copied();
                // Allow `==`, `!=`, `<=`, `>=`, `=>`, `:=`
                let is_non_assign = matches!(prev, Some('!' | '<' | '>' | '=' | ':'))
                    || matches!(next, Some('=' | '>'));
                if !is_non_assign {
                    return true;
                }
            }
            _ => {}
        }
        i += 1;
    }
    false
}

/// Find the index of the last non-empty, non-comment line after an optional Notebook sentinel,
/// ensuring all lines before it have balanced delimiter depth == 0.
fn find_trailing_expr_line_index(lines: &[&str], hash_comments: bool) -> Option<usize> {
    // Only inspect lines after the Notebook context sentinel if one exists
    let start_idx = lines
        .iter()
        .rposition(|l| l.contains(NOTEBOOK_CTX_SENTINEL))
        .map(|i| i + 1)
        .unwrap_or(0);

    let last_idx = (start_idx..lines.len()).rev().find(|&idx| {
        let t = lines[idx].trim();
        if t.is_empty() {
            return false;
        }
        if hash_comments && t.starts_with('#') {
            return false;
        }
        if !hash_comments && (t.starts_with("//") || t.starts_with("/*")) {
            return false;
        }
        true
    })?;

    // Must be at top-level indentation (column 0)
    if lines[last_idx].starts_with(' ') || lines[last_idx].starts_with('\t') {
        return None;
    }

    // Delimiters before `last_idx` must be balanced at depth 0, and `last_idx` itself balanced
    let mut depth = 0i32;
    for line in &lines[..last_idx] {
        depth += delimiter_delta(line, hash_comments);
    }
    if depth != 0 {
        return None;
    }
    if delimiter_delta(lines[last_idx], hash_comments) != 0 {
        return None;
    }

    Some(last_idx)
}

// ---------------------------------------------------------------------------
// Rust
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
enum RustReturnKind {
    Unit,
    Value,
    ResultUnit,
    ResultValue,
}

#[derive(Debug, Clone)]
struct RustFnInfo {
    name: String,
    is_zero_arg: bool,
    is_generic: bool,
    is_async: bool,
    is_test: bool,
    return_kind: RustReturnKind,
}

fn prepare_rust(raw: &str) -> PreparedSnippet {
    if has_rust_main(raw) {
        return PreparedSnippet::unchanged(raw);
    }

    let mut crate_attrs = Vec::new();
    let mut rest_lines = Vec::new();
    for line in raw.lines() {
        if line.trim_start().starts_with("#![") {
            crate_attrs.push(line);
        } else {
            rest_lines.push(line);
        }
    }

    let (top_items, body_lines, fns) = split_rust_top_level(&rest_lines);
    let body = body_lines.join("\n");
    let trimmed_body = body.trim();
    let has_body = !is_only_comments_or_blank(trimmed_body, false);

    // Case 1: Only top-level items (e.g. `fn demo() { ... }`, `#[test] fn ...`, `struct ...`)
    if !has_body && !top_items.is_empty() {
        let test_fns: Vec<&RustFnInfo> = fns
            .iter()
            .filter(|f| f.is_test && f.is_zero_arg && !f.is_generic && !f.is_async)
            .collect();

        let mut header = String::new();
        for attr in &crate_attrs {
            header.push_str(attr);
            header.push('\n');
        }
        for item in &top_items {
            header.push_str(item);
            header.push('\n');
        }

        if !test_fns.is_empty() {
            let needs_result = test_fns.iter().any(|f| {
                matches!(
                    f.return_kind,
                    RustReturnKind::ResultUnit | RustReturnKind::ResultValue
                )
            });
            if needs_result {
                header.push_str("\nfn main() -> Result<(), Box<dyn std::error::Error>> {\n");
            } else {
                header.push_str("\nfn main() {\n");
            }
            for f in &test_fns {
                match f.return_kind {
                    RustReturnKind::Unit => {
                        header.push_str(&format!("    {}();\n", f.name));
                    }
                    RustReturnKind::Value => {
                        header.push_str(&format!("    let _ = {}();\n", f.name));
                    }
                    RustReturnKind::ResultUnit | RustReturnKind::ResultValue => {
                        header.push_str(&format!("    {}()?;\n", f.name));
                    }
                }
                header.push_str(&format!("    println!(\"test {} ... ok\");\n", f.name));
            }
            if needs_result {
                header.push_str("    Ok(())\n");
            }
            header.push_str("}\n");

            return PreparedSnippet {
                code: header,
                wrapped: true,
                line_offset: 0,
                note: Some("已自动补全 fn main() 并运行 #[test] 函数".into()),
            };
        }

        let zero_arg_fns: Vec<&RustFnInfo> = fns
            .iter()
            .filter(|f| f.is_zero_arg && !f.is_generic && !f.is_async)
            .collect();

        if let Some(entry) = pick_preferred_entry(&zero_arg_fns, |f| &f.name) {
            match entry.return_kind {
                RustReturnKind::Unit => {
                    header.push_str(&format!("\nfn main() {{\n    {}();\n}}\n", entry.name));
                }
                RustReturnKind::Value => {
                    header.push_str(&format!(
                        "\nfn main() {{\n    println!(\"{{:?}}\", {}());\n}}\n",
                        entry.name
                    ));
                }
                RustReturnKind::ResultUnit => {
                    header.push_str(&format!(
                        "\nfn main() -> Result<(), Box<dyn std::error::Error>> {{\n    {}()?;\n    Ok(())\n}}\n",
                        entry.name
                    ));
                }
                RustReturnKind::ResultValue => {
                    header.push_str(&format!(
                        "\nfn main() -> Result<(), Box<dyn std::error::Error>> {{\n    println!(\"{{:?}}\", {}()?);\n    Ok(())\n}}\n",
                        entry.name
                    ));
                }
            }
            return PreparedSnippet {
                code: header,
                wrapped: true,
                line_offset: 0,
                note: Some(format!("已自动补全 fn main() 并调用 {}()", entry.name)),
            };
        }

        // Only declarations / parameterized functions -> generate empty main for compile-check
        header.push_str("\nfn main() {}\n");
        return PreparedSnippet {
            code: header,
            wrapped: true,
            line_offset: 0,
            note: Some("已自动补全 fn main()（代码片段仅含声明，无零参可调用函数）".into()),
        };
    }

    if !has_body {
        return PreparedSnippet::unchanged(raw);
    }

    let mut prefix = String::new();
    let mut offset = 0usize;
    for attr in &crate_attrs {
        prefix.push_str(attr);
        prefix.push('\n');
        offset += 1;
    }
    for item in &top_items {
        prefix.push_str(item);
        prefix.push('\n');
        offset += 1;
    }

    // Case 2: Single bare expression (e.g. `2 + 40` or `(1..=5).sum::<i32>()`) -> print Debug!
    if is_single_rust_expression(trimmed_body) {
        prefix.push_str("fn main() {\n    println!(\"{:?}\", {\n");
        offset += 2;
        let code = format!("{prefix}{body}\n    }});\n}}\n");
        return PreparedSnippet {
            code,
            wrapped: true,
            line_offset: offset,
            note: Some("已自动补全 fn main() 并打印表达式结果".into()),
        };
    }

    let uses_try_op = contains_try_operator(trimmed_body) && !contains_bare_return(trimmed_body);
    let print_trailing =
        !rust_body_has_output(trimmed_body) && rust_ends_with_printable_expr(trimmed_body);

    let (code, note) = match (uses_try_op, print_trailing) {
        (true, true) => {
            prefix.push_str(
                "fn main() -> Result<(), Box<dyn std::error::Error>> {\n    let __docrun_val = {\n",
            );
            offset += 2;
            (
                format!(
                    "{prefix}{body}\n    }};\n    println!(\"{{:?}}\", __docrun_val);\n    Ok(())\n}}\n"
                ),
                "已自动补全 fn main() -> Result 并打印末尾表达式结果",
            )
        }
        (true, false) => {
            prefix.push_str(
                "fn main() -> Result<(), Box<dyn std::error::Error>> {\n    let _ = {\n",
            );
            offset += 2;
            (
                format!("{prefix}{body}\n    }};\n    Ok(())\n}}\n"),
                "已自动补全 fn main() -> Result 包装 Rust 片段",
            )
        }
        (false, true) => {
            prefix.push_str("fn main() {\n    let __docrun_val = {\n");
            offset += 2;
            (
                format!("{prefix}{body}\n    }};\n    println!(\"{{:?}}\", __docrun_val);\n}}\n"),
                "已自动补全 fn main() 并打印末尾表达式结果",
            )
        }
        (false, false) => {
            prefix.push_str("fn main() {\n    let _ = {\n");
            offset += 2;
            (
                format!("{prefix}{body}\n    }};\n}}\n"),
                "已自动补全 fn main() 包装 Rust 片段",
            )
        }
    };

    PreparedSnippet {
        code,
        wrapped: true,
        line_offset: offset,
        note: Some(note.into()),
    }
}

fn split_rust_top_level<'a>(lines: &[&'a str]) -> (Vec<&'a str>, Vec<&'a str>, Vec<RustFnInfo>) {
    let mut top = Vec::new();
    let mut body = Vec::new();
    let mut fns = Vec::new();

    let mut i = 0;
    while i < lines.len() {
        let line = lines[i];
        let trimmed = line.trim();

        // Collect outer attributes `#[...]` that may precede a top-level item
        if trimmed.starts_with("#[") && !trimmed.starts_with("#![") {
            let attr_start = i;
            let mut attrs = Vec::new();
            let mut has_test_attr = false;
            while i < lines.len() && lines[i].trim().starts_with("#[") {
                let at = lines[i].trim();
                if at == "#[test]" || at.starts_with("#[test]") {
                    has_test_attr = true;
                } else {
                    attrs.push(lines[i]);
                }
                i += 1;
            }
            if i < lines.len() && is_rust_top_level_item_start(lines[i].trim()) {
                let item_line = lines[i];
                if let Some(mut info) = parse_rust_fn_header(item_line.trim()) {
                    info.is_test = has_test_attr;
                    fns.push(info);
                }
                top.extend(attrs);
                let consumed = consume_rust_item(lines, i, &mut top);
                i = consumed;
            } else {
                // Not attached to a top-level item; put original lines in body
                body.extend_from_slice(&lines[attr_start..i]);
            }
            continue;
        }

        if is_rust_top_level_item_start(trimmed) {
            if let Some(info) = parse_rust_fn_header(trimmed) {
                fns.push(info);
            }
            i = consume_rust_item(lines, i, &mut top);
            continue;
        }

        body.push(line);
        i += 1;
    }

    (top, body, fns)
}

fn is_rust_top_level_item_start(trimmed: &str) -> bool {
    if trimmed.is_empty() || trimmed.starts_with("//") || trimmed.starts_with("/*") {
        return false;
    }
    let s = strip_rust_visibility(trimmed);
    let prefixes = [
        "use ",
        "extern crate ",
        "fn ",
        "async fn ",
        "unsafe fn ",
        "const fn ",
        "extern \"C\" fn ",
        "struct ",
        "enum ",
        "union ",
        "trait ",
        "unsafe trait ",
        "impl ",
        "impl<",
        "unsafe impl ",
        "type ",
        "mod ",
        "macro_rules!",
    ];
    prefixes.iter().any(|p| s.starts_with(p))
}

fn strip_rust_visibility(trimmed: &str) -> &str {
    if let Some(rest) = trimmed.strip_prefix("pub(") {
        if let Some(close) = rest.find(')') {
            return rest[close + 1..].trim_start();
        }
    }
    if let Some(rest) = trimmed.strip_prefix("pub ") {
        return rest.trim_start();
    }
    trimmed
}

fn consume_rust_item<'a>(lines: &[&'a str], start: usize, out: &mut Vec<&'a str>) -> usize {
    let first = lines[start];
    let trimmed = first.trim();
    out.push(first);
    let mut i = start + 1;

    // Single-line semicolon-terminated item (`use std::fmt;`, `type X = i32;`, `struct Unit;`)
    let mut depth = brace_delta(first);
    let mut saw_open = first.contains('{');
    if !saw_open && trimmed.ends_with(';') {
        return i;
    }
    if saw_open && depth == 0 {
        return i;
    }

    while i < lines.len() {
        let nl = lines[i];
        if nl.contains('{') {
            saw_open = true;
        }
        depth += brace_delta(nl);
        out.push(nl);
        i += 1;
        if saw_open && depth <= 0 {
            break;
        }
        if !saw_open && nl.trim_end().ends_with(';') {
            break;
        }
    }
    i
}

fn parse_rust_fn_header(trimmed: &str) -> Option<RustFnInfo> {
    let mut s = strip_rust_visibility(trimmed);
    let mut is_async = false;
    loop {
        if let Some(r) = s.strip_prefix("async ") {
            is_async = true;
            s = r.trim_start();
        } else if let Some(r) = s.strip_prefix("unsafe ") {
            s = r.trim_start();
        } else if let Some(r) = s.strip_prefix("const ") {
            s = r.trim_start();
        } else if let Some(r) = s.strip_prefix("extern \"C\" ") {
            s = r.trim_start();
        } else {
            break;
        }
    }
    let after_fn = s.strip_prefix("fn ")?.trim_start();
    let open_paren = after_fn.find('(')?;
    let name_part = after_fn[..open_paren].trim();
    let is_generic = name_part.contains('<');
    let name = name_part.split('<').next()?.trim();
    if !is_valid_ident(name) {
        return None;
    }
    let close_paren = after_fn[open_paren + 1..].find(')')? + open_paren + 1;
    let params = after_fn[open_paren + 1..close_paren].trim();
    let is_zero_arg = params.is_empty();

    let after_params = after_fn[close_paren + 1..].trim();
    let ret_section = after_params
        .split('{')
        .next()
        .unwrap_or("")
        .split("where")
        .next()
        .unwrap_or("")
        .trim();

    let return_kind = if let Some(ret_ty) = ret_section.strip_prefix("->") {
        let ty = ret_ty.trim();
        if ty.is_empty() || ty == "()" {
            RustReturnKind::Unit
        } else if ty.starts_with("Result<") || ty.starts_with("std::io::Result<") || ty.starts_with("io::Result<") {
            let inner = ty
                .split_once('<')
                .map(|(_, r)| r.trim())
                .unwrap_or("");
            if inner.starts_with("()") {
                RustReturnKind::ResultUnit
            } else {
                RustReturnKind::ResultValue
            }
        } else {
            RustReturnKind::Value
        }
    } else {
        RustReturnKind::Unit
    };

    Some(RustFnInfo {
        name: name.to_string(),
        is_zero_arg,
        is_generic,
        is_async,
        is_test: false,
        return_kind,
    })
}

fn has_rust_main(code: &str) -> bool {
    for line in code.lines() {
        let trimmed = line.trim_start();
        if trimmed.starts_with("//") {
            continue;
        }
        if let Some(idx) = trimmed.find("fn main") {
            let after = trimmed[idx + "fn main".len()..].trim_start();
            if after.starts_with('(') {
                return true;
            }
        }
    }
    false
}

fn is_single_rust_expression(trimmed: &str) -> bool {
    if trimmed.contains('\n') || trimmed.ends_with(';') || trimmed.ends_with('}') {
        return false;
    }
    let lowered_starts = [
        "let ", "const ", "static ", "fn ", "struct ", "enum ", "trait ", "impl ", "use ",
        "mod ", "type ", "for ", "while ", "loop ", "if ", "match ", "println!", "print!",
        "eprintln!", "eprint!", "dbg!", "assert", "panic!",
    ];
    !lowered_starts.iter().any(|p| trimmed.starts_with(p))
}

fn rust_body_has_output(body: &str) -> bool {
    body.contains("println!")
        || body.contains("print!")
        || body.contains("eprintln!")
        || body.contains("eprint!")
        || body.contains("dbg!")
        || body.contains("assert")
}

fn rust_ends_with_printable_expr(body: &str) -> bool {
    let lines: Vec<&str> = body.lines().collect();
    let Some(last_line) = lines
        .iter()
        .rev()
        .map(|l| l.trim())
        .find(|t| !t.is_empty() && !t.starts_with("//"))
    else {
        return false;
    };
    if last_line.ends_with(';') || last_line.ends_with('}') || last_line.ends_with('{') {
        return false;
    }
    let non_expr_starts = [
        "let ", "const ", "static ", "for ", "while ", "loop ", "if ", "match ", "return",
    ];
    !non_expr_starts.iter().any(|p| last_line.starts_with(p))
}

fn contains_try_operator(code: &str) -> bool {
    // Detect `?` outside simple string literals and line comments
    for line in code.lines() {
        let mut in_str = false;
        let mut escaped = false;
        let chars: Vec<char> = line.chars().collect();
        let mut i = 0;
        while i < chars.len() {
            let c = chars[i];
            if !in_str && c == '/' && i + 1 < chars.len() && chars[i + 1] == '/' {
                break;
            }
            if in_str {
                if escaped {
                    escaped = false;
                } else if c == '\\' {
                    escaped = true;
                } else if c == '"' {
                    in_str = false;
                }
            } else if c == '"' {
                in_str = true;
            } else if c == '?' {
                return true;
            }
            i += 1;
        }
    }
    false
}

fn contains_bare_return(code: &str) -> bool {
    code.lines().any(|l| {
        let t = l.trim();
        t == "return;" || t.starts_with("return ;")
    })
}

// ---------------------------------------------------------------------------
// C and C++
// ---------------------------------------------------------------------------

const C_STD_HEADERS: &str = "\
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <stdbool.h>
#include <string.h>
#include <ctype.h>
#include <math.h>
#include <limits.h>
";

const C_PRINT_HELPER: &str = "\
static inline void __docrun_p_ll(long long v) { printf(\"%lld\\n\", v); }
static inline void __docrun_p_ull(unsigned long long v) { printf(\"%llu\\n\", v); }
static inline void __docrun_p_dbl(double v) { printf(\"%g\\n\", v); }
static inline void __docrun_p_str(const char *v) { printf(\"%s\\n\", v ? v : \"(null)\"); }
static inline void __docrun_p_bool(_Bool v) { printf(\"%s\\n\", v ? \"true\" : \"false\"); }
static inline void __docrun_p_ptr(const void *v) { printf(\"%p\\n\", v); }
#define __docrun_print(x) _Generic((x), \\
    _Bool: __docrun_p_bool, \\
    char: __docrun_p_ll, \\
    signed char: __docrun_p_ll, \\
    unsigned char: __docrun_p_ull, \\
    short: __docrun_p_ll, \\
    unsigned short: __docrun_p_ull, \\
    int: __docrun_p_ll, \\
    unsigned int: __docrun_p_ull, \\
    long: __docrun_p_ll, \\
    unsigned long: __docrun_p_ull, \\
    long long: __docrun_p_ll, \\
    unsigned long long: __docrun_p_ull, \\
    float: __docrun_p_dbl, \\
    double: __docrun_p_dbl, \\
    char *: __docrun_p_str, \\
    const char *: __docrun_p_str, \\
    default: __docrun_p_ptr)(x)
";

const CPP_STD_HEADERS: &str = "\
#include <iostream>
#include <vector>
#include <string>
#include <algorithm>
#include <map>
#include <unordered_map>
#include <set>
#include <unordered_set>
#include <queue>
#include <stack>
#include <cmath>
#include <numeric>
#include <iomanip>
#include <sstream>
#include <memory>
#include <functional>
#include <array>
#include <tuple>
#include <optional>
#include <type_traits>
#include <cstdio>
#include <cstdlib>
#include <cstring>
using namespace std;
";

const CPP_PRINT_HELPER: &str = "\
template <typename T, typename = void>
struct __docrun_streamable : std::false_type {};
template <typename T>
struct __docrun_streamable<T, std::void_t<decltype(std::cout << std::declval<const T&>())>> : std::true_type {};
template <typename T>
inline void __docrun_print(const T& v) {
    if constexpr (__docrun_streamable<T>::value) {
        std::cout << std::boolalpha << v << std::endl;
    }
}
template <typename T>
inline void __docrun_print(const std::vector<T>& vec) {
    std::cout << \"[\";
    for (size_t i = 0; i < vec.size(); ++i) {
        if (i > 0) std::cout << \", \";
        if constexpr (__docrun_streamable<T>::value) {
            std::cout << std::boolalpha << vec[i];
        }
    }
    std::cout << \"]\" << std::endl;
}
";

#[derive(Debug, Clone)]
struct CLikeFnInfo {
    name: String,
    return_type: String,
    is_zero_arg: bool,
}

#[derive(Debug, Clone)]
struct CppClassMethodInfo {
    class_name: String,
    method_name: String,
    is_static: bool,
}

fn has_c_like_main(code: &str) -> bool {
    for line in code.lines() {
        let t = line.trim_start();
        if t.starts_with("//") || t.starts_with("/*") || t.starts_with('*') || t.starts_with('#') {
            continue;
        }
        if let Some(pos) = t.find("main") {
            let before_ok = pos == 0
                || !t.as_bytes()[pos - 1].is_ascii_alphanumeric()
                    && t.as_bytes()[pos - 1] != b'_';
            let after = t[pos + 4..].trim_start();
            if before_ok && after.starts_with('(') {
                return true;
            }
        }
    }
    false
}

fn prepare_c(raw: &str) -> PreparedSnippet {
    let has_include = raw.lines().any(|l| l.trim_start().starts_with("#include"));
    if has_c_like_main(raw) {
        if has_include {
            return PreparedSnippet::unchanged(raw);
        }
        // Complete main() but missing standard `#include` headers -> prepend headers + `#line 1`!
        let code = format!("{C_STD_HEADERS}#line 1 \"main.c\"\n{raw}\n");
        return PreparedSnippet {
            code,
            wrapped: true,
            line_offset: 0, // `#line 1` remaps compiler diagnostics natively!
            note: Some("已自动补全 C 标准头文件".into()),
        };
    }

    let (top_decls, body_stmts, fns, _) = split_c_like_top_level(raw, false);
    let body_trimmed = body_stmts.trim();
    let has_body = !is_only_comments_or_blank(body_trimmed, false);

    // Case 1: Function-only snippet without main() -> auto-invoke preferred zero-arg function!
    if !has_body {
        let zero_arg_fns: Vec<&CLikeFnInfo> = fns.iter().filter(|f| f.is_zero_arg).collect();
        if let Some(entry) = pick_preferred_entry(&zero_arg_fns, |f| &f.name) {
            let is_void = is_c_void_return(&entry.return_type);
            let printable = !is_void && is_c_printable_return(&entry.return_type);
            let mut out = String::new();
            out.push_str(C_STD_HEADERS);
            if printable {
                out.push_str(C_PRINT_HELPER);
            }
            if !top_decls.trim().is_empty() {
                out.push_str("#line 1 \"main.c\"\n");
                out.push_str(&top_decls);
                out.push('\n');
            }
            out.push_str("int main(void) {\n");
            if printable {
                out.push_str(&format!("    __docrun_print({}());\n", entry.name));
            } else {
                out.push_str(&format!("    {}();\n", entry.name));
            }
            out.push_str("    return 0;\n}\n");
            return PreparedSnippet {
                code: out,
                wrapped: true,
                line_offset: 0,
                note: Some(format!("已自动补全 int main() 并调用 {}()", entry.name)),
            };
        }
    }

    // Case 2: Single bare expression (e.g. `2 + 40`, `sqrt(16.0)`) -> auto print!
    if has_body && is_single_c_like_expression(body_trimmed, false) {
        let mut out = String::new();
        out.push_str(C_STD_HEADERS);
        out.push_str(C_PRINT_HELPER);
        if !top_decls.trim().is_empty() {
            out.push_str(&top_decls);
            out.push('\n');
        }
        out.push_str("int main(void) {\n");
        out.push_str("#line 1 \"main.c\"\n");
        out.push_str(&format!("    __docrun_print({body_trimmed});\n"));
        out.push_str("    return 0;\n}\n");
        return PreparedSnippet {
            code: out,
            wrapped: true,
            line_offset: 0,
            note: Some("已自动补全 C 标准头文件、main() 并打印表达式结果".into()),
        };
    }

    let mut out = String::new();
    out.push_str(C_STD_HEADERS);
    if !top_decls.trim().is_empty() {
        out.push_str(&top_decls);
        out.push('\n');
    }
    out.push_str("int main(void) {\n");
    out.push_str("#line 1 \"main.c\"\n");
    if has_body {
        out.push_str(&body_stmts);
        if !body_stmts.ends_with('\n') {
            out.push('\n');
        }
    }
    out.push_str("    return 0;\n}\n");

    PreparedSnippet {
        code: out,
        wrapped: true,
        line_offset: 0, // `#line 1` tells GCC/Clang the exact original line numbers
        note: Some("已自动补全 C 标准头文件与 int main()".into()),
    }
}

fn prepare_cpp(raw: &str) -> PreparedSnippet {
    let has_include = raw.lines().any(|l| l.trim_start().starts_with("#include"));
    if has_c_like_main(raw) {
        if has_include {
            return PreparedSnippet::unchanged(raw);
        }
        let code = format!("{CPP_STD_HEADERS}#line 1 \"main.cpp\"\n{raw}\n");
        return PreparedSnippet {
            code,
            wrapped: true,
            line_offset: 0,
            note: Some("已自动补全 C++ 标准头文件与 using namespace std".into()),
        };
    }

    let (top_decls, body_stmts, fns, class_methods) = split_c_like_top_level(raw, true);
    let body_trimmed = body_stmts.trim();
    let has_body = !is_only_comments_or_blank(body_trimmed, false);

    // Case 1: Function-only or class-only snippet without main()
    if !has_body {
        let zero_arg_fns: Vec<&CLikeFnInfo> = fns.iter().filter(|f| f.is_zero_arg).collect();
        if let Some(entry) = pick_preferred_entry(&zero_arg_fns, |f| &f.name) {
            let mut out = String::new();
            out.push_str(CPP_STD_HEADERS);
            out.push_str(CPP_PRINT_HELPER);
            if !top_decls.trim().is_empty() {
                out.push_str("#line 1 \"main.cpp\"\n");
                out.push_str(&top_decls);
                out.push('\n');
            }
            out.push_str("int main() {\n");
            out.push_str(&format!(
                "    if constexpr (std::is_void_v<decltype({name}())>) {{ {name}(); }} else {{ __docrun_print({name}()); }}\n",
                name = entry.name
            ));
            out.push_str("    return 0;\n}\n");
            return PreparedSnippet {
                code: out,
                wrapped: true,
                line_offset: 0,
                note: Some(format!("已自动补全 int main() 并调用 {}()", entry.name)),
            };
        }

        if let Some(cm) = pick_preferred_entry(&class_methods, |m| &m.method_name) {
            let mut out = String::new();
            out.push_str(CPP_STD_HEADERS);
            out.push_str(CPP_PRINT_HELPER);
            if !top_decls.trim().is_empty() {
                out.push_str("#line 1 \"main.cpp\"\n");
                out.push_str(&top_decls);
                out.push('\n');
            }
            out.push_str("int main() {\n");
            if cm.is_static {
                out.push_str(&format!(
                    "    if constexpr (std::is_void_v<decltype({cls}::{m}())>) {{ {cls}::{m}(); }} else {{ __docrun_print({cls}::{m}()); }}\n",
                    cls = cm.class_name,
                    m = cm.method_name
                ));
            } else {
                out.push_str(&format!(
                    "    {cls} __docrun_obj;\n    if constexpr (std::is_void_v<decltype(__docrun_obj.{m}())>) {{ __docrun_obj.{m}(); }} else {{ __docrun_print(__docrun_obj.{m}()); }}\n",
                    cls = cm.class_name,
                    m = cm.method_name
                ));
            }
            out.push_str("    return 0;\n}\n");
            return PreparedSnippet {
                code: out,
                wrapped: true,
                line_offset: 0,
                note: Some(format!(
                    "已自动补全 int main() 并调用 {}::{}()",
                    cm.class_name, cm.method_name
                )),
            };
        }
    }

    // Case 2: Single bare C++ expression (e.g. `2 + 40`, `string("hi") + "!"`)
    if has_body && is_single_c_like_expression(body_trimmed, true) {
        let mut out = String::new();
        out.push_str(CPP_STD_HEADERS);
        out.push_str(CPP_PRINT_HELPER);
        if !top_decls.trim().is_empty() {
            out.push_str(&top_decls);
            out.push('\n');
        }
        out.push_str("int main() {\n");
        out.push_str("#line 1 \"main.cpp\"\n");
        out.push_str(&format!("    __docrun_print({body_trimmed});\n"));
        out.push_str("    return 0;\n}\n");
        return PreparedSnippet {
            code: out,
            wrapped: true,
            line_offset: 0,
            note: Some("已自动补全 C++ 标准头文件、main() 并打印表达式结果".into()),
        };
    }

    let mut out = String::new();
    out.push_str(CPP_STD_HEADERS);
    if !top_decls.trim().is_empty() {
        out.push_str(&top_decls);
        out.push('\n');
    }
    out.push_str("int main() {\n");
    out.push_str("#line 1 \"main.cpp\"\n");
    if has_body {
        out.push_str(&body_stmts);
        if !body_stmts.ends_with('\n') {
            out.push('\n');
        }
    }
    out.push_str("    return 0;\n}\n");

    PreparedSnippet {
        code: out,
        wrapped: true,
        line_offset: 0,
        note: Some("已自动补全 C++ 标准头文件、std 命名空间与 int main()".into()),
    }
}

/// Separate preprocessor directives (`#include`, `#define`), `using`, `typedef`, `struct`/`class`
/// definitions, and top-level helper functions from executable statements in C/C++ snippets.
fn split_c_like_top_level(
    raw: &str,
    is_cpp: bool,
) -> (String, String, Vec<CLikeFnInfo>, Vec<CppClassMethodInfo>) {
    let lines: Vec<&str> = raw.lines().collect();
    let mut top = Vec::new();
    let mut body = Vec::new();
    let mut fns = Vec::new();
    let mut class_methods = Vec::new();

    let mut i = 0;
    while i < lines.len() {
        let line = lines[i];
        let trimmed = line.trim();

        // Preprocessor directives stay at file scope
        if trimmed.starts_with('#') {
            top.push(line);
            i += 1;
            continue;
        }

        // `using namespace ...;` or `typedef ...;` (single-line)
        if trimmed.starts_with("using ")
            || (trimmed.starts_with("typedef ") && trimmed.ends_with(';'))
        {
            top.push(line);
            i += 1;
            continue;
        }

        // Top-level struct/class/enum definition or helper function definition with `{ ... }`
        let starts_type_def = trimmed.starts_with("struct ")
            || trimmed.starts_with("enum ")
            || (is_cpp
                && (trimmed.starts_with("class ")
                    || trimmed.starts_with("template")
                    || trimmed.starts_with("namespace ")));
        let parsed_fn = if !starts_type_def {
            parse_c_like_function_header(trimmed, is_cpp)
        } else {
            None
        };

        if starts_type_def || parsed_fn.is_some() {
            let mut block = vec![line];
            let mut depth = brace_delta(line);
            let mut saw_open = line.contains('{');
            i += 1;
            while i < lines.len() && (!saw_open || depth > 0) {
                let next_line = lines[i];
                if next_line.contains('{') {
                    saw_open = true;
                }
                depth += brace_delta(next_line);
                block.push(next_line);
                i += 1;
                // Stop if it turned out to be a forward declaration ending with `;` before `{`
                if !saw_open && next_line.trim_end().ends_with(';') {
                    break;
                }
            }
            if saw_open {
                if let Some(fn_info) = parsed_fn {
                    fns.push(fn_info);
                } else if is_cpp && (trimmed.starts_with("class ") || trimmed.starts_with("struct "))
                {
                    collect_cpp_class_zero_arg_methods(&block, &mut class_methods);
                }
                top.extend(block);
            } else {
                body.extend(block);
            }
            continue;
        }

        body.push(line);
        i += 1;
    }

    (top.join("\n"), body.join("\n"), fns, class_methods)
}

fn parse_c_like_function_header(trimmed: &str, is_cpp: bool) -> Option<CLikeFnInfo> {
    if trimmed.is_empty()
        || trimmed.starts_with("//")
        || trimmed.starts_with("/*")
        || trimmed.ends_with(';')
    {
        return None;
    }
    // Control-flow statements are NOT function definitions
    for kw in [
        "if", "else", "for", "while", "switch", "do", "try", "catch", "return", "struct", "class",
        "enum", "union", "namespace",
    ] {
        if trimmed == kw
            || trimmed.starts_with(&format!("{kw}("))
            || trimmed.starts_with(&format!("{kw} "))
        {
            return None;
        }
    }
    let open_paren = trimmed.find('(')?;
    let prefix = trimmed[..open_paren].trim();
    // Reject `=` BEFORE `(` (e.g., `int x = foo();` or `auto f = [](int x) {`),
    // while allowing default arguments INSIDE `(...)` (e.g., `int add(int a, int b = 10)`).
    if prefix.contains('=') || prefix.contains("<<") || prefix.contains(">>") {
        return None;
    }
    let close_paren = trimmed.rfind(')')?;
    if close_paren <= open_paren {
        return None;
    }
    let params = &trimmed[open_paren + 1..close_paren];
    let suffix = trimmed[close_paren + 1..].trim();
    let valid_suffix = suffix.is_empty()
        || suffix.starts_with('{')
        || suffix.starts_with("const")
        || suffix.starts_with("noexcept")
        || suffix.starts_with("override")
        || suffix.starts_with("final")
        || suffix.starts_with("->");
    if !valid_suffix {
        return None;
    }

    // Extract function name at the tail of `prefix` (handling `int *foo`, `int* foo`, `const string& bar`)
    let name_len = prefix
        .bytes()
        .rev()
        .take_while(|b| b.is_ascii_alphanumeric() || *b == b'_')
        .count();
    if name_len == 0 {
        return None;
    }
    let name_start = prefix.len() - name_len;
    let name = &prefix[name_start..];
    let return_type = prefix[..name_start].trim();
    if return_type.is_empty() || !is_valid_ident(name) {
        return None;
    }

    let is_zero_arg = params_callable_without_args(params, true, is_cpp);
    Some(CLikeFnInfo {
        name: name.to_string(),
        return_type: return_type.to_string(),
        is_zero_arg,
    })
}

fn collect_cpp_class_zero_arg_methods(block: &[&str], out: &mut Vec<CppClassMethodInfo>) {
    let first = block[0].trim();
    let is_struct = first.starts_with("struct ");
    let after_kw = first
        .strip_prefix("class ")
        .or_else(|| first.strip_prefix("struct "))
        .unwrap_or("")
        .trim();
    let class_name: String = after_kw
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || *c == '_')
        .collect();
    if !is_valid_ident(&class_name) {
        return;
    }

    // Check if class defines a non-default constructor (then we can't safely default-construct)
    let mut has_non_default_ctor = false;
    let mut has_default_ctor = false;
    let mut is_public = is_struct;
    let mut candidates = Vec::new();
    let mut depth = 0i32;

    for (idx, line) in block.iter().enumerate() {
        let t = line.trim();
        if idx == 0 {
            depth += brace_delta(line);
            continue;
        }
        if depth == 1 {
            if t.starts_with("public:") {
                is_public = true;
            } else if t.starts_with("private:") || t.starts_with("protected:") {
                is_public = false;
            } else {
                // Constructor check: `ClassName(...)`
                if let Some(rest) = t.strip_prefix(&class_name) {
                    let rt = rest.trim_start();
                    if let Some(after_open) = rt.strip_prefix('(') {
                        if let Some(close) = after_open.find(')') {
                            let params = &after_open[..close];
                            if params_callable_without_args(params, true, true) {
                                has_default_ctor = true;
                            } else {
                                has_non_default_ctor = true;
                            }
                        }
                    }
                } else if is_public {
                    if let Some(fn_info) = parse_c_like_function_header(t, true) {
                        if fn_info.is_zero_arg && fn_info.name != class_name {
                            let is_static = fn_info
                                .return_type
                                .split_whitespace()
                                .any(|w| w == "static");
                            candidates.push(CppClassMethodInfo {
                                class_name: class_name.clone(),
                                method_name: fn_info.name,
                                is_static,
                            });
                        }
                    }
                }
            }
        }
        depth += brace_delta(line);
    }

    let can_instantiate = !has_non_default_ctor || has_default_ctor;
    for c in candidates {
        if c.is_static || can_instantiate {
            out.push(c);
        }
    }
}

fn is_c_void_return(ret_type: &str) -> bool {
    let words: Vec<&str> = ret_type
        .split_whitespace()
        .filter(|w| !matches!(*w, "static" | "inline" | "extern" | "const" | "constexpr"))
        .collect();
    words.len() == 1 && words[0] == "void"
}

fn is_c_printable_return(ret_type: &str) -> bool {
    let t = ret_type.trim();
    if t.contains("struct ") || t.contains("union ") {
        return false;
    }
    true
}

fn is_single_c_like_expression(trimmed: &str, is_cpp: bool) -> bool {
    if trimmed.contains('\n')
        || trimmed.is_empty()
        || trimmed.starts_with("//")
        || trimmed.starts_with("/*")
        || trimmed.ends_with(';')
        || trimmed.ends_with('}')
    {
        return false;
    }
    if trimmed.contains("printf(")
        || trimmed.contains("puts(")
        || trimmed.contains("scanf(")
        || (is_cpp && (trimmed.contains("cout") || trimmed.contains("cerr") || trimmed.contains("cin")))
    {
        return false;
    }
    let stmt_starts = [
        "int ", "long ", "short ", "char ", "float ", "double ", "bool ", "void ", "unsigned ",
        "signed ", "const ", "static ", "auto ", "size_t ", "uint", "int8", "int16", "int32",
        "int64", "string ", "vector", "map", "set", "for ", "for(", "while ", "while(", "if ",
        "if(", "switch ", "do ", "return", "struct ", "class ", "enum ", "using ", "typedef ",
    ];
    if stmt_starts.iter().any(|p| trimmed.starts_with(p)) {
        return false;
    }
    !has_top_level_assignment(trimmed)
}

// ---------------------------------------------------------------------------
// Go
// ---------------------------------------------------------------------------

const GO_STD_PACKAGES: &[(&str, &str)] = &[
    ("fmt.", "fmt"),
    ("strings.", "strings"),
    ("strconv.", "strconv"),
    ("math.", "math"),
    ("sort.", "sort"),
    ("time.", "time"),
    ("os.", "os"),
    ("bytes.", "bytes"),
    ("regexp.", "regexp"),
    ("slices.", "slices"),
    ("maps.", "maps"),
    ("json.", "encoding/json"),
];

#[derive(Debug, Clone)]
struct GoFnInfo {
    name: String,
    is_zero_arg: bool,
    has_return: bool,
}

fn prepare_go(raw: &str) -> PreparedSnippet {
    let has_package = raw.lines().any(|l| l.trim_start().starts_with("package "));
    let has_main = raw.lines().any(|l| {
        let t = l.trim_start();
        t.starts_with("func main(") || t.starts_with("func main (")
    });

    if has_package && has_main {
        return PreparedSnippet::unchanged(raw);
    }

    let mut imports: BTreeSet<String> = BTreeSet::new();
    let mut top_decls = Vec::new();
    let mut body_stmts = Vec::new();
    let mut fns = Vec::new();

    let lines: Vec<&str> = raw.lines().collect();
    let mut i = 0;
    while i < lines.len() {
        let line = lines[i];
        let t = line.trim();
        if t.starts_with("package ") {
            i += 1;
            continue;
        }
        if t.starts_with("import (") {
            i += 1;
            while i < lines.len() && !lines[i].trim().starts_with(')') {
                let pkg = lines[i].trim().trim_matches('"');
                if !pkg.is_empty() {
                    imports.insert(pkg.to_string());
                }
                i += 1;
            }
            i += 1;
            continue;
        }
        if let Some(rest) = t.strip_prefix("import ") {
            let pkg = rest.trim().trim_matches('"');
            if !pkg.is_empty() {
                imports.insert(pkg.to_string());
            }
            i += 1;
            continue;
        }
        if t.starts_with("func ") || t.starts_with("type ") {
            if let Some(info) = parse_go_func_header(t) {
                fns.push(info);
            }
            let mut depth = brace_delta(line);
            let mut saw_open = line.contains('{');
            top_decls.push(line);
            i += 1;
            while i < lines.len() && (depth > 0 || (!saw_open && t.starts_with("func "))) {
                let nl = lines[i];
                if nl.contains('{') {
                    saw_open = true;
                }
                depth += brace_delta(nl);
                top_decls.push(nl);
                i += 1;
            }
            continue;
        }
        body_stmts.push(line);
        i += 1;
    }

    // Auto-import referenced standard library packages
    for (prefix, pkg) in GO_STD_PACKAGES {
        if raw.contains(prefix) {
            imports.insert((*pkg).to_string());
        }
    }

    let body_joined = body_stmts.join("\n");
    let body_trimmed = body_joined.trim();
    let has_body = !is_only_comments_or_blank(body_trimmed, false);

    let mut auto_main_body: Option<String> = None;
    let mut note = String::from("已自动补全 package main、标准库 import 与 func main()");

    if !has_main {
        if !has_body {
            let zero_arg_fns: Vec<&GoFnInfo> = fns
                .iter()
                .filter(|f| f.is_zero_arg && f.name != "init" && f.name != "main")
                .collect();
            if let Some(entry) = pick_preferred_entry(&zero_arg_fns, |f| &f.name) {
                if entry.has_return {
                    imports.insert("fmt".to_string());
                    auto_main_body = Some(format!("\tfmt.Println({}())", entry.name));
                } else {
                    auto_main_body = Some(format!("\t{}()", entry.name));
                }
                note = format!("已自动补全 package main、func main() 并调用 {}()", entry.name);
            }
        } else if is_single_go_expression(body_trimmed) {
            imports.insert("fmt".to_string());
            auto_main_body = Some(format!("\tfmt.Println({body_trimmed})"));
            note = "已自动补全 package main、func main() 并打印表达式结果".into();
        }
    }

    let mut out = String::from("package main\n");
    let mut offset = 1usize;
    if !imports.is_empty() {
        out.push_str("import (\n");
        offset += 1;
        for pkg in &imports {
            out.push_str(&format!("\t\"{pkg}\"\n"));
            offset += 1;
        }
        out.push_str(")\n");
        offset += 1;
    }
    if !top_decls.is_empty() {
        for l in &top_decls {
            out.push_str(l);
            out.push('\n');
            offset += 1;
        }
    }
    if !has_main {
        out.push_str("func main() {\n");
        offset += 1;
        if let Some(auto_line) = auto_main_body {
            out.push_str(&auto_line);
            out.push('\n');
        } else {
            for l in &body_stmts {
                out.push_str(l);
                out.push('\n');
            }
        }
        out.push_str("}\n");
    }

    PreparedSnippet {
        code: out,
        wrapped: true,
        line_offset: offset,
        note: Some(note),
    }
}

fn parse_go_func_header(trimmed: &str) -> Option<GoFnInfo> {
    let rest = trimmed.strip_prefix("func ")?.trim_start();
    // Skip method receivers like `func (s *Server) Handle()`
    if rest.starts_with('(') {
        return None;
    }
    let open_paren = rest.find('(')?;
    let name_part = rest[..open_paren].trim();
    // Skip generic functions `func Foo[T any]()`
    if name_part.contains('[') {
        return None;
    }
    if !is_valid_ident(name_part) {
        return None;
    }
    let close_paren = rest[open_paren + 1..].find(')')? + open_paren + 1;
    let params = rest[open_paren + 1..close_paren].trim();
    let after_params = rest[close_paren + 1..].trim();
    let ret_part = after_params.split('{').next().unwrap_or("").trim();

    Some(GoFnInfo {
        name: name_part.to_string(),
        is_zero_arg: params.is_empty(),
        has_return: !ret_part.is_empty(),
    })
}

fn is_single_go_expression(trimmed: &str) -> bool {
    if trimmed.contains('\n')
        || trimmed.is_empty()
        || trimmed.starts_with("//")
        || trimmed.ends_with('}')
        || trimmed.contains(":=")
    {
        return false;
    }
    if trimmed.contains("fmt.Print") || trimmed.contains("println(") || trimmed.contains("print(") {
        return false;
    }
    let stmt_starts = [
        "var ", "const ", "for ", "if ", "switch ", "select ", "go ", "defer ", "return", "func ",
        "type ", "package ", "import ",
    ];
    if stmt_starts.iter().any(|p| trimmed.starts_with(p)) {
        return false;
    }
    !has_top_level_assignment(trimmed)
}

// ---------------------------------------------------------------------------
// Java
// ---------------------------------------------------------------------------

const JAVA_STD_IMPORTS: &str = "\
import java.util.*;
import java.io.*;
import java.math.*;
import java.time.*;
import java.util.stream.*;
import java.util.regex.*;
import java.util.function.*;
";

const JAVA_STD_IMPORT_LINES: usize = 7;

#[derive(Debug, Clone)]
struct JavaMethodInfo {
    name: String,
    is_static: bool,
    is_void: bool,
    is_zero_arg: bool,
}

#[derive(Debug, Clone)]
struct JavaClassMethodInfo {
    class_name: String,
    method: JavaMethodInfo,
}

fn prepare_java(raw: &str) -> PreparedSnippet {
    let has_main = has_java_main(raw);
    let has_class = has_java_top_level_type(raw);

    if has_main && has_class {
        let has_import = raw.lines().any(|l| l.trim_start().starts_with("import "));
        let has_package = raw.lines().any(|l| l.trim_start().starts_with("package "));
        if has_import || has_package || !java_needs_std_imports(raw) {
            return PreparedSnippet::unchanged(raw);
        }
        let code = format!("{JAVA_STD_IMPORTS}{raw}\n");
        return PreparedSnippet {
            code,
            wrapped: true,
            line_offset: JAVA_STD_IMPORT_LINES,
            note: Some("已自动补全 Java 常用标准库 import".into()),
        };
    }

    // Has `main` method directly without an enclosing class (e.g. snippet copied from inside a class)
    if has_main && !has_class {
        let (user_imports, rest) = split_java_imports(raw);
        let mut out = String::from(JAVA_STD_IMPORTS);
        let mut offset = JAVA_STD_IMPORT_LINES;
        for imp in &user_imports {
            out.push_str(imp);
            out.push('\n');
            offset += 1;
        }
        out.push_str("public class Main {\n");
        offset += 1;
        out.push_str(&rest);
        if !rest.ends_with('\n') {
            out.push('\n');
        }
        out.push_str("}\n");
        return PreparedSnippet {
            code: out,
            wrapped: true,
            line_offset: offset,
            note: Some("已自动补全 Java 标准 import 与 public class Main".into()),
        };
    }

    // Partial Java snippet without `main`: statements, single expression, methods, or helper classes
    let (user_imports, helper_types, helper_methods, body_stmts, methods_info, class_methods) =
        split_java_snippet(raw);
    let body_joined = body_stmts.join("\n");
    let body_trimmed = body_joined.trim();
    let has_body = !is_only_comments_or_blank(body_trimmed, false);

    let mut out = String::from(JAVA_STD_IMPORTS);
    let mut offset = JAVA_STD_IMPORT_LINES;
    for imp in &user_imports {
        out.push_str(imp);
        out.push('\n');
        offset += 1;
    }

    out.push_str("public class Main {\n");
    offset += 1;
    out.push_str("    public static void main(String[] args) throws Exception {\n");
    out.push_str("        new Main().__docrun_run();\n");
    out.push_str("    }\n");
    offset += 3;

    if !helper_methods.is_empty() {
        for l in &helper_methods {
            out.push_str("    ");
            out.push_str(l);
            out.push('\n');
            offset += 1;
        }
    }

    let note: String;
    out.push_str("    void __docrun_run() throws Exception {\n");
    offset += 1;

    if has_body {
        if is_single_java_expression(body_trimmed) {
            let expr = body_trimmed.trim_end_matches(';').trim();
            out.push_str(&format!("        System.out.println({expr});\n"));
            note = "已自动补全 class Main、main() 并打印表达式结果".into();
        } else {
            for l in &body_stmts {
                out.push_str(l);
                out.push('\n');
            }
            note = "已自动补全 Java 标准 import、class Main 与 main()".into();
        }
    } else {
        let zero_arg_methods: Vec<&JavaMethodInfo> =
            methods_info.iter().filter(|m| m.is_zero_arg).collect();
        if let Some(entry) = pick_preferred_entry(&zero_arg_methods, |m| &m.name) {
            if entry.is_void {
                out.push_str(&format!("        {}();\n", entry.name));
            } else {
                out.push_str(&format!("        System.out.println({}());\n", entry.name));
            }
            note = format!("已自动补全 class Main、main() 并调用 {}()", entry.name);
        } else if let Some(cm) = pick_preferred_entry(&class_methods, |m| &m.method.name) {
            let call = if cm.method.is_static {
                format!("{}.{}()", cm.class_name, cm.method.name)
            } else {
                format!("new {}().{}()", cm.class_name, cm.method.name)
            };
            if cm.method.is_void {
                out.push_str(&format!("        {call};\n"));
            } else {
                out.push_str(&format!("        System.out.println({call});\n"));
            }
            note = format!(
                "已自动补全 class Main、main() 并调用 {}.{}()",
                cm.class_name, cm.method.name
            );
        } else {
            note = "已自动补全 class Main 与 main()（代码片段仅含声明，无零参可调用方法）".into();
        }
    }

    out.push_str("    }\n");
    out.push_str("}\n");

    if !helper_types.is_empty() {
        out.push('\n');
        for l in &helper_types {
            out.push_str(l);
            out.push('\n');
        }
    }

    PreparedSnippet {
        code: out,
        wrapped: true,
        line_offset: offset,
        note: Some(note),
    }
}

fn has_java_main(code: &str) -> bool {
    for line in code.lines() {
        let t = line.trim();
        if t.starts_with("//") || t.starts_with("/*") || t.starts_with('*') {
            continue;
        }
        if t.contains("void main(") || t.contains("void main (") {
            return true;
        }
    }
    false
}

fn has_java_top_level_type(code: &str) -> bool {
    code.lines().any(|l| {
        let t = l.trim_start();
        is_java_type_decl_start(t)
    })
}

fn is_java_type_decl_start(trimmed: &str) -> bool {
    if trimmed.starts_with("//") || trimmed.starts_with("/*") {
        return false;
    }
    let words: Vec<&str> = trimmed.split_whitespace().collect();
    for (idx, w) in words.iter().enumerate() {
        if matches!(*w, "class" | "interface" | "enum" | "record") {
            let modifiers_ok = words[..idx].iter().all(|m| {
                matches!(
                    *m,
                    "public" | "private" | "protected" | "abstract" | "final" | "static" | "sealed" | "non-sealed"
                )
            });
            if modifiers_ok {
                return true;
            }
        }
    }
    false
}

fn java_needs_std_imports(code: &str) -> bool {
    const COMMON_TYPES: &[&str] = &[
        "List",
        "ArrayList",
        "LinkedList",
        "Map",
        "HashMap",
        "TreeMap",
        "Set",
        "HashSet",
        "Queue",
        "Deque",
        "ArrayDeque",
        "PriorityQueue",
        "Arrays",
        "Collections",
        "Scanner",
        "Collectors",
        "Stream",
        "Optional",
        "BigInteger",
        "BigDecimal",
        "LocalDate",
        "LocalDateTime",
        "Pattern",
    ];
    COMMON_TYPES.iter().any(|t| code.contains(t))
}

fn split_java_imports(raw: &str) -> (Vec<&str>, String) {
    let mut imports = Vec::new();
    let mut rest = Vec::new();
    for line in raw.lines() {
        let t = line.trim();
        if t.starts_with("import ") {
            imports.push(line);
        } else if t.starts_with("package ") {
            // Skip package declaration in single-file runner
        } else {
            rest.push(line);
        }
    }
    (imports, rest.join("\n"))
}

#[allow(clippy::type_complexity)]
fn split_java_snippet(
    raw: &str,
) -> (
    Vec<String>,
    Vec<String>,
    Vec<String>,
    Vec<String>,
    Vec<JavaMethodInfo>,
    Vec<JavaClassMethodInfo>,
) {
    let lines: Vec<&str> = raw.lines().collect();
    let mut user_imports = Vec::new();
    let mut helper_types = Vec::new();
    let mut helper_methods = Vec::new();
    let mut body_stmts = Vec::new();
    let mut methods_info = Vec::new();
    let mut class_methods = Vec::new();

    let mut i = 0;
    while i < lines.len() {
        let line = lines[i];
        let trimmed = line.trim();

        if trimmed.starts_with("package ") {
            i += 1;
            continue;
        }
        if trimmed.starts_with("import ") {
            user_imports.push(line.to_string());
            i += 1;
            continue;
        }

        if is_java_type_decl_start(trimmed) {
            let mut block = Vec::new();
            // Strip leading `public ` so `public class Main` remains the sole public entry class
            let first_fixed = if let Some(idx) = line.find("public ") {
                format!("{}{}", &line[..idx], &line[idx + "public ".len()..])
            } else {
                line.to_string()
            };
            let mut depth = brace_delta(line);
            let mut saw_open = line.contains('{');
            block.push(first_fixed);
            i += 1;
            while i < lines.len() && (!saw_open || depth > 0) {
                let nl = lines[i];
                if nl.contains('{') {
                    saw_open = true;
                }
                depth += brace_delta(nl);
                block.push(nl.to_string());
                i += 1;
            }
            collect_java_class_zero_arg_methods(&block, &mut class_methods);
            helper_types.extend(block);
            continue;
        }

        if let Some(m_info) = parse_java_method_header(trimmed) {
            let mut block = vec![line.to_string()];
            let mut depth = brace_delta(line);
            let mut saw_open = line.contains('{');
            i += 1;
            while i < lines.len() && (!saw_open || depth > 0) {
                let nl = lines[i];
                if nl.contains('{') {
                    saw_open = true;
                }
                depth += brace_delta(nl);
                block.push(nl.to_string());
                i += 1;
                if !saw_open && nl.trim_end().ends_with(';') {
                    break;
                }
            }
            if saw_open {
                methods_info.push(m_info);
                helper_methods.extend(block);
            } else {
                body_stmts.extend(block);
            }
            continue;
        }

        body_stmts.push(line.to_string());
        i += 1;
    }

    (
        user_imports,
        helper_types,
        helper_methods,
        body_stmts,
        methods_info,
        class_methods,
    )
}

fn parse_java_method_header(trimmed: &str) -> Option<JavaMethodInfo> {
    if trimmed.is_empty()
        || trimmed.starts_with("//")
        || trimmed.starts_with("/*")
        || trimmed.starts_with('@')
        || trimmed.ends_with(';')
    {
        return None;
    }
    for kw in [
        "if", "else", "for", "while", "switch", "do", "try", "catch", "finally", "synchronized",
        "return", "new", "throw", "class", "interface", "enum", "record",
    ] {
        if trimmed == kw
            || trimmed.starts_with(&format!("{kw}("))
            || trimmed.starts_with(&format!("{kw} "))
        {
            return None;
        }
    }
    let open_paren = trimmed.find('(')?;
    let prefix = trimmed[..open_paren].trim();
    if prefix.contains('=') || prefix.contains('.') {
        return None;
    }
    let close_paren = trimmed.rfind(')')?;
    if close_paren <= open_paren {
        return None;
    }
    let params = trimmed[open_paren + 1..close_paren].trim();
    let suffix = trimmed[close_paren + 1..].trim();
    let valid_suffix =
        suffix.is_empty() || suffix.starts_with('{') || suffix.starts_with("throws ");
    if !valid_suffix {
        return None;
    }

    let tokens: Vec<&str> = prefix.split_whitespace().collect();
    if tokens.len() < 2 {
        return None;
    }
    let name = *tokens.last()?;
    if !is_valid_ident(name) {
        return None;
    }
    let before_name = &tokens[..tokens.len() - 1];
    let is_static = before_name.contains(&"static");
    let ret_type = *before_name.last()?;
    let is_void = ret_type == "void";

    Some(JavaMethodInfo {
        name: name.to_string(),
        is_static,
        is_void,
        is_zero_arg: params.is_empty(),
    })
}

fn collect_java_class_zero_arg_methods(block: &[String], out: &mut Vec<JavaClassMethodInfo>) {
    let first = block[0].trim();
    let words: Vec<&str> = first.split_whitespace().collect();
    let Some(cls_pos) = words.iter().position(|w| *w == "class") else {
        return;
    };
    let Some(raw_name) = words.get(cls_pos + 1) else {
        return;
    };
    let class_name: String = raw_name
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || *c == '_')
        .collect();
    if !is_valid_ident(&class_name) {
        return;
    }

    let mut has_non_default_ctor = false;
    let mut has_default_ctor = false;
    let mut candidates = Vec::new();
    let mut depth = 0i32;

    for (idx, line) in block.iter().enumerate() {
        let t = line.trim();
        if idx == 0 {
            depth += brace_delta(line);
            continue;
        }
        if depth == 1 {
            // Check constructor
            let no_vis = t
                .strip_prefix("public ")
                .or_else(|| t.strip_prefix("protected "))
                .or_else(|| t.strip_prefix("private "))
                .unwrap_or(t)
                .trim_start();
            if let Some(rest) = no_vis.strip_prefix(&class_name) {
                let rt = rest.trim_start();
                if let Some(after_open) = rt.strip_prefix('(') {
                    if let Some(close) = after_open.find(')') {
                        if after_open[..close].trim().is_empty() {
                            has_default_ctor = true;
                        } else {
                            has_non_default_ctor = true;
                        }
                    }
                }
            } else if !t.starts_with("private ") {
                if let Some(m) = parse_java_method_header(t) {
                    if m.is_zero_arg && m.name != class_name {
                        candidates.push(JavaClassMethodInfo {
                            class_name: class_name.clone(),
                            method: m,
                        });
                    }
                }
            }
        }
        depth += brace_delta(line);
    }

    let can_instantiate = !has_non_default_ctor || has_default_ctor;
    for c in candidates {
        if c.method.is_static || can_instantiate {
            out.push(c);
        }
    }
}

fn is_single_java_expression(trimmed: &str) -> bool {
    if trimmed.contains('\n')
        || trimmed.is_empty()
        || trimmed.starts_with("//")
        || trimmed.ends_with('}')
    {
        return false;
    }
    let clean = trimmed.trim_end_matches(';').trim();
    if clean.contains("System.out")
        || clean.contains("System.err")
        || clean.contains(';')
    {
        return false;
    }
    let stmt_starts = [
        "var ", "int ", "long ", "double ", "float ", "boolean ", "char ", "byte ", "short ",
        "String ", "final ", "for ", "for(", "while ", "while(", "if ", "if(", "switch ", "try ",
        "return", "throw ", "class ", "interface ", "enum ", "record ",
    ];
    if stmt_starts.iter().any(|p| clean.starts_with(p)) {
        return false;
    }
    !has_top_level_assignment(clean)
}

// ---------------------------------------------------------------------------
// Zig
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct ZigFnInfo {
    name: String,
    is_zero_arg: bool,
    returns_void: bool,
    returns_error_union: bool,
}

fn prepare_zig(raw: &str) -> PreparedSnippet {
    let has_main = has_zig_main(raw);
    let has_std = raw.contains("@import(\"std\")");

    if has_main {
        if has_std || !raw.contains("std.") {
            return PreparedSnippet::unchanged(raw);
        }
        return PreparedSnippet {
            code: format!("const std = @import(\"std\");\n{raw}\n"),
            wrapped: true,
            line_offset: 1,
            note: Some("已自动补全 Zig std 导入".into()),
        };
    }

    let (top_decls, body_stmts, fns) = split_zig_top_level(raw);
    let body_joined = body_stmts.join("\n");
    let body_trimmed = body_joined.trim();
    let has_body = !is_only_comments_or_blank(body_trimmed, false);

    let mut out = String::new();
    let mut offset = 0usize;
    if !has_std {
        out.push_str("const std = @import(\"std\");\n");
        offset += 1;
    }
    for l in &top_decls {
        out.push_str(l);
        out.push('\n');
        offset += 1;
    }

    let note: String;
    out.push_str("pub fn main() !void {\n");
    offset += 1;

    if has_body {
        if is_single_zig_expression(body_trimmed) {
            out.push_str(&format!(
                "    std.debug.print(\"{{any}}\\n\", .{{ {body_trimmed} }});\n"
            ));
            note = "已自动补全 pub fn main() 并打印表达式结果".into();
        } else {
            for l in &body_stmts {
                out.push_str(l);
                out.push('\n');
            }
            note = "已自动补全 Zig std 导入与 pub fn main()".into();
        }
    } else {
        let zero_arg_fns: Vec<&ZigFnInfo> = fns.iter().filter(|f| f.is_zero_arg).collect();
        if let Some(entry) = pick_preferred_entry(&zero_arg_fns, |f| &f.name) {
            let call = if entry.returns_error_union {
                format!("try {}()", entry.name)
            } else {
                format!("{}()", entry.name)
            };
            if entry.returns_void {
                out.push_str(&format!("    {call};\n"));
            } else {
                out.push_str(&format!(
                    "    std.debug.print(\"{{any}}\\n\", .{{ {call} }});\n"
                ));
            }
            note = format!("已自动补全 pub fn main() 并调用 {}()", entry.name);
        } else {
            note = "已自动补全 pub fn main()（代码片段仅含声明，无零参可调用函数）".into();
        }
    }

    out.push_str("}\n");

    PreparedSnippet {
        code: out,
        wrapped: true,
        line_offset: offset,
        note: Some(note),
    }
}

fn has_zig_main(code: &str) -> bool {
    code.lines().any(|l| {
        let t = l.trim_start();
        t.starts_with("pub fn main(") || t.starts_with("fn main(")
    })
}

fn split_zig_top_level(raw: &str) -> (Vec<&str>, Vec<&str>, Vec<ZigFnInfo>) {
    let lines: Vec<&str> = raw.lines().collect();
    let mut top = Vec::new();
    let mut body = Vec::new();
    let mut fns = Vec::new();

    let mut i = 0;
    while i < lines.len() {
        let line = lines[i];
        let trimmed = line.trim();

        // Top-level imports like `const std = @import("std");`
        if trimmed.starts_with("const ") && trimmed.contains("@import(") && trimmed.ends_with(';')
        {
            top.push(line);
            i += 1;
            continue;
        }

        // Top-level function or struct/enum/union definitions
        let is_fn = trimmed.starts_with("fn ") || trimmed.starts_with("pub fn ");
        let is_type = (trimmed.starts_with("const ") || trimmed.starts_with("pub const "))
            && (trimmed.contains("= struct")
                || trimmed.contains("= enum")
                || trimmed.contains("= union"));

        if is_fn || is_type {
            if is_fn {
                if let Some(info) = parse_zig_fn_header(trimmed) {
                    fns.push(info);
                }
            }
            let mut depth = brace_delta(line);
            let mut saw_open = line.contains('{');
            top.push(line);
            i += 1;
            while i < lines.len() && (!saw_open || depth > 0) {
                let nl = lines[i];
                if nl.contains('{') {
                    saw_open = true;
                }
                depth += brace_delta(nl);
                top.push(nl);
                i += 1;
            }
            continue;
        }

        body.push(line);
        i += 1;
    }

    (top, body, fns)
}

fn parse_zig_fn_header(trimmed: &str) -> Option<ZigFnInfo> {
    let s = trimmed.strip_prefix("pub ").unwrap_or(trimmed).trim_start();
    let after_fn = s.strip_prefix("fn ")?.trim_start();
    let open_paren = after_fn.find('(')?;
    let name = after_fn[..open_paren].trim();
    if !is_valid_ident(name) {
        return None;
    }
    let close_paren = after_fn[open_paren + 1..].find(')')? + open_paren + 1;
    let params = after_fn[open_paren + 1..close_paren].trim();
    let after_params = after_fn[close_paren + 1..].trim();
    let ret = after_params.split('{').next().unwrap_or("").trim();

    let returns_error_union = ret.contains('!');
    let returns_void = ret == "void" || ret.ends_with("!void");

    Some(ZigFnInfo {
        name: name.to_string(),
        is_zero_arg: params.is_empty(),
        returns_void,
        returns_error_union,
    })
}

fn is_single_zig_expression(trimmed: &str) -> bool {
    if trimmed.contains('\n')
        || trimmed.is_empty()
        || trimmed.starts_with("//")
        || trimmed.ends_with(';')
        || trimmed.ends_with('}')
    {
        return false;
    }
    if trimmed.contains("std.debug.print") || trimmed.contains(".print(") {
        return false;
    }
    let stmt_starts = [
        "const ", "var ", "pub ", "fn ", "for ", "while ", "if ", "switch ", "defer ", "errdefer ",
        "return", "try ",
    ];
    if stmt_starts.iter().any(|p| trimmed.starts_with(p)) {
        return false;
    }
    !has_top_level_assignment(trimmed)
}

// ---------------------------------------------------------------------------
// Python
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct PyFnInfo {
    name: String,
    is_async: bool,
    is_zero_arg: bool,
}

fn prepare_python(raw: &str) -> PreparedSnippet {
    let lines: Vec<&str> = raw.lines().collect();

    // 1. Detect Python interactive REPL doctest blocks (`>>> ...` / `... ...`)
    let has_repl = lines
        .iter()
        .any(|l| l.trim_start().starts_with(">>> ") || l.trim() == ">>>");
    if has_repl {
        let mut cleaned = Vec::new();
        for l in &lines {
            let t = l.trim_start();
            if let Some(rest) = t.strip_prefix(">>> ") {
                cleaned.push(rest);
            } else if t == ">>>" {
                cleaned.push("");
            } else if let Some(rest) = t.strip_prefix("... ") {
                cleaned.push(rest);
            } else if t == "..." {
                cleaned.push("");
            }
            // Non-prompt lines in a REPL block are example outputs -> skip them cleanly!
        }
        let code = cleaned.join("\n") + "\n";
        return PreparedSnippet {
            code,
            wrapped: true,
            line_offset: 0,
            note: Some("已自动去除 Python REPL 提示符 (>>> / ...)".into()),
        };
    }

    // 2. Single bare expression (e.g., `2 ** 10` or `[x*x for x in range(5)]`) -> auto print!
    let trimmed = raw.trim();
    if is_single_python_expression(trimmed) {
        return PreparedSnippet {
            code: format!("print(repr({trimmed}))\n"),
            wrapped: true,
            line_offset: 0,
            note: Some("已自动打印单行 Python 表达式结果".into()),
        };
    }

    // 3. Function-only Python snippet (e.g. `def demo(): ...` with no top-level execution)
    if let Some(entry) = find_python_only_callable_fn(&lines) {
        let mut out = raw.to_string();
        if !out.ends_with('\n') {
            out.push('\n');
        }
        if entry.is_async {
            out.push_str(&format!(
                "\nimport asyncio as __docrun_asyncio\n__docrun_res = __docrun_asyncio.run({}())\nif __docrun_res is not None:\n    print(__docrun_res)\n",
                entry.name
            ));
        } else {
            out.push_str(&format!(
                "\n__docrun_res = {}()\nif __docrun_res is not None:\n    print(__docrun_res)\n",
                entry.name
            ));
        }
        return PreparedSnippet {
            code: out,
            wrapped: true,
            line_offset: 0,
            note: Some(format!("已自动调用 Python 函数 {}()", entry.name)),
        };
    }

    // 4. Jupyter-style trailing top-level bare expression (also works after Notebook sentinel!)
    if let Some(last_idx) = find_trailing_expr_line_index(&lines, true) {
        // Check if active slice (after Notebook sentinel if present) already has print/stdout
        let active_start = lines
            .iter()
            .rposition(|l| l.contains(NOTEBOOK_CTX_SENTINEL))
            .map(|i| i + 1)
            .unwrap_or(0);
        let active_slice = lines[active_start..].join("\n");
        let has_print = active_slice.contains("print(") || active_slice.contains("sys.stdout");
        let last_trimmed = lines[last_idx].trim();
        if !has_print && is_single_python_expression(last_trimmed) {
            let mut rebuilt: Vec<String> = lines.iter().map(|s| (*s).to_string()).collect();
            rebuilt[last_idx] = format!("print(repr({last_trimmed}))");
            return PreparedSnippet {
                code: rebuilt.join("\n") + "\n",
                wrapped: true,
                line_offset: 0,
                note: Some("已自动打印末尾 Python 表达式结果".into()),
            };
        }
    }

    PreparedSnippet::unchanged(raw)
}

fn find_python_only_callable_fn(lines: &[&str]) -> Option<PyFnInfo> {
    let mut fns = Vec::new();
    let mut in_triple_quote: Option<&str> = None;

    for &line in lines {
        let trimmed = line.trim();
        if let Some(q) = in_triple_quote {
            if trimmed.contains(q) {
                in_triple_quote = None;
            }
            continue;
        }
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        // Indented lines belong to a def/class/block body
        if line.starts_with(' ') || line.starts_with('\t') {
            continue;
        }
        // Track standalone triple-quoted docstrings at module scope
        if trimmed.starts_with("\"\"\"") || trimmed.starts_with("'''") {
            let q = &trimmed[..3];
            if trimmed[3..].find(q).is_none() {
                in_triple_quote = Some(q);
            }
            continue;
        }
        if trimmed.starts_with("import ")
            || trimmed.starts_with("from ")
            || trimmed.starts_with('@')
        {
            continue;
        }
        if trimmed.starts_with("def ") || trimmed.starts_with("async def ") {
            if let Some(info) = parse_python_def(trimmed) {
                fns.push(info);
            }
            continue;
        }
        // Any other top-level statement (including `if __name__ == "__main__":`, `x = 1`, `print(...)`)
        // means this snippet already executes top-level code!
        return None;
    }

    let zero_arg: Vec<&PyFnInfo> = fns.iter().filter(|f| f.is_zero_arg).collect();
    pick_preferred_entry(&zero_arg, |f| &f.name).cloned().cloned()
}

fn parse_python_def(trimmed: &str) -> Option<PyFnInfo> {
    let (is_async, rest) = if let Some(r) = trimmed.strip_prefix("async def ") {
        (true, r.trim_start())
    } else if let Some(r) = trimmed.strip_prefix("def ") {
        (false, r.trim_start())
    } else {
        return None;
    };
    let open_paren = rest.find('(')?;
    let name = rest[..open_paren].trim();
    if !is_valid_ident(name) {
        return None;
    }
    let close_paren = rest[open_paren + 1..].find(')')? + open_paren + 1;
    let params = &rest[open_paren + 1..close_paren];
    Some(PyFnInfo {
        name: name.to_string(),
        is_async,
        is_zero_arg: params_callable_without_args(params, false, true),
    })
}

fn is_single_python_expression(trimmed: &str) -> bool {
    if trimmed.contains('\n') || trimmed.is_empty() || trimmed.starts_with('#') {
        return false;
    }
    if trimmed.contains("print(") || trimmed.contains(';') {
        return false;
    }
    let stmt_prefixes = [
        "import ", "from ", "def ", "class ", "for ", "while ", "if ", "elif ", "else:", "try:",
        "except", "finally:", "with ", "return", "raise", "assert ", "del ", "pass", "break",
        "continue", "global ", "nonlocal ", "async ", "match ", "case ", "@",
    ];
    if stmt_prefixes.iter().any(|p| trimmed.starts_with(p)) {
        return false;
    }
    // Exclude assignments (`x = 1`, `x += 1`) while allowing `==`, `!=`, `<=`, `>=`, `:=`
    if has_top_level_assignment(trimmed) {
        return false;
    }
    true
}

// ---------------------------------------------------------------------------
// JavaScript & TypeScript
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct JsFnInfo {
    name: String,
    is_async: bool,
    is_zero_arg: bool,
}

fn prepare_js_or_ts(raw: &str, is_ts: bool) -> PreparedSnippet {
    let label = if is_ts { "TypeScript" } else { "JavaScript" };
    let trimmed = raw.trim();

    // 1. Single bare expression -> auto print
    if is_single_js_expression(trimmed, is_ts) {
        let clean = trimmed.trim_end_matches(';').trim();
        return PreparedSnippet {
            code: format!("console.log({clean});\n"),
            wrapped: true,
            line_offset: 0,
            note: Some(format!("已自动打印单行 {label} 表达式结果")),
        };
    }

    let lines: Vec<&str> = raw.lines().collect();

    // 2. Function-only snippet (no other top-level executable statements) -> auto-invoke!
    if let Some(entry) = find_js_only_callable_fn(&lines) {
        let mut out = raw.to_string();
        if !out.ends_with('\n') {
            out.push('\n');
        }
        if entry.is_async {
            out.push_str(&format!(
                "\n(async () => {{\n  const __docrun_res = await {}();\n  if (__docrun_res !== undefined) console.log(__docrun_res);\n}})();\n",
                entry.name
            ));
        } else {
            out.push_str(&format!(
                "\nconst __docrun_res = {}();\nif (__docrun_res !== undefined) console.log(__docrun_res);\n",
                entry.name
            ));
        }
        return PreparedSnippet {
            code: out,
            wrapped: true,
            line_offset: 0,
            note: Some(format!("已自动调用 {label} 函数 {}()", entry.name)),
        };
    }

    // 3. Top-level `await` without ESM `import`/`export` -> wrap in async IIFE
    let has_esm = lines.iter().any(|l| {
        let t = l.trim_start();
        t.starts_with("import ") || t.starts_with("export ")
    });
    if !has_esm && has_top_level_js_await(&lines) {
        return PreparedSnippet {
            code: format!("(async () => {{\n{raw}\n}})();\n"),
            wrapped: true,
            line_offset: 1,
            note: Some(format!("已自动使用 async 包装顶层 await ({label})")),
        };
    }

    // 4. Multi-line snippet ending with a top-level bare expression
    if let Some(last_idx) = find_trailing_expr_line_index(&lines, false) {
        let active_start = lines
            .iter()
            .rposition(|l| l.contains(NOTEBOOK_CTX_SENTINEL))
            .map(|i| i + 1)
            .unwrap_or(0);
        let active_slice = lines[active_start..].join("\n");
        let has_log =
            active_slice.contains("console.") || active_slice.contains("process.stdout");
        let last_trimmed = lines[last_idx].trim();
        if !has_log && is_single_js_expression(last_trimmed, is_ts) {
            let clean = last_trimmed.trim_end_matches(';').trim();
            let mut rebuilt: Vec<String> = lines.iter().map(|s| (*s).to_string()).collect();
            rebuilt[last_idx] = format!("console.log({clean});");
            return PreparedSnippet {
                code: rebuilt.join("\n") + "\n",
                wrapped: true,
                line_offset: 0,
                note: Some(format!("已自动打印末尾 {label} 表达式结果")),
            };
        }
    }

    PreparedSnippet::unchanged(raw)
}

fn find_js_only_callable_fn(lines: &[&str]) -> Option<JsFnInfo> {
    let mut fns = Vec::new();
    let mut depth = 0i32;
    let mut in_block_comment = false;

    for &line in lines {
        let t = line.trim();
        if in_block_comment {
            if t.contains("*/") {
                in_block_comment = false;
            }
            continue;
        }
        if t.is_empty() || t.starts_with("//") {
            continue;
        }
        if t.starts_with("/*") {
            if !t[2..].contains("*/") {
                in_block_comment = true;
            }
            continue;
        }

        if depth == 0 {
            let clean = t.strip_prefix("export ").unwrap_or(t).trim_start();
            if clean.starts_with("import ")
                || clean.starts_with("type ")
                || clean.starts_with("interface ")
                || clean.starts_with("enum ")
            {
                depth += brace_delta(line);
                continue;
            }
            if let Some(info) = parse_js_fn_decl(clean) {
                fns.push(info);
                depth += brace_delta(line);
                continue;
            }
            // Any other top-level executable statement -> don't auto-call
            return None;
        } else {
            depth += brace_delta(line);
            if depth < 0 {
                depth = 0;
            }
        }
    }

    let zero_arg: Vec<&JsFnInfo> = fns.iter().filter(|f| f.is_zero_arg).collect();
    pick_preferred_entry(&zero_arg, |f| &f.name).cloned().cloned()
}

fn parse_js_fn_decl(clean: &str) -> Option<JsFnInfo> {
    // 1. `[async] function name(params)`
    if clean.starts_with("function ") || clean.starts_with("async function ") {
        let (is_async, rest) = if let Some(r) = clean.strip_prefix("async function ") {
            (true, r.trim_start())
        } else {
            (false, clean.strip_prefix("function ")?.trim_start())
        };
        let open_paren = rest.find('(')?;
        let name_part = rest[..open_paren].trim();
        // Skip generic functions like `function foo<T>()`
        if name_part.contains('<') {
            return None;
        }
        if !is_valid_ident(name_part) {
            return None;
        }
        let close_paren = rest[open_paren + 1..].find(')')? + open_paren + 1;
        let params = &rest[open_paren + 1..close_paren];
        return Some(JsFnInfo {
            name: name_part.to_string(),
            is_async,
            is_zero_arg: params_callable_without_args(params, false, true),
        });
    }

    // 2. `const|let|var name = [async] (params) => ...`
    let after_var = clean
        .strip_prefix("const ")
        .or_else(|| clean.strip_prefix("let "))
        .or_else(|| clean.strip_prefix("var "))?
        .trim_start();
    let eq_pos = after_var.find('=')?;
    let lhs = after_var[..eq_pos].trim();
    // Handle TS type annotation on variable `const fn: () => void = () => ...`
    let name = lhs.split(':').next()?.trim();
    if !is_valid_ident(name) {
        return None;
    }
    let rhs = after_var[eq_pos + 1..].trim_start();
    if !rhs.contains("=>") {
        return None;
    }
    let (is_async, after_async) = if let Some(r) = rhs.strip_prefix("async ") {
        (true, r.trim_start())
    } else {
        (false, rhs)
    };
    if !after_async.starts_with('(') {
        return None;
    }
    let close_paren = after_async[1..].find(')')? + 1;
    let params = &after_async[1..close_paren];
    Some(JsFnInfo {
        name: name.to_string(),
        is_async,
        is_zero_arg: params_callable_without_args(params, false, true),
    })
}

fn has_top_level_js_await(lines: &[&str]) -> bool {
    let mut depth = 0i32;
    for &line in lines {
        let t = line.trim();
        if t.starts_with("//") || t.starts_with("/*") {
            continue;
        }
        if depth == 0 && contains_word(t, "await") {
            return true;
        }
        depth += brace_delta(line);
        if depth < 0 {
            depth = 0;
        }
    }
    false
}

fn contains_word(s: &str, word: &str) -> bool {
    let bytes = s.as_bytes();
    let mut search_from = 0;
    while let Some(pos) = s[search_from..].find(word) {
        let abs = search_from + pos;
        let before_ok = abs == 0
            || (!bytes[abs - 1].is_ascii_alphanumeric() && bytes[abs - 1] != b'_');
        let end = abs + word.len();
        let after_ok = end == bytes.len()
            || (!bytes[end].is_ascii_alphanumeric() && bytes[end] != b'_');
        if before_ok && after_ok {
            return true;
        }
        search_from = abs + word.len();
    }
    false
}

fn is_single_js_expression(trimmed: &str, is_ts: bool) -> bool {
    if trimmed.contains('\n') || trimmed.is_empty() || trimmed.starts_with("//") {
        return false;
    }
    let clean = trimmed.trim_end_matches(';').trim();
    if clean.contains("console.") || clean.contains(';') || clean.ends_with('{') {
        return false;
    }
    let stmt_prefixes = [
        "const ", "let ", "var ", "function ", "async function", "class ", "import ", "export ",
        "for ", "for(", "while ", "while(", "if ", "if(", "switch ", "try ", "return", "throw ",
        "debugger", "await ",
    ];
    if stmt_prefixes.iter().any(|p| clean.starts_with(p)) {
        return false;
    }
    if is_ts {
        let ts_prefixes = ["type ", "interface ", "enum ", "declare ", "namespace "];
        if ts_prefixes.iter().any(|p| clean.starts_with(p)) {
            return false;
        }
    }
    if has_top_level_assignment(clean) {
        return false;
    }
    true
}

// ---------------------------------------------------------------------------
// Ruby
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct RubyFnInfo {
    name: String,
    is_zero_arg: bool,
}

fn prepare_ruby(raw: &str) -> PreparedSnippet {
    let trimmed = raw.trim();

    // 1. Single bare expression -> `p (...)`
    if is_single_ruby_expression(trimmed) {
        return PreparedSnippet {
            code: format!("p ({trimmed})\n"),
            wrapped: true,
            line_offset: 0,
            note: Some("已自动打印单行 Ruby 表达式结果".into()),
        };
    }

    // 2. Method-only Ruby snippet (`def demo ... end`) -> auto-call!
    let lines: Vec<&str> = raw.lines().collect();
    if let Some(entry) = find_ruby_only_callable_fn(&lines) {
        let mut out = raw.to_string();
        if !out.ends_with('\n') {
            out.push('\n');
        }
        out.push_str(&format!(
            "\n__docrun_res = {}()\np __docrun_res unless __docrun_res.nil?\n",
            entry.name
        ));
        return PreparedSnippet {
            code: out,
            wrapped: true,
            line_offset: 0,
            note: Some(format!("已自动调用 Ruby 方法 {}()", entry.name)),
        };
    }

    PreparedSnippet::unchanged(raw)
}

fn is_single_ruby_expression(trimmed: &str) -> bool {
    if trimmed.contains('\n') || trimmed.is_empty() || trimmed.starts_with('#') {
        return false;
    }
    let stmt_prefixes = [
        "def ", "class ", "module ", "if ", "unless ", "while ", "until ", "for ", "begin",
        "case ", "require", "puts", "print", "p ", "pp ", "raise", "return",
    ];
    if stmt_prefixes.iter().any(|p| trimmed.starts_with(p)) {
        return false;
    }
    !has_top_level_assignment(trimmed)
}

fn find_ruby_only_callable_fn(lines: &[&str]) -> Option<RubyFnInfo> {
    let mut fns = Vec::new();
    let mut depth = 0i32;

    for &line in lines {
        let t = line.trim();
        if t.is_empty() || t.starts_with('#') {
            continue;
        }
        if depth == 0 {
            if t.starts_with("require ") || t.starts_with("require_relative ") {
                continue;
            }
            if let Some(info) = parse_ruby_def(t) {
                fns.push(info);
                if !t.ends_with(" end") && t != "end" {
                    depth += 1;
                }
                continue;
            }
            return None;
        } else {
            if t.starts_with("def ")
                || t.starts_with("if ")
                || t.starts_with("unless ")
                || t.starts_with("while ")
                || t.starts_with("until ")
                || t.starts_with("for ")
                || t.starts_with("case ")
                || t.starts_with("begin")
                || t.ends_with(" do")
                || t.contains(" do |")
            {
                depth += 1;
            }
            if t == "end" || t.ends_with(" end") {
                depth = (depth - 1).max(0);
            }
        }
    }

    let zero_arg: Vec<&RubyFnInfo> = fns.iter().filter(|f| f.is_zero_arg).collect();
    pick_preferred_entry(&zero_arg, |f| &f.name).cloned().cloned()
}

fn parse_ruby_def(trimmed: &str) -> Option<RubyFnInfo> {
    let rest = trimmed.strip_prefix("def ")?.trim_start();
    if let Some(open_paren) = rest.find('(') {
        let name = rest[..open_paren].trim();
        if !is_valid_ident(name) {
            return None;
        }
        let close_paren = rest[open_paren + 1..].find(')')? + open_paren + 1;
        let params = &rest[open_paren + 1..close_paren];
        Some(RubyFnInfo {
            name: name.to_string(),
            is_zero_arg: params_callable_without_args(params, false, true),
        })
    } else {
        let parts: Vec<&str> = rest.split_whitespace().collect();
        let name = *parts.first()?;
        if !is_valid_ident(name) {
            return None;
        }
        let is_zero_arg = parts.len() == 1 || parts.get(1) == Some(&";");
        Some(RubyFnInfo {
            name: name.to_string(),
            is_zero_arg,
        })
    }
}

// ---------------------------------------------------------------------------
// Bash
// ---------------------------------------------------------------------------

fn prepare_bash(raw: &str) -> PreparedSnippet {
    let lines: Vec<&str> = raw.lines().collect();
    let has_prompt = lines.iter().any(|l| l.trim_start().starts_with("$ "));
    if !has_prompt {
        return PreparedSnippet::unchanged(raw);
    }
    let cleaned: Vec<&str> = lines
        .iter()
        .map(|l| l.trim_start().strip_prefix("$ ").unwrap_or(l))
        .collect();
    PreparedSnippet {
        code: cleaned.join("\n") + "\n",
        wrapped: true,
        line_offset: 0,
        note: Some("已自动去除终端提示符 ($ )".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_rust_snippet_wrapping_and_full_program_untouched() {
        let full = "fn main() {\n    println!(\"ok\");\n}\n";
        let res = prepare_snippet("rust", full);
        assert!(!res.wrapped);
        assert_eq!(res.code, full);

        let frag = "let a = 20;\nlet b = 22;\nprintln!(\"{}\", a + b);";
        let wrapped = prepare_snippet("rust", frag);
        assert!(wrapped.wrapped);
        assert!(wrapped.code.contains("fn main()"));
        assert!(wrapped.code.contains("println!"));

        let expr = "2 + 40";
        let expr_res = prepare_snippet("rust", expr);
        assert!(expr_res.wrapped);
        assert!(expr_res.code.contains("println!(\"{:?}\""));

        let try_frag = "let n: i32 = \"42\".parse()?;\nprintln!(\"{n}\");";
        let try_res = prepare_snippet("rust", try_frag);
        assert!(try_res.wrapped);
        assert!(try_res.code.contains("Result<(), Box<dyn std::error::Error>>"));
    }

    #[test]
    fn test_rust_non_main_functions_and_tests_and_trailing_expr() {
        let fn_only = "fn answer() -> i32 {\n    6 * 7\n}";
        let res = prepare_snippet("rust", fn_only);
        assert!(res.wrapped);
        assert!(res.code.contains("println!(\"{:?}\", answer());"));
        assert!(res.note.unwrap().contains("answer()"));

        let test_fn = "#[test]\nfn it_works() {\n    assert_eq!(2 + 2, 4);\n}";
        let test_res = prepare_snippet("rust", test_fn);
        assert!(test_res.wrapped);
        assert!(!test_res.code.contains("#[test]"));
        assert!(test_res.code.contains("it_works();"));

        let trailing = "let a = 20;\nlet b = 22;\na + b";
        let tr_res = prepare_snippet("rust", trailing);
        assert!(tr_res.wrapped);
        assert!(tr_res.code.contains("println!(\"{:?}\", __docrun_val);"));
    }

    #[test]
    fn test_c_and_cpp_snippet_wrapping_with_helper_function() {
        let c_frag = "int add(int a, int b) {\n    return a + b;\n}\nprintf(\"%d\\n\", add(20, 22));";
        let res = prepare_snippet("c", c_frag);
        assert!(res.wrapped);
        assert!(res.code.contains("#include <stdio.h>"));
        assert!(res.code.contains("int main(void)"));
        assert!(res.code.find("int add(").unwrap() < res.code.find("int main(void)").unwrap());

        let cpp_frag = "vector<int> v = {3, 1, 2};\nsort(v.begin(), v.end());\ncout << v[0] << endl;";
        let cpp_res = prepare_snippet("cpp", cpp_frag);
        assert!(cpp_res.wrapped);
        assert!(cpp_res.code.contains("#include <vector>"));
        assert!(cpp_res.code.contains("using namespace std;"));
        assert!(cpp_res.code.contains("int main()"));
    }

    #[test]
    fn test_c_and_cpp_non_main_functions_and_expressions() {
        let c_fn = "int answer(void) {\n    return 6 * 7;\n}";
        let c_res = prepare_snippet("c", c_fn);
        assert!(c_res.wrapped);
        assert!(c_res.code.contains("__docrun_print(answer());"));

        let c_expr = "2 + 40";
        let c_expr_res = prepare_snippet("c", c_expr);
        assert!(c_expr_res.wrapped);
        assert!(c_expr_res.code.contains("__docrun_print(2 + 40);"));

        let cpp_fn = "int add(int a = 20, int b = 22) {\n    return a + b;\n}";
        let cpp_res = prepare_snippet("cpp", cpp_fn);
        assert!(cpp_res.wrapped);
        assert!(cpp_res.code.contains("__docrun_print(add())"));

        let cpp_cls = "class Greeter {\npublic:\n    string hello() { return \"hi\"; }\n};";
        let cls_res = prepare_snippet("cpp", cpp_cls);
        assert!(cls_res.wrapped);
        assert!(cls_res.code.contains("__docrun_obj.hello()"));
    }

    #[test]
    fn test_go_snippet_auto_imports_main_and_non_main_fn() {
        let go_frag = "nums := []int{1, 2, 3}\nfmt.Println(strings.ToUpper(\"go\"), len(nums))";
        let res = prepare_snippet("go", go_frag);
        assert!(res.wrapped);
        assert!(res.code.contains("package main"));
        assert!(res.code.contains("\"fmt\""));
        assert!(res.code.contains("\"strings\""));
        assert!(res.code.contains("func main()"));
        assert!(!res.code.contains("\"time\""));

        let go_fn = "func answer() int {\n    return 6 * 7\n}";
        let fn_res = prepare_snippet("go", go_fn);
        assert!(fn_res.wrapped);
        assert!(fn_res.code.contains("\"fmt\""));
        assert!(fn_res.code.contains("fmt.Println(answer())"));

        let go_expr = "strings.ToUpper(\"go\")";
        let expr_res = prepare_snippet("go", go_expr);
        assert!(expr_res.wrapped);
        assert!(expr_res.code.contains("fmt.Println(strings.ToUpper(\"go\"))"));
    }

    #[test]
    fn test_java_snippets_expressions_methods_and_classes() {
        let full = "import java.util.*;\npublic class Main {\n    public static void main(String[] args) {\n        System.out.println(\"ok\");\n    }\n}\n";
        assert!(!prepare_snippet("java", full).wrapped);

        let stmts = "var nums = List.of(1, 2, 3);\nSystem.out.println(nums.size());";
        let res = prepare_snippet("java", stmts);
        assert!(res.wrapped);
        assert!(res.code.contains("import java.util.*;"));
        assert!(res.code.contains("public class Main"));
        assert!(res.code.contains("new Main().__docrun_run();"));

        let expr = "Math.pow(2, 10)";
        let expr_res = prepare_snippet("java", expr);
        assert!(expr_res.wrapped);
        assert!(expr_res.code.contains("System.out.println(Math.pow(2, 10));"));

        let method_only = "int answer() {\n    return 6 * 7;\n}";
        let m_res = prepare_snippet("java", method_only);
        assert!(m_res.wrapped);
        assert!(m_res.code.contains("System.out.println(answer());"));

        let cls_only = "public class Demo {\n    public int compute() { return 42; }\n}";
        let cls_res = prepare_snippet("java", cls_only);
        assert!(cls_res.wrapped);
        assert!(cls_res.code.contains("public class Main"));
        assert!(cls_res.code.contains("System.out.println(new Demo().compute());"));
        assert!(cls_res.code.contains("\nclass Demo {"));
    }

    #[test]
    fn test_zig_snippets_and_non_main_fn() {
        let stmts = "const x: i32 = 42;\nstd.debug.print(\"{d}\\n\", .{x});";
        let res = prepare_snippet("zig", stmts);
        assert!(res.wrapped);
        assert!(res.code.contains("const std = @import(\"std\");"));
        assert!(res.code.contains("pub fn main() !void"));

        let fn_only = "fn answer() i32 {\n    return 42;\n}";
        let fn_res = prepare_snippet("zig", fn_only);
        assert!(fn_res.wrapped);
        assert!(fn_res.code.contains("answer()"));
        assert!(fn_res.code.contains("std.debug.print"));
    }

    #[test]
    fn test_python_js_ts_ruby_and_bash_snippets() {
        let py_repl = ">>> x = 6 * 7\n>>> print(x)\n42\n";
        let py_res = prepare_snippet("python", py_repl);
        assert!(py_res.wrapped);
        assert_eq!(py_res.code, "x = 6 * 7\nprint(x)\n");

        let py_expr = "2 ** 10";
        assert_eq!(prepare_snippet("python", py_expr).code, "print(repr(2 ** 10))\n");

        let py_fn = "def answer():\n    return 6 * 7\n";
        let py_fn_res = prepare_snippet("python", py_fn);
        assert!(py_fn_res.wrapped);
        assert!(py_fn_res.code.contains("__docrun_res = answer()"));

        let py_trailing = "x = 6\ny = 7\nx * y";
        let py_tr_res = prepare_snippet("python", py_trailing);
        assert!(py_tr_res.wrapped);
        assert!(py_tr_res.code.contains("print(repr(x * y))"));

        let js_expr = "[1, 2, 3].map(x => x * 2)";
        assert!(prepare_snippet("javascript", js_expr)
            .code
            .contains("console.log([1, 2, 3].map(x => x * 2));"));

        let ts_fn = "function greet(): string {\n  return 'hello ts';\n}";
        let ts_res = prepare_snippet("typescript", ts_fn);
        assert!(ts_res.wrapped);
        assert!(ts_res.code.contains("const __docrun_res = greet();"));

        let js_await = "const v = await Promise.resolve(42);\nconsole.log(v);";
        let aw_res = prepare_snippet("javascript", js_await);
        assert!(aw_res.wrapped);
        assert!(aw_res.code.starts_with("(async () => {"));

        let rb_fn = "def answer\n  6 * 7\nend";
        let rb_res = prepare_snippet("ruby", rb_fn);
        assert!(rb_res.wrapped);
        assert!(rb_res.code.contains("__docrun_res = answer()"));

        let sh_prompt = "$ echo hello\n$ echo world";
        assert_eq!(
            prepare_snippet("bash", sh_prompt).code,
            "echo hello\necho world\n"
        );
    }

    #[test]
    fn test_stderr_line_remapping() {
        let stderr = " --> main.rs:5:12\nerror in main.rs:7:1";
        let mapped = remap_stderr_lines(stderr, "main.rs", 2);
        assert_eq!(mapped, " --> main.rs:3:12\nerror in main.rs:5:1");
    }
}
