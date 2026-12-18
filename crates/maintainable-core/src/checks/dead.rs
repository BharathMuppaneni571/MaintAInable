//! Dead code and leftover debugging: private functions nothing calls,
//! lines after a return that can never run, and debug output or breakpoints
//! that were left behind.

use std::sync::LazyLock;

use regex::Regex;

use super::{File, Text, Words, is_function, is_test_path, issue, owner};
use crate::report::{ChangedFunction, Issue, IssueKind, Severity};

/// Stops a program wherever it runs, so it is always worth flagging.
static BREAKPOINT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:^|[^\w.])(?:debugger\s*;?\s*$|breakpoint\(\)|pdb\.set_trace\(\)|ipdb\.set_trace\(\)|dbg!\()").unwrap()
});

/// Plain output, only flagged inside functions that changed, since some
/// programs print on purpose.
static PRINT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:^|[^\w.])(?:console\.(?:log|debug|trace)\(|print\(|println!\(|eprintln!\(|fmt\.Print(?:ln|f)?\(|System\.out\.print(?:ln)?\(|Console\.WriteLine\()").unwrap()
});

static TERMINAL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(?:return\b|throw\b|raise\b|break\b|continue\b|panic!\()").unwrap());

/// Whether a free function can be reached from outside its file.
fn is_private(file: &File, lines: &[&str], start: usize, name: &str) -> bool {
    let line = lines.get(start).copied().unwrap_or("");
    let t = line.trim_start();
    let indent = line.len() - t.len();
    let above = |n: usize| if start >= n { lines[start - n].trim_start() } else { "" };
    match file.lang {
        "javascript" | "typescript" | "tsx" => {
            indent == 0 && !t.starts_with("export") && !t.contains("module.exports") && (t.starts_with("function ") || t.starts_with("async function ") || t.starts_with("const ") || t.starts_with("let "))
        }
        "python" => indent == 0 && name.starts_with('_') && !name.starts_with("__") && !above(1).starts_with('@'),
        "rust" => {
            indent == 0 && t.starts_with("fn ") && name != "main" && !above(1).starts_with("#[")
        }
        "go" => {
            indent == 0 && t.starts_with("func ") && !t.starts_with("func (") && name.chars().next().is_some_and(char::is_lowercase) && !matches!(name, "main" | "init")
        }
        "java" | "csharp" => t.starts_with("private ") && !t.contains(" static void main") && !above(1).starts_with('@') && !above(1).starts_with('['),
        "kotlin" | "swift" | "php" => (t.starts_with("private ") || t.starts_with("fileprivate ")) && !above(1).starts_with('@') && !above(1).starts_with("#["),
        // C and C++ `static` functions are visible only in their own file
        "c" | "cpp" => indent == 0 && t.starts_with("static ") && !t.starts_with("static inline"),
        _ => false,
    }
}

fn closes(t: &str) -> bool {
    t.starts_with('}') || t.starts_with(')') || t.starts_with(']') || t.starts_with("case ") || t.starts_with("default") || t.starts_with("else") || t.starts_with("elif") || t.starts_with("except") || t.starts_with("finally") || t.starts_with("catch") || t.starts_with("#") || t.starts_with("//")
}

/// Whether the statement on `i` ends on that line (not a multi-line return).
fn complete(lang: &str, t: &str) -> bool {
    let t = t.split("//").next().unwrap_or(t).trim_end();
    let open = t.matches(['(', '[', '{']).count();
    let close = t.matches([')', ']', '}']).count();
    if open != close {
        return false;
    }
    match lang {
        "python" | "go" | "kotlin" | "swift" => !t.ends_with(['\\', ',', '+', '-', '&', '|', '.']),
        "rust" => t.ends_with(';') || t == "break" || t == "continue",
        _ => t.ends_with(';') || matches!(t, "break" | "continue" | "return"),
    }
}

pub fn check(file: &File, text: &Text, words: &Words, changed: &[&ChangedFunction], out: &mut Vec<Issue>) {
    if is_test_path(file.rel) {
        return;
    }
    let lines = &text.lines;

    // Private functions that no file mentions besides their own definition.
    for (f, id) in file.functions.iter().zip(file.ids) {
        if !is_function(f) || f.name.is_empty() {
            continue;
        }
        let start = f.range.start_line as usize;
        if words.all.get(f.name.as_str()).copied().unwrap_or(0) == 1 && is_private(file, lines, start, &f.name) {
            let mut found = issue(IssueKind::DeadCode, Severity::Warning, file.rel, start, format!("`{}` is never called. It may be safe to delete.", f.qualified_name));
            found.function = Some(id.clone());
            out.push(found);
        }
    }

    // Lines straight after a return at the same depth never run.
    let mut i = 0;
    while i < lines.len() {
        let line = lines[i];
        let t = line.trim_start();
        if TERMINAL.is_match(t) && !text.is_comment(file.lang, i) && complete(file.lang, t) {
            let indent = line.len() - t.len();
            if let Some(next) = (i + 1..lines.len()).find(|&j| !lines[j].trim().is_empty()) {
                let nl = lines[next];
                let nt = nl.trim_start();
                let nindent = nl.len() - nt.len();
                if nindent == indent && !closes(nt) && !nt.ends_with(':') && owner(file, next).is_some() && owner(file, next) == owner(file, i) {
                    let mut found = issue(IssueKind::DeadCode, Severity::Warning, file.rel, next, "This line can never run: the line above always leaves first.".to_string());
                    found.function = owner(file, next).map(str::to_string);
                    out.push(found);
                    i = next;
                }
            }
        }
        i += 1;
    }

    // Debug output and breakpoints.
    let in_changed = |line: usize| changed.iter().any(|c| c.range.start_line as usize <= line && line <= c.range.end_line as usize);
    for (i, line) in lines.iter().enumerate() {
        if text.is_comment(file.lang, i) {
            continue;
        }
        let code = if file.lang == "python" || file.lang == "ruby" { line.split(" #").next().unwrap_or(line) } else { line.split(" //").next().unwrap_or(line) };
        if BREAKPOINT.is_match(code) {
            let mut found = issue(IssueKind::DeadCode, Severity::Warning, file.rel, i, "A debugging breakpoint was left in. It stops the program when it runs.".to_string());
            found.function = owner(file, i).map(str::to_string);
            out.push(found);
        } else if PRINT.is_match(code) && in_changed(i) {
            let mut found = issue(IssueKind::DeadCode, Severity::Info, file.rel, i, "Debug output in new code. Remove it, or use the project's logger if it should stay.".to_string());
            found.function = owner(file, i).map(str::to_string);
            out.push(found);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::extract::ExtractedFunction;
    use crate::report::Range;

    fn func(name: &str, start: u32, end: u32) -> ExtractedFunction {
        ExtractedFunction {
            name: name.into(),
            qualified_name: name.into(),
            range: Range { start_line: start, start_char: 0, end_line: end, end_char: 0 },
            metrics: Default::default(),
            increments: vec![],
            fingerprints: vec![],
            short_names: 0,
            magic_numbers: 0,
            split: None,
            long_conditions: vec![],
            empty_catches: vec![],
        }
    }

    #[test]
    fn finds_unused_unreachable_and_debug() {
        let src = "function helper() {\n  return 1;\n}\nexport function main(x) {\n  debugger;\n  if (x) {\n    return 2;\n    console.log('never');\n  }\n  console.log(x);\n  return 3;\n}\n";
        let functions = vec![func("helper", 0, 2), func("main", 3, 11)];
        let ids = vec!["h".to_string(), "m".to_string()];
        let file = File {
            rel: "src/a.ts",
            lang: "typescript",
            content: src.as_bytes(),
            functions: &functions,
            ids: &ids,
            settings: crate::config::FileSettings { preset: Default::default(), checks: Default::default() },
        };
        let words = Words::new(&[(&file, src)]);
        let changed = ChangedFunction {
            id: "m".into(),
            path: "src/a.ts".into(),
            name: "main".into(),
            qualified_name: "main".into(),
            range: functions[1].range,
            status: crate::report::ChangeStatus::New,
            verdict: crate::report::Verdict::Pass,
            reasons: vec![],
            metrics: Default::default(),
            before: None,
            similar_to: None,
            increments: vec![],
            ignored: None,
            changed_lines: 0,
            review_seconds: 0,
        };
        let mut out = Vec::new();
        check(&file, &Text::new(src), &words, &[&changed], &mut out);
        let at: Vec<(u32, &str)> = out.iter().map(|i| (i.line, i.message.split(' ').next().unwrap())).collect();
        assert_eq!(at, [(0, "`helper`"), (7, "This"), (4, "A"), (7, "Debug"), (9, "Debug")], "{out:#?}");
    }

    fn unused(rel: &str, lang: &'static str, src: &str, functions: &[ExtractedFunction]) -> Vec<String> {
        let ids: Vec<String> = functions.iter().map(|f| f.name.clone()).collect();
        let file = File {
            rel,
            lang,
            content: src.as_bytes(),
            functions,
            ids: &ids,
            settings: crate::config::FileSettings { preset: Default::default(), checks: Default::default() },
        };
        let words = Words::new(&[(&file, src)]);
        let mut out = Vec::new();
        check(&file, &Text::new(src), &words, &[], &mut out);
        out.into_iter().map(|i| i.message).collect()
    }

    #[test]
    fn private_functions_in_the_new_languages() {
        let c = "static int helper(void) {
  return 1;
}
int main(void) {
  return 0;
}
";
        assert_eq!(unused("a.c", "c", c, &[func("helper", 0, 2), func("main", 3, 5)]), ["`helper` is never called. It may be safe to delete."]);
        let kt = "class A {
    private fun helper() = 1
    fun run() = 2
}
";
        assert_eq!(unused("A.kt", "kotlin", kt, &[func("helper", 1, 1), func("run", 2, 2)]).len(), 1);
        // a Ruby `return ... if` guard is not the end of the method
        let rb = "def run(x)
  return 1 if x
  x + 1
end
";
        assert!(unused("a.rb", "ruby", rb, &[func("run", 0, 3)]).is_empty());
    }
}
