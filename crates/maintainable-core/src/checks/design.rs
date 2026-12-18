//! Design: conditions that join too many checks, classes and files that
//! have grown too big, and JavaScript or TypeScript files that import each
//! other in a loop. Each is a sign that the code does too much in one place,
//! which is how AI-written code tends to grow when it's extended prompt by prompt.

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};

use super::{File, Text, imports, is_function, is_test_path, issue, owner};
use crate::config::Preset;
use crate::report::{Issue, IssueKind, Severity};

struct Limits {
    /// Checks joined with `and` or `or` in one expression.
    checks: u32,
    methods: usize,
    class_lines: u32,
    file_lines: usize,
}

fn limits(p: Preset) -> Limits {
    match p {
        Preset::Strict => Limits { checks: 4, methods: 20, class_lines: 400, file_lines: 600 },
        Preset::Balanced => Limits { checks: 5, methods: 30, class_lines: 600, file_lines: 1000 },
        Preset::Relaxed => Limits { checks: 6, methods: 45, class_lines: 1000, file_lines: 1500 },
    }
}

pub fn check(file: &File, text: &Text, out: &mut Vec<Issue>) {
    let l = limits(file.settings.preset);
    for f in file.functions {
        for &(line, checks, one_value) in &f.long_conditions {
            if checks >= l.checks {
                let message = if one_value {
                    format!("This condition compares one value with {checks} others in a row. A list or a set of them, checked with one call like `allowed.includes(x)`, reads faster and is easier to extend.")
                } else {
                    format!("This condition joins {checks} checks, so a reader has to hold them all at once. Give it a name, like `canRetry`, or split it.")
                };
                let mut found = issue(IssueKind::Design, Severity::Info, file.rel, line as usize, message);
                found.function = owner(file, line as usize).map(str::to_string);
                out.push(found);
            }
        }
    }
    if is_test_path(file.rel) {
        return;
    }
    big_classes(file, &l, out);
    let code_lines = text.lines.iter().enumerate().filter(|(i, s)| !s.trim().is_empty() && !text.is_comment(file.lang, *i)).count();
    // A long file of data or settings, with few functions, is fine.
    let functions = file.functions.iter().filter(|f| is_function(f)).count();
    if code_lines > l.file_lines && functions >= 3 {
        out.push(issue(
            IssueKind::Design,
            Severity::Info,
            file.rel,
            0,
            format!("This file has {code_lines} lines of code, over the {} this preset allows. Files this long usually hold more than one job; moving each into its own file makes them easier to find and change.", l.file_lines),
        ));
    }
}

/// Classes (and other types) with too many methods or lines of code.
fn big_classes(file: &File, l: &Limits, out: &mut Vec<Issue>) {
    let functions: HashSet<&str> = file.functions.iter().filter(|f| is_function(f)).map(|f| f.qualified_name.as_str()).collect();
    // Owner name -> (methods, lines, first line).
    let mut classes: BTreeMap<&str, (usize, u32, u32)> = BTreeMap::new();
    for f in file.functions.iter().filter(|f| is_function(f)) {
        let Some((owner, _)) = f.qualified_name.rsplit_once('.') else { continue };
        if functions.contains(owner) {
            continue; // a function inside a function, not a method
        }
        let e = classes.entry(owner).or_insert((0, 0, f.range.start_line));
        e.0 += 1;
        e.1 += f.metrics.sloc;
        e.2 = e.2.min(f.range.start_line);
    }
    for (name, (methods, lines, first)) in classes {
        if methods <= l.methods && lines <= l.class_lines {
            continue;
        }
        let short = name.rsplit('.').next().unwrap_or(name);
        out.push(issue(
            IssueKind::Design,
            Severity::Info,
            file.rel,
            first as usize,
            format!("`{short}` has {methods} methods and {lines} lines of code. A class this big usually does several jobs; splitting it by job makes each part easier to test and change."),
        ));
    }
}

const JS_LANGS: &[&str] = &["javascript", "typescript", "tsx"];
const EXTS: &[&str] = &["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"];

