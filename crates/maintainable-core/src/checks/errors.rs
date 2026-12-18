//! Swallowed errors: `catch`, `except` and `rescue` blocks that do nothing
//! with the error, empty `if err != nil` blocks in Go, `Err(_) => {}` in Rust
//! and promise `.catch(() => {})`. AI-written code often adds these to make a
//! failure go quiet, which hides the next bug. A comment inside the block
//! counts as a decision, so it isn't flagged.
// maintainable-ignore-file: this file holds the patterns it looks for.

use std::collections::BTreeSet;
use std::sync::LazyLock;

use regex::Regex;

use super::{File, Text, is_test_path, issue, owner};
use crate::report::{Issue, IssueKind, Severity};

static GO_EMPTY: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\bif\s+\w*[eE]rr\w*\s*!=\s*nil\s*\{\s*\}").unwrap());
static RUST_ARM: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\bErr\s*\(\s*_\w*\s*\)\s*=>\s*(\{\s*\}|\(\s*\))").unwrap());
static JS_PROMISE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\.catch\(\s*(?:\(\s*\w*\s*\)|\w+|async\s*\(\s*\w*\s*\))\s*=>\s*\{\s*\}\s*\)|\.catch\(\s*function\s*\w*\s*\(\s*\w*\s*\)\s*\{\s*\}\s*\)").unwrap());

pub fn check(file: &File, text: &Text, out: &mut Vec<Issue>) {
    if is_test_path(file.rel) {
        return;
    }
    let word = match file.lang {
        "python" => "except",
        "ruby" => "rescue",
        _ => "catch",
    };
    let mut lines: BTreeSet<(usize, String)> = BTreeSet::new();
    for f in file.functions {
        for &l in &f.empty_catches {
            lines.insert((
                l as usize,
                format!("This {word} block drops the error, so a failure here goes unnoticed. Handle it, log it or let it through; if ignoring it is right, say why in a comment."),
            ));
        }
    }
    let rule: Option<(&Regex, &str)> = match file.lang {
        "go" => Some((&GO_EMPTY, "This `if err != nil` block is empty, so the error is dropped and a failure goes unnoticed.")),
        "rust" => Some((&RUST_ARM, "This match arm drops the error, so a failure here goes unnoticed. Handle it or pass it on with `?`.")),
        "javascript" | "typescript" | "tsx" => Some((&JS_PROMISE, "This promise's errors are caught and dropped, so a failure goes unnoticed.")),
        _ => None,
    };
    if let Some((re, message)) = rule {
        for (i, line) in text.lines.iter().enumerate() {
            if line.len() <= 2000 && !text.is_comment(file.lang, i) && re.is_match(line) {
                lines.insert((i, message.to_string()));
            }
        }
    }
    for (i, message) in lines {
        let mut found = issue(IssueKind::Errors, Severity::Warning, file.rel, i, message);
        found.function = owner(file, i).map(str::to_string);
        out.push(found);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{Checks, FileSettings, Preset};

    fn run(rel: &str, ext: &str, src: &str) -> Vec<u32> {
        let spec = crate::lang::for_path(std::path::Path::new(&format!("x.{ext}"))).unwrap();
        let fx = crate::extract::extract(spec, src.as_bytes()).unwrap();
        let ids: Vec<String> = fx.functions.iter().map(|f| f.qualified_name.clone()).collect();
        let file = File { rel, lang: spec.id, content: src.as_bytes(), functions: &fx.functions, ids: &ids, settings: FileSettings { preset: Preset::Balanced, checks: Checks::default() } };
        let mut out = Vec::new();
        check(&file, &Text::new(src), &mut out);
        out.into_iter().map(|i| i.line).collect()
    }

    #[test]
    fn empty_catch_blocks_in_each_language() {
        let ts = "function f() {\n  try { a(); } catch (e) {}\n  try { b(); } catch {\n    // the cache is optional\n  }\n  try { c(); } catch (e) { log(e); }\n  p.catch(() => {});\n  q.catch((e) => console.error(e));\n}\n";
        assert_eq!(run("src/a.ts", "ts", ts), vec![1, 6]);
        let py = "def f():\n    try:\n        a()\n    except Exception:\n        pass\n    try:\n        b()\n    except ValueError:\n        # bad input is fine here\n        pass\n    try:\n        c()\n    except KeyError as e:\n        raise Missing() from e\n\ntry:\n    import ujson as json\nexcept ImportError:\n    pass\n";
        assert_eq!(run("app.py", "py", py), vec![3]);
        let java = "class A {\n  void f() {\n    try { a(); } catch (IOException e) { }\n    try { b(); } catch (Exception e) { throw e; }\n  }\n}\n";
        assert_eq!(run("A.java", "java", java), vec![2]);
        let cs = "class A {\n  void F() {\n    try { A(); } catch (Exception) { }\n  }\n}\n";
        assert_eq!(run("A.cs", "cs", cs), vec![2]);
        let php = "<?php\nfunction f() {\n  try { a(); } catch (Exception $e) {}\n}\n";
        assert_eq!(run("a.php", "php", php), vec![2]);
        let rb = "def f\n  a\nrescue StandardError\nend\n\ndef g\n  b\nrescue StandardError => e\n  log(e)\nend\n";
        assert_eq!(run("a.rb", "rb", rb), vec![2]);
        let kt = "fun f() {\n    try {\n        a()\n    } catch (e: Exception) {\n    }\n}\n";
        assert_eq!(run("A.kt", "kt", kt), vec![3]);
        let swift = "func f() {\n    do {\n        try a()\n    } catch {\n    }\n}\n";
        assert_eq!(run("A.swift", "swift", swift), vec![3]);
        let cpp = "void f() {\n  try { a(); } catch (...) {}\n}\n";
        assert_eq!(run("a.cpp", "cpp", cpp), vec![1]);
        let go = "func f() {\n\tif err != nil {}\n\tif err := g(); err != nil { return err }\n}\n";
        assert_eq!(run("a.go", "go", go), vec![1]);
        let rs = "fn f() {\n    match g() {\n        Ok(v) => use_it(v),\n        Err(_) => {}\n    }\n}\n";
        assert_eq!(run("a.rs", "rs", rs), vec![3]);
        // Tests often catch on purpose.
        assert!(run("test/a.test.ts", "ts", ts).is_empty());
    }
}
