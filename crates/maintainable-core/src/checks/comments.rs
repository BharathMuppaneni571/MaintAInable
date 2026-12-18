//! Comment drift: doc comments that list parameters the function no longer
//! has, or miss ones it does. A stale comment misleads the next reader, and
//! AI edits often change a signature without touching its docs.

use std::collections::HashSet;
use std::sync::LazyLock;

use regex::Regex;

use super::{File, Text, is_function, issue};
use crate::report::{Issue, IssueKind, Severity};

static JSDOC_PARAM: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"@param\s+(?:\{[^}]*\}\s*)?\[?\.{0,3}([A-Za-z_$][\w$]*)").unwrap());
static CS_PARAM: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"<param\s+name\s*=\s*"([^"]+)""#).unwrap());
static RS_ARG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\s*///\s*[*-]\s*`([A-Za-z_][A-Za-z0-9_]*)`").unwrap());
static PY_GOOGLE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\s*\*{0,2}([A-Za-z_]\w*)\s*(?:\([^)]*\))?\s*:").unwrap());
static PY_REST: LazyLock<Regex> = LazyLock::new(|| Regex::new(r":param\s+(?:[\w\[\], .|]+\s+)?\*{0,2}([A-Za-z_]\w*)\s*:").unwrap());
static PY_NUMPY: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\s*\*{0,2}([A-Za-z_]\w*)\s*:\s*\S").unwrap());
static IDENT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[A-Za-z_$][\w$]*").unwrap());

const SKIP: &[&str] = &["self", "cls", "this", "mut", "ref", "out", "in", "params", "final", "const"];

/// Parameter names from the signature that starts at `start`, or None when
/// they can't be read reliably (destructuring, no parentheses).
pub(crate) fn signature_params(lines: &[&str], start: usize, lang: &str) -> Option<Vec<String>> {
    let text: String = lines.iter().skip(start).take(30).copied().collect::<Vec<_>>().join("\n");
    let open = text.find('(')?;
    // Arrow functions without parentheses, or a call before the signature.
    if text[..open].contains("=>") || text[..open].contains('\n') && lang != "python" && lang != "rust" {
        return None;
    }
    let mut depth = 0i32;
    let mut end = None;
    let bytes = text.as_bytes();
    let mut pieces = Vec::new();
    let mut piece_start = open + 1;
    for (i, &b) in bytes.iter().enumerate().skip(open) {
        match b {
            b'(' | b'[' | b'{' => depth += 1,
            b'<' if lang != "python" => depth += 1,
            b'>' if lang != "python" && i > 0 && bytes[i - 1] != b'=' && bytes[i - 1] != b'-' => depth -= 1,
            b')' | b']' | b'}' => {
                depth -= 1;
                if depth == 0 {
                    pieces.push(&text[piece_start..i]);
                    end = Some(i);
                    break;
                }
            }
            b',' if depth == 1 => {
                pieces.push(&text[piece_start..i]);
                piece_start = i + 1;
            }
            _ => {}
        }
    }
    end?;
    let mut names = Vec::new();
    for p in pieces {
        let p = p.trim();
        if p.is_empty() {
            continue;
        }
        let p = p.trim_start_matches("...").trim_start_matches('*').trim_start_matches('&').trim();
        if p.starts_with('{') || p.starts_with('[') || p.starts_with('(') {
            return None;
        }
        let name = match lang {
            "java" | "csharp" | "go" if lang != "go" => {
                let before = p.split('=').next().unwrap_or(p);
                IDENT.find_iter(before).last().map(|m| m.as_str())
            }
            "go" => p.split_whitespace().next(),
            _ => {
                let before = p.split([':', '=', '?']).next().unwrap_or(p);
                let before = before.trim_start_matches('@');
                IDENT
                    .find_iter(before)
                    .map(|m| m.as_str())
                    .filter(|w| !matches!(*w, "public" | "private" | "protected" | "readonly" | "override" | "mut")).last()
            }
        };
        if let Some(n) = name.filter(|n| !SKIP.contains(n)) {
            names.push(n.to_string());
        }
    }
    Some(names)
}

/// (name, line) for each parameter the doc comment lists.
fn doc_params(lines: &[&str], start: usize, lang: &str) -> Vec<(String, usize)> {
    let mut out = Vec::new();
    if lang == "python" {
        // The docstring is the first statement after the signature.
        let Some(sig_end) = (start..lines.len().min(start + 30)).find(|&i| lines[i].trim_end().ends_with(':')) else { return out };
        let Some(first) = (sig_end + 1..lines.len()).find(|&i| !lines[i].trim().is_empty()) else { return out };
        let t = lines[first].trim_start().trim_start_matches(['r', 'R', 'u', 'U']);
        let quote = if t.starts_with("\"\"\"") { "\"\"\"" } else if t.starts_with("'''") { "'''" } else { return out };
        let mut section = false;
        let mut numpy = false;
        for (i, line) in lines.iter().enumerate().skip(first) {
            let trimmed = line.trim();
            if i > first && trimmed.contains(quote) || i == first && trimmed.len() > 3 && trimmed[3..].contains(quote) {
                break;
            }
            if let Some(c) = PY_REST.captures(line) {
                out.push((c[1].to_string(), i));
                continue;
            }
            if matches!(trimmed, "Args:" | "Arguments:" | "Parameters:" | "Keyword Args:" | "Keyword Arguments:") {
                section = true;
                continue;
            }
            if trimmed == "Parameters" {
                numpy = true;
                continue;
            }
            if numpy && trimmed.chars().all(|c| c == '-') && !trimmed.is_empty() {
                section = true;
                continue;
            }
            if section {
                if trimmed.is_empty() {
                    continue;
                }
                // Another section ends this one.
                if trimmed.ends_with(':') && !trimmed.contains(' ') && !line.starts_with("        ") && PY_GOOGLE.captures(line).is_none_or(|c| c[1].len() + 1 == trimmed.len()) && matches!(trimmed, "Returns:" | "Raises:" | "Yields:" | "Examples:" | "Example:" | "Note:" | "Notes:" | "Attributes:" | "See Also:") {
                    section = false;
                    continue;
                }
                if numpy && (trimmed == "Returns" || trimmed == "Raises" || trimmed == "Yields") {
                    section = false;
                    continue;
                }
                let re: &Regex = if numpy { &PY_NUMPY } else { &PY_GOOGLE };
                // Entries sit one level in; descriptions sit deeper.
                let indent = line.len() - line.trim_start().len();
                let base = lines[first].len() - lines[first].trim_start().len();
                if indent <= base + 4 {
                    if let Some(c) = re.captures(line) {
                        out.push((c[1].to_string(), i));
                    }
                }
            }
        }
        return out;
    }
    // Comments above the function, skipping decorators and attributes.
    let mut i = start;
    while i > 0 {
        let t = lines[i - 1].trim_start();
        if t.starts_with('@') && !t.starts_with("@param") || t.starts_with("#[") || t.starts_with('[') && lang == "csharp" {
            i -= 1;
        } else {
            break;
        }
    }
    let mut block = Vec::new();
    let mut j = i;
    while j > 0 {
        let t = lines[j - 1].trim_start();
        if t.starts_with("///") || t.starts_with('*') || t.starts_with("/**") || t.ends_with("*/") {
            block.push(j - 1);
            j -= 1;
            if t.starts_with("/**") {
                break;
            }
        } else {
            break;
        }
    }
    block.reverse();
    let mut in_args = false;
    for k in block {
        let l = lines[k];
        if let Some(c) = JSDOC_PARAM.captures(l) {
            out.push((c[1].to_string(), k));
        } else if let Some(c) = CS_PARAM.captures(l) {
            out.push((c[1].to_string(), k));
        } else if lang == "rust" {
            let t = l.trim_start().trim_start_matches("///").trim();
            if t.starts_with('#') {
                in_args = t.trim_start_matches('#').trim().eq_ignore_ascii_case("arguments");
            } else if in_args {
                if let Some(c) = RS_ARG.captures(l) {
                    out.push((c[1].to_string(), k));
                }
            }
        }
    }
    out
}

pub fn check(file: &File, text: &Text, out: &mut Vec<Issue>) {
    if file.lang == "go" {
        return; // Go doc comments don't list parameters.
    }
    for (f, id) in file.functions.iter().zip(file.ids) {
        if !is_function(f) {
            continue;
        }
        let start = f.range.start_line as usize;
        let docs = doc_params(&text.lines, start, file.lang);
        if docs.is_empty() {
            continue;
        }
        let Some(actual) = signature_params(&text.lines, start, file.lang) else { continue };
        let have: HashSet<&str> = actual.iter().map(String::as_str).collect();
        let documented: HashSet<&str> = docs.iter().map(|(n, _)| n.as_str()).collect();
        for (name, line) in &docs {
            if !have.contains(name.as_str()) && !SKIP.contains(&name.as_str()) {
                let mut found = issue(
                    IssueKind::Comments,
                    Severity::Info,
                    file.rel,
                    *line,
                    format!("The doc comment of `{}` lists `{name}`, but the function has no such parameter.", f.qualified_name),
                );
                found.function = Some(id.clone());
                out.push(found);
            }
        }
        let missing: Vec<&str> = actual.iter().map(String::as_str).filter(|n| !documented.contains(n) && !n.starts_with('_')).collect();
        if !missing.is_empty() {
            let list = missing.iter().map(|n| format!("`{n}`")).collect::<Vec<_>>().join(", ");
            let mut found = issue(IssueKind::Comments, Severity::Info, file.rel, start, format!("The doc comment of `{}` doesn't mention {list}.", f.qualified_name));
            found.function = Some(id.clone());
            out.push(found);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_signatures() {
        let p = |src: &str, lang| signature_params(&src.lines().collect::<Vec<_>>(), 0, lang);
        assert_eq!(p("function f(a, b = 2, ...rest) {", "javascript").unwrap(), ["a", "b", "rest"]);
        assert_eq!(p("  constructor(private readonly svc: Map<string, number>, x?: T) {", "typescript").unwrap(), ["svc", "x"]);
        assert_eq!(p("def f(self, a: int, *args, b=3, **kw):", "python").unwrap(), ["a", "args", "b", "kw"]);
        assert_eq!(p("pub fn f(&mut self, a: &str,\n  b: Vec<(u8, u8)>) -> u8 {", "rust").unwrap(), ["a", "b"]);
        assert_eq!(p("public int f(final List<String> names, int n) {", "java").unwrap(), ["names", "n"]);
        assert!(p("function f({ a, b }) {", "javascript").is_none());
    }

    #[test]
    fn finds_drift() {
        let js = "/**\n * Adds.\n * @param {number} a first\n * @param {number} c gone\n */\nfunction add(a, b) {\n  return a + b;\n}\n";
        let py = "def add(a, b):\n    \"\"\"Adds.\n\n    Args:\n        a (int): first.\n        c: gone.\n\n    Returns:\n        int\n    \"\"\"\n    return a + b\n";
        for (src, lang, stale_line) in [(js, "javascript", 3), (py, "python", 5)] {
            let lines: Vec<&str> = src.lines().collect();
            let start = lines.iter().position(|l| l.contains("add(")).unwrap();
            let f = crate::extract::ExtractedFunction {
                name: "add".into(),
                qualified_name: "add".into(),
                range: crate::report::Range { start_line: start as u32, start_char: 0, end_line: start as u32 + 2, end_char: 0 },
                metrics: Default::default(),
                increments: vec![],
                fingerprints: vec![],
                short_names: 0,
                magic_numbers: 0,
                split: None,
                long_conditions: vec![],
                empty_catches: vec![],
            };
            let ids = vec!["id".to_string()];
            let file = File {
                rel: "a",
                lang,
                content: src.as_bytes(),
                functions: std::slice::from_ref(&f),
                ids: &ids,
                settings: crate::config::FileSettings { preset: Default::default(), checks: Default::default() },
            };
            let mut out = Vec::new();
            check(&file, &Text::new(src), &mut out);
            assert_eq!(out.len(), 2, "{lang}: {out:#?}");
            assert_eq!(out[0].line, stale_line);
            assert!(out[0].message.contains("lists `c`"));
            assert!(out[1].message.contains("doesn't mention `b`"));
        }
    }
}