/// JavaScript and TypeScript files that import each other in a loop.
/// Type-only imports are left out: they disappear when the code is built.
pub fn import_loops(files: &[(&File, &str)]) -> Vec<Issue> {
    let paths: HashMap<&str, usize> = files.iter().enumerate().filter(|(_, (f, _))| JS_LANGS.contains(&f.lang)).map(|(i, (f, _))| (f.rel, i)).collect();
    // edges[i] = (target, line)
    let mut edges: Vec<Vec<(usize, usize)>> = vec![Vec::new(); files.len()];
    for (&rel, &i) in &paths {
        let dir = rel.rsplit_once('/').map_or("", |p| p.0);
        let mut type_block = false;
        for (n, line) in files[i].1.lines().enumerate() {
            let t = line.trim_start();
            if t.starts_with("import type") || t.starts_with("export type") {
                type_block = !t.contains(" from ");
                continue;
            }
            let spec = imports::JS_FROM.captures(line).and_then(|c| c.get(1).or(c.get(2)).or(c.get(3))).or_else(|| {
                // `require` only: `import()` loads later, so it can't make a loop at load time.
                imports::JS_CALL.captures(line).filter(|c| c.get(0).is_some_and(|m| m.as_str().starts_with("require"))).and_then(|c| c.get(1))
            });
            let Some(spec) = spec.map(|m| m.as_str()) else { continue };
            if std::mem::take(&mut type_block) || !spec.starts_with('.') {
                continue;
            }
            if let Some(target) = resolve(dir, spec, &paths) {
                if target != i && !edges[i].iter().any(|e| e.0 == target) {
                    edges[i].push((target, n));
                }
            }
        }
    }
    let mut out = Vec::new();
    for scc in strongly_connected(&edges).into_iter().filter(|c| c.len() > 1) {
        let start = *scc.iter().min_by_key(|&&i| files[i].0.rel).unwrap();
        let members: HashSet<usize> = scc.iter().copied().collect();
        let Some(path) = shortest_loop(start, &edges, &members) else { continue };
        let names: Vec<&str> = path.iter().map(|&i| files[i].0.rel.rsplit('/').next().unwrap_or(files[i].0.rel)).collect();
        let line = edges[start].iter().find(|e| e.0 == path[1]).map_or(0, |e| e.1);
        let more = if scc.len() + 1 > path.len() { format!(" In all, {} files are tied together this way.", scc.len()) } else { String::new() };
        out.push(issue(
            IssueKind::Design,
            Severity::Info,
            files[start].0.rel,
            line,
            format!("These files import each other in a loop: {}. None of them can be loaded, tested or changed on its own; moving what they share into a file of its own breaks the loop.{more}", names.join(" → ")),
        ));
    }
    out
}

fn resolve(dir: &str, spec: &str, paths: &HashMap<&str, usize>) -> Option<usize> {
    let mut parts: Vec<&str> = if dir.is_empty() { Vec::new() } else { dir.split('/').collect() };
    for seg in spec.split('/') {
        match seg {
            "." | "" => {}
            ".." => {
                parts.pop()?;
            }
            s => parts.push(s),
        }
    }
    let base = parts.join("/");
    let stem = [".js", ".jsx", ".mjs", ".cjs"].iter().find_map(|e| base.strip_suffix(e));
    EXTS.iter()
        .find_map(|e| paths.get(format!("{base}{e}").as_str()))
        .or_else(|| EXTS[1..].iter().find_map(|e| paths.get(format!("{base}/index{e}").as_str())))
        .or_else(|| stem.and_then(|s| [".ts", ".tsx", ".mts", ".cts"].iter().find_map(|e| paths.get(format!("{s}{e}").as_str()))))
        .copied()
}

/// Tarjan's algorithm, without recursion so deep import chains can't overflow the stack.
fn strongly_connected(edges: &[Vec<(usize, usize)>]) -> Vec<Vec<usize>> {
    let n = edges.len();
    let (mut index, mut low, mut on) = (vec![usize::MAX; n], vec![0; n], vec![false; n]);
    let (mut next, mut stack, mut out) = (0, Vec::new(), Vec::new());
    for root in 0..n {
        if index[root] != usize::MAX {
            continue;
        }
        let mut work = vec![(root, 0usize)];
        while let Some(&mut (v, ref mut at)) = work.last_mut() {
            if *at == 0 {
                index[v] = next;
                low[v] = next;
                next += 1;
                stack.push(v);
                on[v] = true;
            }
            if let Some(&(w, _)) = edges[v].get(*at) {
                *at += 1;
                if index[w] == usize::MAX {
                    work.push((w, 0));
                } else if on[w] {
                    low[v] = low[v].min(index[w]);
                }
                continue;
            }
            work.pop();
            if let Some(&(parent, _)) = work.last() {
                low[parent] = low[parent].min(low[v]);
            }
            if low[v] == index[v] {
                let mut scc = Vec::new();
                while let Some(w) = stack.pop() {
                    on[w] = false;
                    scc.push(w);
                    if w == v {
                        break;
                    }
                }
                out.push(scc);
            }
        }
    }
    out
}

