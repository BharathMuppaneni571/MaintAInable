//! Unfinished code: the placeholders an AI assistant leaves when it doesn't
//! write the whole thing ("... rest of the code", "implement the logic
//! here", "in a real app you would ..."), stubs that only throw "not
//! implemented", and TODO or FIXME notes added in new or changed code.
// maintainable-ignore-file: this file holds the patterns it looks for.

use std::sync::LazyLock;

use regex::Regex;

use super::{File, Text, is_test_path, issue, owner};
use crate::report::{ChangedFunction, Issue, IssueKind, Severity};

/// Comments that stand in for code that was never written.
static PLACEHOLDER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"(?i)",
        r"\.\.\.\s*\(?\s*(rest|remaining|existing|other|more|previous|same|your)\b",
        r"|\b(rest|remainder) of (the |your )?(code|implementation|logic|function|method|file|class|component)\b",
        r"|\b(implement|add|put|insert|write)\s+(the\s+|your\s+)?(actual\s+|real\s+|own\s+)?(logic|implementation|code|handling)\s+here\b",
        r"|\byour (code|logic|implementation) (goes )?here\b",
        r"|\bplaceholder (implementation|logic|code|value|data)\b",
        r"|\bin a real (app|application|implementation|project|system|world|scenario|codebase)\b",
        r"|\b(existing|unchanged) code (goes |stays )?here\b",
    ))
    .unwrap()
});
static TODO: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\b(TODO|FIXME|XXX|HACK)\b").unwrap());

struct Stub {
    re: Regex,
    langs: &'static [&'static str],
}

static STUBS: LazyLock<Vec<Stub>> = LazyLock::new(|| {
    let stub = |pattern: &str, langs: &'static [&'static str]| Stub { re: Regex::new(pattern).unwrap(), langs };
    // Only a message that says nothing else: "Unimplemented type x" is an error for bad input.
    let nd = r#"["'`]\s*(not\s+(yet\s+)?implemented(\s+yet)?|unimplemented|todo|implement\s+(me|this))\s*[.!]?\s*["'`]"#;
    vec![
        stub(r"\braise\s+NotImplementedError\b", &["python"]),
        stub(&format!(r"(?i)\bthrow\s+new\s+Error\s*\(\s*{nd}"), &["javascript", "typescript", "tsx"]),
        stub(&format!(r"(?i)\bthrow\s+new\s+\\?\w*Exception\s*\(\s*{nd}"), &["java", "php", "csharp", "cpp"]),
        stub(r"\bNotImplementedException\b", &["csharp"]),
        stub(r"\b(todo|unimplemented)!\s*\(", &["rust"]),
        stub(r"\bTODO\s*\(", &["kotlin"]),
        stub(&format!(r"(?i)\bfatalError\s*\(\s*{nd}"), &["swift"]),
        stub(&format!(r"(?i)\bpanic\s*\(\s*{nd}"), &["go"]),
    ]
});

pub fn check(file: &File, text: &Text, changed: &[&ChangedFunction], out: &mut Vec<Issue>) {
    let test = is_test_path(file.rel);
    let in_changed = |i: usize| changed.iter().any(|c| c.range.start_line as usize <= i && i <= c.range.end_line as usize);
    for (i, line) in text.lines.iter().enumerate() {
        if line.len() > 2000 {
            continue;
        }
        let message = if text.is_comment(file.lang, i) || trailing_comment(file.lang, line).is_some() {
            let comment = trailing_comment(file.lang, line).unwrap_or(line);
            if PLACEHOLDER.is_match(comment) {
                Some((Severity::Warning, "This comment stands in for code that was never written. Write the missing part, or remove the comment if nothing is missing.".to_string()))
            } else if in_changed(i) && TODO.is_match(comment) {
                let note = comment.trim().trim_start_matches(['/', '*', '#', ' ']).trim();
                let note: String = note.chars().take(80).collect();
                Some((Severity::Info, format!("New code with a note still open: \"{note}\". Finish it, or track it somewhere it won't be forgotten.")))
            } else {
                None
            }
        } else if !test && STUBS.iter().any(|s| s.langs.contains(&file.lang) && s.re.is_match(line)) && !abstract_method(file, text, i) {
            Some((Severity::Warning, "This only says it isn't implemented yet, so calling it fails at run time.".to_string()))
        } else {
            None
        };
        if let Some((severity, message)) = message {
            let mut found = issue(IssueKind::Unfinished, severity, file.rel, i, message);
            found.function = owner(file, i).map(str::to_string);
            out.push(found);
        }
    }
}

/// The comment at the end of a code line, if there is one. Rough: it skips
/// `//` inside strings only when the line has no quotes before it.
fn trailing_comment<'a>(lang: &str, line: &'a str) -> Option<&'a str> {
    let marker = if matches!(lang, "python" | "ruby") { " #" } else { " //" };
    let at = line.find(marker)?;
    let before = &line[..at];
    if before.trim().is_empty() || before.contains(['"', '\'', '`']) {
        return None;
    }
    Some(&line[at + 1..])
}