/// The shortest way from `start` back to itself, inside one tangle.
fn shortest_loop(start: usize, edges: &[Vec<(usize, usize)>], members: &HashSet<usize>) -> Option<Vec<usize>> {
    let mut prev: HashMap<usize, usize> = HashMap::new();
    let mut queue = VecDeque::from([start]);
    while let Some(v) = queue.pop_front() {
        for &(w, _) in &edges[v] {
            if !members.contains(&w) {
                continue;
            }
            if w == start {
                let mut chain = vec![v];
                while chain[chain.len() - 1] != start {
                    chain.push(prev[&chain[chain.len() - 1]]);
                }
                chain.reverse();
                chain.push(start);
                return Some(chain);
            }
            if let std::collections::hash_map::Entry::Vacant(e) = prev.entry(w) {
                e.insert(v);
                queue.push_back(w);
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{Checks, FileSettings};

    fn file<'a>(rel: &'a str, lang: &'static str, src: &'a str) -> File<'a> {
        File { rel, lang, content: src.as_bytes(), functions: &[], ids: &[], settings: FileSettings { preset: Preset::Balanced, checks: Checks::default() } }
    }

    #[test]
    fn long_conditions_and_big_classes() {
        let src = "class Big {\n".to_string()
            + &(0..32).map(|i| format!("  m{i}() {{ return {i}; }}\n")).collect::<String>()
            + "}\nfunction ok(a, b, c, d) {\n  if (a && b && c && d) return 1;\n  if (a && b || c && d || a) return 2;\n  if (k === 'a' || k === 'b' || (k === 'c') || k === 'd' || k === 'e') return 3;\n  return x ?? y ?? z ?? w ?? v;\n}\n";
        let spec = crate::lang::by_id("typescript").unwrap();
        let fx = crate::extract::extract(spec, src.as_bytes()).unwrap();
        let ids: Vec<String> = fx.functions.iter().map(|f| f.qualified_name.clone()).collect();
        let f = File { functions: &fx.functions, ids: &ids, ..file("src/big.ts", "typescript", &src) };
        let mut out = Vec::new();
        check(&f, &Text::new(&src), &mut out);
        let got: Vec<String> = out.iter().map(|i| format!("{}: {}", i.line, i.message.split([',', '.']).next().unwrap())).collect();
        assert_eq!(got, vec!["36: This condition joins 5 checks", "37: This condition compares one value with 5 others in a row", "1: `Big` has 32 methods and 32 lines of code"], "{got:#?}");
        let strict = File { settings: FileSettings { preset: Preset::Strict, checks: Checks::default() }, ..f };
        let mut out = Vec::new();
        check(&strict, &Text::new(&src), &mut out);
        assert_eq!(out.iter().filter(|i| i.message.starts_with("This condition")).count(), 3);
    }

    #[test]
    fn finds_import_loops_but_not_type_imports() {
        let a = "import { b } from './b';\nexport const a = 1;\n";
        let b = "import { c } from \"../lib/c.js\";\nexport const b = 2;\n";
        let c = "const { a } = require('../src/a');\nmodule.exports = { c: 3 };\n";
        let d = "import type { A } from './e';\nimport {\n  x,\n} from './e';\n";
        let e = "import type {\n  D,\n} from './d';\nexport const x = 1;\n";
        let files = [file("src/a.ts", "typescript", a), file("src/b.ts", "typescript", b), file("lib/c.ts", "typescript", c), file("src/d.ts", "typescript", d), file("src/e.ts", "typescript", e)];
        let refs: Vec<(&File, &str)> = files.iter().map(|f| (f, std::str::from_utf8(f.content).unwrap())).collect();
        let out = import_loops(&refs);
        assert_eq!(out.len(), 1, "{out:#?}");
        assert_eq!(out[0].path, "lib/c.ts");
        assert_eq!(out[0].line, 0);
        assert!(out[0].message.contains("c.ts → a.ts → b.ts → c.ts"), "{}", out[0].message);
    }
}