/// Python's abstract methods, and methods of base classes generally, raise
/// NotImplementedError by design; only a plain function doing it is a stub.
fn abstract_method(file: &File, text: &Text, i: usize) -> bool {
    if file.lang != "python" {
        return false;
    }
    let inner = file.functions.iter().filter(|f| f.range.start_line as usize <= i && i <= f.range.end_line as usize).max_by_key(|f| f.range.start_line);
    if inner.is_some_and(|f| f.qualified_name.contains('.')) {
        return true;
    }
    let start = file.functions.iter().filter(|f| f.range.start_line as usize <= i && i <= f.range.end_line as usize).map(|f| f.range.start_line as usize).max().unwrap_or(i);
    text.lines[start.saturating_sub(3)..=start.min(text.lines.len() - 1)].iter().any(|l| l.contains("abstractmethod") || l.contains("@overload"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{Checks, FileSettings, Preset};
    use crate::report::{ChangeStatus, Metrics, Range, Verdict};

    fn run(rel: &str, ext: &str, src: &str, changed_lines: Option<(u32, u32)>) -> Vec<String> {
        let spec = crate::lang::for_path(std::path::Path::new(&format!("x.{ext}"))).unwrap();
        let fx = crate::extract::extract(spec, src.as_bytes()).unwrap();
        let ids: Vec<String> = fx.functions.iter().map(|f| f.qualified_name.clone()).collect();
        let file = File { rel, lang: spec.id, content: src.as_bytes(), functions: &fx.functions, ids: &ids, settings: FileSettings { preset: Preset::Balanced, checks: Checks::default() } };
        let changed: Vec<ChangedFunction> = changed_lines
            .map(|(s, e)| ChangedFunction {
                id: "x".into(),
                path: rel.into(),
                name: "f".into(),
                qualified_name: "f".into(),
                range: Range { start_line: s, start_char: 0, end_line: e, end_char: 0 },
                status: ChangeStatus::New,
                verdict: Verdict::Pass,
                reasons: vec![],
                metrics: Metrics::default(),
                before: None,
                similar_to: None,
                increments: vec![],
                ignored: None,
                changed_lines: 0,
                review_seconds: 0,
            })
            .into_iter()
            .collect();
        let refs: Vec<&ChangedFunction> = changed.iter().collect();
        let mut out = Vec::new();
        check(&file, &Text::new(src), &refs, &mut out);
        out.into_iter().map(|i| format!("{}: {}", i.line, i.message.split(['.', ':']).next().unwrap())).collect()
    }

    #[test]
    fn finds_placeholders_stubs_and_new_todos() {
        let ts = [
            "export function save(user: User) {",
            "  validate(user);",
            "  // ... rest of the save logic",
            "  // In a real app you would call the API here",
            "  return user; // TODO: handle conflicts",
            "}",
            "export function load(id: string): User {",
            "  throw new Error(\"Not implemented\");",
            "}",
            "// TODO: old note outside new code",
            "const msg = \"// ... rest of the code\";",
        ]
        .join("\n");
        let found = run("src/user.ts", "ts", &ts, Some((0, 5)));
        assert_eq!(found.len(), 4, "{found:#?}");
        assert!(found[0].starts_with("2: This comment stands in"));
        assert!(found[1].starts_with("3: This comment stands in"));
        assert!(found[2].starts_with("4: New code with a note still open"), "{}", found[2]);
        assert!(found[3].starts_with("7: This only says"));
        // Without a change set, TODOs aren't flagged.
        assert_eq!(run("src/user.ts", "ts", &ts, None).len(), 3);
    }

    #[test]
    fn abstract_methods_and_other_languages() {
        let py = "class Base:\n    @abstractmethod\n    def run(self):\n        raise NotImplementedError\n\ndef go():\n    raise NotImplementedError\n";
        assert_eq!(run("a.py", "py", py, None), vec!["6: This only says it isn't implemented yet, so calling it fails at run time"]);
        assert_eq!(run("a.rs", "rs", "fn f() -> u32 {\n    todo!()\n}\n", None).len(), 1);
        assert_eq!(run("A.kt", "kt", "fun f(): Int {\n    TODO(\"later\")\n}\n", None).len(), 1);
        assert_eq!(run("A.cs", "cs", "class A {\n  int F() { throw new NotImplementedException(); }\n}\n", None).len(), 1);
        assert_eq!(run("A.java", "java", "class A {\n  int f() { throw new UnsupportedOperationException(\"Not implemented yet\"); }\n}\n", None).len(), 1);
        // An error for bad input isn't a stub, and neither is a base class's method.
        assert!(run("a.ts", "ts", "function f(t) {\n  throw new Error(`Unimplemented type ${t}`);\n}\n", None).is_empty());
        assert!(run("a.py", "py", "class Base:\n    def send(self):\n        raise NotImplementedError\n", None).is_empty());
        // A stub in a test is a test double, not unfinished work.
        assert!(run("tests/test_a.py", "py", py, None).is_empty());
    }
}
