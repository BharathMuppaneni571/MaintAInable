//! Turns one source file into per-function metrics.
//!
//! The rules follow the plan's section 4:
//! * Named functions, methods, and lambdas assigned to a name are scored on
//!   their own. Nested named functions are scored separately and their
//!   complexity is not added to the parent.
//! * Anonymous callbacks belong to the enclosing function (they add nesting).
//! * Code outside any function becomes the pseudo-function `(top level)`.
//!
//! Cyclomatic complexity is 1 + decision points. Cognitive complexity follows
//! G. Ann Campbell's published method, and every increment is recorded with
//! its line so the editor can show exactly where each point came from.

use std::collections::HashSet;
use std::hash::{Hash, Hasher};

use serde::{Deserialize, Serialize};
use tree_sitter::{Node, Parser};

use crate::lang::{LangSpec, ParamStyle};
use crate::report::{Increment, Metrics, Range};

pub const TOP_LEVEL: &str = "(top level)";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExtractedFunction {
    pub name: String,
    pub qualified_name: String,
    pub range: Range,
    pub metrics: Metrics,
    pub increments: Vec<Increment>,
    /// Winnowing fingerprints of the normalized token stream (near-duplicate check).
    pub fingerprints: Vec<u64>,
    /// Distinct names of two characters or fewer, not counting the usual
    /// ones like `i` or `id`. Feeds the reading-time estimate.
    #[serde(default)]
    pub short_names: u32,
    /// Number literals other than 0, 1 and 2.
    #[serde(default)]
    pub magic_numbers: u32,
    /// The block worth moving into a function of its own, if any.
    #[serde(default)]
    pub split: Option<crate::split::Split>,
    /// Boolean expressions joining three checks or more: (line, checks, and
    /// whether every check compares the same value, like `x == a || x == b`).
    #[serde(default)]
    pub long_conditions: Vec<(u32, u32, bool)>,
    /// Lines of `catch` or `except` blocks that do nothing with the error.
    #[serde(default)]
    pub empty_catches: Vec<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileExtract {
    pub lang: String,
    pub sloc: u32,
    pub functions: Vec<ExtractedFunction>,
    /// Share of the file's bytes covered by syntax errors (0..1).
    pub error_ratio: f64,
}

thread_local! {
    static PARSERS: std::cell::RefCell<std::collections::HashMap<&'static str, Parser>> =
        std::cell::RefCell::new(std::collections::HashMap::new());
}

/// Parse and measure one file. Never panics on bad input; syntax errors are
/// reported through `error_ratio`.
pub fn extract(spec: &'static LangSpec, src: &[u8]) -> anyhow::Result<FileExtract> {
    PARSERS.with(|cell| {
        let mut map = cell.borrow_mut();
        let parser = match map.entry(spec.id) {
            std::collections::hash_map::Entry::Occupied(e) => e.into_mut(),
            std::collections::hash_map::Entry::Vacant(v) => {
                let mut p = Parser::new();
                p.set_language(&spec.language())?;
                v.insert(p)
            }
        };
        let tree = parser
            .parse(src, None)
            .ok_or_else(|| anyhow::anyhow!("parser returned no tree"))?;
        Ok(extract_tree(spec, src, tree.root_node()))
    })
}

fn extract_tree(spec: &'static LangSpec, src: &[u8], root: Node) -> FileExtract {
    let lines = LineIndex::new(src);

    let mut sites = Vec::new();
    collect_sites(spec, src, root, &mut Vec::new(), &mut sites);
    let site_ids: HashSet<usize> = sites.iter().map(|s| s.node.id()).collect();

    let mut functions = Vec::with_capacity(sites.len() + 1);
    let mut file_lines: HashSet<u32> = HashSet::new();

    for site in &sites {
        let mut w = Walker::new(spec, src, &site.name, &site_ids, site.node.id());
        w.container = site.qualified.rsplit_once('.').map(|(scope, _)| scope.rsplit('.').next().unwrap_or(scope).to_string());
        w.walk_children(site.node, 0);
        file_lines.extend(w.lines.iter().copied());
        let params = count_params(spec, src, site.node);
        functions.push(w.finish(site.name.clone(), site.qualified.clone(), range_of(&lines, src, site.node), params));
    }

    // Code outside any named function.
    let mut top = Walker::new(spec, src, TOP_LEVEL, &site_ids, usize::MAX);
    top.walk_children(root, 0);
    file_lines.extend(top.lines.iter().copied());
    let top_sloc = top.lines.len();
    if top_sloc > 0 && (top.cyclomatic > 0 || sites.is_empty() || top_sloc >= 20) {
        let end_row = lines.line_count().saturating_sub(1) as u32;
        let range = Range {
            start_line: 0,
            start_char: 0,
            end_line: end_row,
            end_char: lines.utf16_len_of_line(src, end_row as usize),
        };
        functions.push(top.finish(TOP_LEVEL.into(), TOP_LEVEL.into(), range, 0));
    }

    FileExtract {
        lang: spec.id.to_string(),
        sloc: file_lines.len() as u32,
        functions,
        error_ratio: error_ratio(root, src.len()),
    }
}

// ---------------------------------------------------------------------------
// Finding functions

struct Site<'t> {
    node: Node<'t>,
    name: String,
    qualified: String,
}

fn text<'a>(src: &'a [u8], n: Node) -> &'a str {
    std::str::from_utf8(&src[n.byte_range()]).unwrap_or("")
}

fn collect_sites<'t>(spec: &LangSpec, src: &[u8], node: Node<'t>, scope: &mut Vec<String>, out: &mut Vec<Site<'t>>) {
    let kind = node.kind();
    let fn_name = if spec.is(spec.named_function_kinds, kind) {
        Some(named_function_name(spec, src, node))
    } else if spec.is(spec.anonymous_function_kinds, kind) {
        anonymous_function_name(src, node)
    } else {
        None
    };

    if let Some(name) = fn_name {
        let mut added = 0;
        if kind == "method_declaration" && spec.id == "go" {
            if let Some(r) = go_receiver(src, node) {
                scope.push(r);
                added += 1;
            }
        }
        // C++ `int Shop::total()` defined outside the class
        if let Some((Some(owner), _)) = c_declarator_name(src, node) {
            scope.push(owner);
            added += 1;
        }
        scope.push(name.clone());
        added += 1;
        out.push(Site { node, name, qualified: scope.join(".") });
        recurse_sites(spec, src, node, scope, out);
        scope.truncate(scope.len() - added);
        return;
    }

    let container = if spec.is(spec.container_kinds, kind) {
        Some(container_name(src, node))
    } else if kind == "object" && node.parent().map(|p| p.kind()) == Some("variable_declarator") {
        // `const api = { get() {...} }` gives `api.get`
        node.parent().and_then(|p| p.child_by_field_name("name")).map(|n| text(src, n).to_string())
    } else {
        None
    };
    if let Some(c) = container {
        scope.push(c);
        recurse_sites(spec, src, node, scope, out);
        scope.pop();
    } else {
        recurse_sites(spec, src, node, scope, out);
    }
}

fn recurse_sites<'t>(spec: &LangSpec, src: &[u8], node: Node<'t>, scope: &mut Vec<String>, out: &mut Vec<Site<'t>>) {
    let mut c = node.walk();
    for child in node.named_children(&mut c) {
        collect_sites(spec, src, child, scope, out);
    }
}

fn named_function_name(spec: &LangSpec, src: &[u8], node: Node) -> String {
    if let Some(n) = node.child_by_field_name("name") {
        return text(src, n).to_string();
    }
    if node.kind() == "accessor_declaration" {
        // C# `get` / `set` / `init`
        let mut c = node.walk();
        for ch in node.children(&mut c) {
            let k = ch.kind();
            if matches!(k, "get" | "set" | "init" | "add" | "remove") {
                return k.to_string();
            }
        }
    }
    if node.kind() == "operator_declaration" {
        return "operator".into();
    }
    if node.kind() == "deinit_declaration" {
        return "deinit".into();
    }
    if let Some((_, name)) = c_declarator_name(src, node) {
        return name;
    }
    let _ = spec;
    "(anonymous)".into()
}

/// Lambdas and function expressions get their own entry only when they are
/// assigned to a name or property.
fn anonymous_function_name(src: &[u8], node: Node) -> Option<String> {
    if let Some(n) = node.child_by_field_name("name") {
        return Some(text(src, n).to_string());
    }
    let mut parent = node.parent()?;
    while parent.kind() == "parenthesized_expression" {
        parent = parent.parent()?;
    }
    let is_value = |field: &str| parent.child_by_field_name(field).map(|n| n.id()) != Some(node.id());
    match parent.kind() {
        "variable_declarator" => {
            let n = parent.child_by_field_name("name").or_else(|| {
                let mut c = parent.walk();
                let first = parent.named_children(&mut c).find(|n| n.kind() == "identifier");
                first
            })?;
            if n.id() == node.id() {
                return None;
            }
            Some(text(src, n).to_string())
        }
        "pair" => parent.child_by_field_name("key").map(|k| trim_quotes(text(src, k))),
        "public_field_definition" | "field_definition" => parent
            .child_by_field_name("name")
            .or_else(|| parent.child_by_field_name("property"))
            .map(|n| text(src, n).to_string()),
        "assignment_expression" | "assignment" => {
            if !is_value("left") {
                return None;
            }
            let left = parent.child_by_field_name("left")?;
            last_segment(text(src, left))
        }
        "let_declaration" => {
            let p = parent.child_by_field_name("pattern")?;
            (p.kind() == "identifier").then(|| text(src, p).to_string())
        }
        "init_declarator" => {
            // C++ `auto f = [](int z) { ... };`
            let d = parent.child_by_field_name("declarator")?;
            (d.id() != node.id()).then(|| text(src, d).to_string())
        }
        "property_declaration" => {
            // Swift `let f = { ... }` (field `name`), Kotlin `val f = { ... }` (a `variable_declaration`)
            let n = parent.child_by_field_name("name").or_else(|| {
                let mut c = parent.walk();
                let first = parent.named_children(&mut c).find(|n| n.kind() == "variable_declaration");
                first
            })?;
            if n.id() == node.id() {
                return None;
            }
            let t = text(src, n);
            Some(t.split(':').next().unwrap_or(t).trim().to_string())
        }
        "expression_list" => {
            // Go: `f := func() {...}` / `f = func() {...}`
            let decl = parent.parent()?;
            if !matches!(decl.kind(), "short_var_declaration" | "assignment_statement") {
                return None;
            }
            let left = decl.child_by_field_name("left")?;
            if left.named_child_count() == 1 && parent.named_child_count() == 1 && left.id() != parent.id() {
                Some(text(src, left).to_string())
            } else {
                None
            }
        }
        _ => None,
    }
}

fn trim_quotes(s: &str) -> String {
    s.trim_matches(|c| c == '"' || c == '\'' || c == '`').to_string()
}

fn last_segment(s: &str) -> Option<String> {
    let seg = s.rsplit(['.', ':']).next()?.trim();
    if seg.is_empty() || seg.contains(|c: char| c.is_whitespace() || c == '[' || c == '(') {
        None
    } else {
        Some(seg.to_string())
    }
}

fn container_name(src: &[u8], node: Node) -> String {
    if let Some(n) = node.child_by_field_name("name") {
        return text(src, n).to_string();
    }
    if node.kind() == "companion_object" {
        return "Companion".into();
    }
    if node.kind() == "impl_item" {
        if let Some(t) = node.child_by_field_name("type") {
            let t = text(src, t);
            return t.split('<').next().unwrap_or(t).trim().to_string();
        }
    }
    if let Some(p) = node.parent() {
        if p.kind() == "variable_declarator" {
            if let Some(n) = p.child_by_field_name("name") {
                return text(src, n).to_string();
            }
        }
    }
    "(anonymous)".into()
}

/// C and C++ keep a function's name inside its declarator:
/// `int *total(int a)` or `int Shop::total(int a)`. Gives the owner (`Shop`, if any) and the name.
fn c_declarator_name(src: &[u8], node: Node) -> Option<(Option<String>, String)> {
    if node.kind() != "function_definition" || node.child_by_field_name("name").is_some() {
        return None;
    }
    let f = c_function_declarator(node)?;
    let d = f.child_by_field_name("declarator")?;
    let t = text(src, d).trim();
    let t = t.split('<').next().unwrap_or(t);
    match t.rsplit_once("::") {
        Some((owner, name)) => {
            let owner = owner.rsplit("::").next().unwrap_or(owner).trim();
            Some(((!owner.is_empty()).then(|| owner.to_string()), name.trim().to_string()))
        }
        None => Some((None, t.trim().to_string())),
    }
}

/// Follows `declarator` fields (pointers, references) down to the function declarator.
fn c_function_declarator(node: Node) -> Option<Node> {
    let mut d = node.child_by_field_name("declarator")?;
    for _ in 0..8 {
        if matches!(d.kind(), "function_declarator" | "abstract_function_declarator") {
            return Some(d);
        }
        d = d.child_by_field_name("declarator")?;
    }
    None
}

fn go_receiver(src: &[u8], node: Node) -> Option<String> {
    let recv = node.child_by_field_name("receiver")?;
    let mut c = recv.walk();
    let decl = recv.named_children(&mut c).find(|n| n.kind() == "parameter_declaration")?;
    let ty = decl.child_by_field_name("type")?;
    let t = text(src, ty).trim_start_matches('*');
    Some(t.split('[').next().unwrap_or(t).trim().to_string())
}

// ---------------------------------------------------------------------------
// Measuring

struct Walker<'a> {
    spec: &'a LangSpec,
    src: &'a [u8],
    fn_name: &'a str,
    /// The enclosing class or type's name, for `Type::f()` calls inside `f`.
    container: Option<String>,
    sites: &'a HashSet<usize>,
    self_id: usize,
    cyclomatic: u32,
    cognitive: u32,
    max_nesting: u32,
    increments: Vec<Increment>,
    lines: HashSet<u32>,
    tokens: Vec<u64>,
    short_names: HashSet<String>,
    magic_numbers: u32,
    blocks: Vec<crate::split::Block>,
    long_conditions: Vec<(u32, u32, bool)>,
    empty_catches: Vec<u32>,
}

impl<'a> Walker<'a> {
    fn new(spec: &'a LangSpec, src: &'a [u8], fn_name: &'a str, sites: &'a HashSet<usize>, self_id: usize) -> Self {
        Walker {
            spec,
            src,
            fn_name,
            container: None,
            sites,
            self_id,
            cyclomatic: 0,
            cognitive: 0,
            max_nesting: 0,
            increments: Vec::new(),
            lines: HashSet::new(),
            tokens: Vec::new(),
            short_names: HashSet::new(),
            magic_numbers: 0,
            blocks: Vec::new(),
            long_conditions: Vec::new(),
            empty_catches: Vec::new(),
        }
    }

    fn finish(mut self, name: String, qualified_name: String, range: Range, params: u32) -> ExtractedFunction {
        self.increments.sort_by_key(|i| i.line);
        let fn_lines = range.end_line.saturating_sub(range.start_line) + 1;
        let split = crate::split::suggest(&self.blocks, &self.increments, self.cognitive, self.max_nesting, fn_lines);
        ExtractedFunction {
            name,
            qualified_name,
            range,
            metrics: Metrics {
                cyclomatic: 1 + self.cyclomatic,
                cognitive: self.cognitive,
                nesting: self.max_nesting,
                sloc: self.lines.len() as u32,
                params,
            },
            increments: self.increments,
            fingerprints: crate::dup::fingerprints(&self.tokens),
            short_names: self.short_names.len() as u32,
            magic_numbers: self.magic_numbers,
            split,
            long_conditions: self.long_conditions,
            empty_catches: self.empty_catches,
        }
    }

    fn add(&mut self, node: Node, nesting: u32, with_nesting: bool, label: &str) {
        let points = if with_nesting { 1 + nesting } else { 1 };
        self.cognitive += points;
        self.increments.push(Increment {
            line: node.start_position().row as u32,
            points,
            reason: label.to_string(),
            nesting: if with_nesting { nesting } else { 0 },
        });
    }

    fn structural(&mut self, node: Node, nesting: u32, label: &str) {
        self.add(node, nesting, true, label);
        self.blocks.push(crate::split::Block {
            start_line: node.start_position().row as u32,
            end_line: node.end_position().row as u32,
            nesting,
            label: label.to_string(),
        });
        self.max_nesting = self.max_nesting.max(nesting + 1);
    }

    fn walk_children(&mut self, node: Node, nesting: u32) {
        let mut c = node.walk();
        for child in node.children(&mut c) {
            self.walk(child, nesting);
        }
    }

    fn walk(&mut self, node: Node, nesting: u32) {
        if node.id() != self.self_id && self.sites.contains(&node.id()) {
            return; // nested named function: scored on its own
        }
        let spec = self.spec;
        let kind = node.kind();
        if spec.is(spec.comment_kinds, kind) {
            return;
        }
        if node.child_count() == 0 {
            self.leaf(node);
            return;
        }

        if spec.is(spec.if_kinds, kind) {
            self.walk_if(node, nesting, false);
        } else if spec.is(spec.loop_kinds, kind) {
            self.cyclomatic += 1;
            self.structural(node, nesting, loop_label(kind));
            self.walk_children(node, nesting + 1);
        } else if spec.is(spec.switch_kinds, kind) {
            self.structural(node, nesting, switch_label(kind));
            self.walk_children(node, nesting + 1);
        } else if spec.is(spec.catch_kinds, kind) {
            if catch_is_empty(spec, node) && !optional_import(spec, self.src, node) {
                self.empty_catches.push(node.start_position().row as u32);
            }
            self.cyclomatic += 1;
            self.structural(node, nesting, if kind.starts_with("except") { "except" } else { "catch" });
            self.walk_children(node, nesting + 1);
        } else if spec.is(spec.ternary_kinds, kind) {
            self.cyclomatic += 1;
            self.structural(node, nesting, "ternary");
            self.walk_children(node, nesting + 1);
        } else if spec.is(spec.anonymous_function_kinds, kind) {
            // anonymous callback: adds nesting, no increment
            self.walk_children(node, nesting + 1);
        } else if self.is_logical(node) {
            let parent_logical = node.parent().map(|p| self.is_logical(p)).unwrap_or(false);
            if !parent_logical {
                let mut ops = Vec::new();
                self.flatten_logical(node, &mut ops);
                self.cyclomatic += ops.len() as u32;
                // `??` and `?:` pick a value; only `and` and `or` join checks.
                let joins = ops.iter().filter(|o| matches!(o.as_str(), "&&" | "||" | "and" | "or")).count() as u32;
                if joins >= 2 {
                    let mut terms = Vec::new();
                    self.logical_terms(node, &mut terms);
                    let subject = |t: &Node| t.child(0).filter(|_| t.child_count() == 3).map(|l| text(self.src, l));
                    let first = terms.first().and_then(subject);
                    let one_value = first.is_some() && terms.iter().all(|t| subject(t) == first);
                    self.long_conditions.push((node.start_position().row as u32, joins + 1, one_value));
                }
                let mut prev: Option<&str> = None;
                for op in &ops {
                    if prev != Some(op.as_str()) {
                        self.add(node, nesting, false, &format!("{op} sequence"));
                    }
                    prev = Some(op.as_str());
                }
            }
            self.walk_children(node, nesting);
        } else {
            self.count_cases(node);
            if spec.is(spec.comprehension_kinds, kind) {
                self.cyclomatic += 1;
            }
            if spec.is(spec.goto_kinds, kind) {
                self.add(node, nesting, false, "goto");
            }
            if spec.is(spec.jump_kinds, kind) && has_label(node) {
                self.add(node, nesting, false, &format!("{} to label", if kind.starts_with("break") { "break" } else { "continue" }));
            }
            if spec.is(spec.call_kinds, kind) && self.is_recursive_call(node) {
                self.add(node, nesting, false, "recursion");
            }
            self.walk_children(node, nesting);
        }
    }

    fn walk_if(&mut self, node: Node, nesting: u32, else_if: bool) {
        self.cyclomatic += 1;
        if else_if {
            self.add(node, nesting, false, "else if");
            self.max_nesting = self.max_nesting.max(nesting + 1);
        } else {
            self.structural(node, nesting, "if");
        }
        let mut c = node.walk();
        let children: Vec<(Node, Option<&str>)> = node
            .children(&mut c)
            .enumerate()
            .map(|(i, ch)| (ch, node.field_name_for_child(i as u32)))
            .collect();
        // Kotlin and Swift put the else branch straight after the `else` keyword, with no field.
        // A Swift `guard ... else` has no other branch, so it gets no `else` point.
        let bare_else = node.kind() != "guard_statement";
        let mut after_else = false;
        for (child, field) in children {
            if field == Some("alternative") || (after_else && child.is_named() && !self.spec.is(self.spec.comment_kinds, child.kind())) {
                after_else = false;
                self.walk_alternative(child, nesting);
            } else {
                if bare_else && child.child_count() == 0 && child.kind() == "else" {
                    after_else = true;
                }
                self.walk(child, nesting + 1);
            }
        }
    }

    fn walk_alternative(&mut self, alt: Node, nesting: u32) {
        let spec = self.spec;
        let kind = alt.kind();
        if spec.is(spec.if_kinds, kind) {
            self.walk_if(alt, nesting, true);
        } else if spec.is(spec.elif_kinds, kind) {
            self.cyclomatic += 1;
            self.add(alt, nesting, false, "elif");
            self.walk_children(alt, nesting + 1);
        } else if spec.is(spec.else_kinds, kind) {
            let mut c = alt.walk();
            let named: Vec<Node> = alt
                .named_children(&mut c)
                .filter(|n| !spec.is(spec.comment_kinds, n.kind()))
                .collect();
            if named.len() == 1 && spec.is(spec.if_kinds, named[0].kind()) {
                let inner = named[0];
                let mut c = alt.walk();
                for ch in alt.children(&mut c) {
                    if ch.id() == inner.id() {
                        self.walk_if(inner, nesting, true);
                    } else {
                        self.walk(ch, nesting);
                    }
                }
            } else {
                self.add(alt, nesting, false, "else");
                self.walk_children(alt, nesting + 1);
            }
        } else {
            // Go, Java, C#: the else block sits directly in `alternative`
            self.add(alt, nesting, false, "else");
            self.walk(alt, nesting + 1);
        }
    }

    /// Cyclomatic `case` counting, which differs by grammar.
    fn count_cases(&mut self, node: Node) {
        let spec = self.spec;
        let kind = node.kind();
        self.cyclomatic += if spec.is(spec.case_kinds, kind) {
            // Python `case _:` is a default branch
            u32::from(!(kind == "case_clause" && is_wildcard_case(self.src, node)))
        } else {
            grammar_cases(spec.id, node)
        };
    }

    fn is_logical(&self, node: Node) -> bool {
        if !self.spec.is(self.spec.logical_kinds, node.kind()) {
            return false;
        }
        operand(node, "operator", "op")
            .map(|op| self.spec.logical_operators.contains(&op.kind()))
            .unwrap_or(false)
    }

    /// The checks a logical expression joins, without the operators.
    fn logical_terms<'t>(&self, node: Node<'t>, out: &mut Vec<Node<'t>>) {
        if !self.is_logical(node) {
            let inner = if node.kind().starts_with("parenthesized") { node.named_child(0) } else { None };
            match inner {
                Some(n) if self.is_logical(n) => self.logical_terms(n, out),
                _ => out.push(inner.unwrap_or(node)),
            }
            return;
        }
        if let Some(l) = operand(node, "left", "lhs") {
            self.logical_terms(l, out);
        }
        if let Some(r) = operand(node, "right", "rhs") {
            self.logical_terms(r, out);
        }
    }

    fn flatten_logical(&self, node: Node, ops: &mut Vec<String>) {
        if !self.is_logical(node) {
            return;
        }
        if let Some(l) = operand(node, "left", "lhs") {
            self.flatten_logical(l, ops);
        }
        if let Some(op) = operand(node, "operator", "op") {
            ops.push(op.kind().to_string());
        }
        if let Some(r) = operand(node, "right", "rhs") {
            self.flatten_logical(r, ops);
        }
    }

    fn is_recursive_call(&self, node: Node) -> bool {
        if self.fn_name == TOP_LEVEL || self.fn_name == "(anonymous)" {
            return false;
        }
        // Java, PHP and Ruby keep the receiver in its own field; elsewhere it is part of the callee.
        let split_callee = |f: Node| {
            let t = text(self.src, f).trim();
            match t.rfind(['.', ':', '>']) {
                Some(i) => (t[i + 1..].to_string(), Some(t[..i].trim_end_matches([':', '-', '?', '.']).to_string())),
                None => (t.to_string(), None),
            }
        };
        let (callee, receiver) = if let Some(f) = node.child_by_field_name("function") {
            split_callee(f)
        } else if let Some(n) = node.child_by_field_name("name").or_else(|| node.child_by_field_name("method")) {
            let recv = ["object", "scope", "receiver"].iter().find_map(|f| node.child_by_field_name(f));
            (text(self.src, n).to_string(), recv.map(|o| text(self.src, o).to_string()))
        } else if let Some(mut first) = node.named_child(0) {
            // Kotlin and Swift: the callee is the first child, with no field.
            // Swift reads `n * fact(n - 1)` as a call of `n * fact`, so take the rightmost operand.
            while let Some(r) = first.child_by_field_name("rhs") {
                first = r;
            }
            split_callee(first)
        } else {
            return false;
        };
        if last_segment(&callee).as_deref() != Some(self.fn_name) {
            return false;
        }
        // `x.len()` inside `len` calls some other type's method; only a call
        // on the same object or type is recursion.
        match receiver.as_deref().map(str::trim) {
            None => true,
            Some(r) => matches!(r, "self" | "this" | "Self" | "cls" | "base" | "$this" | "static") || self.container.as_deref() == Some(r),
        }
    }

    fn leaf(&mut self, node: Node) {
        if node.is_missing() {
            return;
        }
        let (s, e) = (node.start_position().row as u32, node.end_position().row as u32);
        for l in s..=e {
            self.lines.insert(l);
        }
        // JSX tag and attribute names say what the markup is, so they stay as written;
        // normalizing them would make every piece of markup look alike.
        let in_jsx = node.kind().contains("identifier") && node.parent().is_some_and(|p| p.kind().starts_with("jsx_"));
        match node.utf8_text(self.src) {
            Ok(text) if in_jsx => self.tokens.push(text_hash(text)),
            _ => self.tokens.push(token_hash(node.kind())),
        }
        let kind = node.kind();
        if let Ok(text) = node.utf8_text(self.src) {
            if kind.contains("identifier") && !in_jsx && is_short_name(text) {
                self.short_names.insert(text.to_string());
            } else if is_number_kind(kind) && is_magic(text) {
                self.magic_numbers += 1;
            }
        }
    }
}

/// Short names everyone reads at a glance.
const USUAL_SHORT_NAMES: &[&str] = &[
    "i", "j", "k", "n", "x", "y", "z", "id", "ok", "_", "db", "io", "fs", "os", "ui", "fn", "rx", "tx", "el", "e", "err", "it", "re", "$",
];

fn is_short_name(text: &str) -> bool {
    text.chars().count() <= 2 && !USUAL_SHORT_NAMES.contains(&text)
}

fn is_number_kind(kind: &str) -> bool {
    !kind.contains("char") && (kind.contains("number") || kind.contains("integer") || kind.contains("float") || kind.ends_with("int_literal"))
}

/// A number literal that isn't 0, 1 or 2, so its meaning needs a name.
fn is_magic(text: &str) -> bool {
    let digits: String = text.chars().filter(|c| *c != '_').collect();
    let trimmed = digits.trim_end_matches(|c: char| c.is_ascii_alphabetic() && c != 'e' && c != 'E');
    !matches!(trimmed.parse::<f64>(), Ok(v) if v == 0.0 || v == 1.0 || v == 2.0)
}

/// Branches added by a node that only some grammars treat as a case.
fn grammar_cases(lang: &str, node: Node) -> u32 {
    let first = node.child(0).map(|c| c.kind());
    match (lang, node.kind()) {
        // `default` labels and entries are not branches
        ("java", "switch_label") | ("swift", "switch_entry") | ("c" | "cpp", "case_statement") => u32::from(first == Some("case")),
        ("kotlin", "when_entry") => u32::from(first != Some("else")),
        ("csharp", "switch_section") => {
            let mut c = node.walk();
            let n = node.children(&mut c).filter(|ch| matches!(ch.kind(), "case" | "case_switch_label" | "case_pattern_switch_label")).count();
            n as u32
        }
        ("csharp", "switch_expression_arm") => u32::from(node.named_child(0).map(|n| n.kind()) != Some("discard")),
        ("rust", "match_arm") => rust_arm_branches(node),
        _ => 0,
    }
}

/// Every arm after the first is a branch, and so is a guard (`x if x > 0 =>`).
fn rust_arm_branches(node: Node) -> u32 {
    let mut prev = node.prev_named_sibling();
    let mut n = 0;
    while let Some(p) = prev {
        if p.kind() == "match_arm" {
            n += 1;
            break;
        }
        prev = p.prev_named_sibling();
    }
    let guarded = node.child_by_field_name("pattern").is_some_and(|pat| pat.child_by_field_name("condition").is_some());
    n + u32::from(guarded)
}

fn is_wildcard_case(src: &[u8], node: Node) -> bool {
    let mut c = node.walk();
    let pattern = node.named_children(&mut c).find(|n| n.kind() == "case_pattern");
    pattern.is_some_and(|p| text(src, p).trim() == "_")
}

/// A field that some grammars name differently (`left` / `lhs`).
/// Python's `except ImportError: pass` is how optional packages are loaded,
/// and `except StopIteration: pass` ends a loop; both are fine to leave empty.
fn optional_import(spec: &LangSpec, src: &[u8], node: Node) -> bool {
    spec.id == "python" && text(src, node).lines().next().is_some_and(|h| ["ImportError", "ModuleNotFoundError", "StopIteration"].iter().any(|e| h.contains(e)))
}

/// A `catch`, `except` or `rescue` block with nothing in it but `pass`.
/// A comment inside counts as a decision to ignore the error, so it isn't empty.
fn catch_is_empty(spec: &LangSpec, node: Node) -> bool {
    const BODIES: &[&str] = &["block", "statement_block", "compound_statement", "statements", "then", "function_body"];
    let mut c = node.walk();
    // Python puts a comment that opens the block beside it, not in it.
    if node.children(&mut c).any(|k| spec.is(spec.comment_kinds, k.kind())) {
        return false;
    }
    let body = node.child_by_field_name("body").or_else(|| node.named_children(&mut c).filter(|n| BODIES.contains(&n.kind())).last());
    let Some(body) = body else {
        // Ruby keeps a rescue's statements in `then`; Swift and Kotlin put them straight after `{`.
        let mut c = node.walk();
        let kids: Vec<Node> = node.children(&mut c).collect();
        return match kids.iter().position(|k| k.kind() == "{") {
            Some(open) => kids[open + 1..].iter().all(|k| k.kind() == "}" || k.kind() == ";"),
            None => spec.id == "ruby",
        };
    };
    let mut c = body.walk();
    let found = body.children(&mut c).all(|k| {
        if spec.is(spec.comment_kinds, k.kind()) {
            return false;
        }
        !k.is_named() || matches!(k.kind(), "pass_statement" | "empty_statement") || (k.kind() == "expression_statement" && k.named_child(0).is_some_and(|e| e.kind() == "ellipsis"))
    });
    found
}

fn operand<'t>(node: Node<'t>, field: &str, alt: &str) -> Option<Node<'t>> {
    node.child_by_field_name(field).or_else(|| node.child_by_field_name(alt))
}

fn has_label(node: Node) -> bool {
    if node.child_by_field_name("label").is_some() {
        return true;
    }
    let mut c = node.walk();
    let found = node
        .named_children(&mut c)
        .any(|n| n.kind().contains("label") || n.kind() == "identifier");
    found
}

fn loop_label(kind: &str) -> &'static str {
    const BY_PREFIX: &[(&str, &str)] = &[("do", "do-while"), ("repeat", "do-while"), ("until", "until"), ("loop", "loop")];
    if let Some((_, label)) = BY_PREFIX.iter().find(|(prefix, _)| kind.starts_with(prefix)) {
        return label;
    }
    if kind.contains("while") {
        "while"
    } else if ["foreach", "enhanced", "for_in"].iter().any(|k| kind.contains(k)) {
        "for-each"
    } else {
        "for"
    }
}

fn switch_label(kind: &str) -> &'static str {
    const BY_PREFIX: &[(&str, &str)] = &[("match", "match"), ("select", "select"), ("case", "case"), ("when", "when")];
    BY_PREFIX.iter().find(|(prefix, _)| kind.starts_with(prefix)).map_or("switch", |(_, label)| label)
}

/// Identifiers and literals are normalized so renamed copies still match.
fn token_hash(kind: &str) -> u64 {
    let norm = if kind.contains("identifier") || matches!(kind, "self" | "this" | "super" | "name" | "constant") {
        "I"
    } else if kind.contains("string")
        || kind.contains("literal")
        || kind.contains("number")
        || kind.contains("integer")
        || kind.contains("float")
        || kind.contains("char")
        || matches!(kind, "true" | "false" | "null" | "none" | "nil" | "undefined" | "escape_sequence")
    {
        "L"
    } else {
        kind
    };
    let mut h = std::collections::hash_map::DefaultHasher::new();
    norm.hash(&mut h);
    h.finish()
}

fn text_hash(text: &str) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    ("jsx", text).hash(&mut h);
    h.finish()
}

fn count_params(spec: &LangSpec, src: &[u8], node: Node) -> u32 {
    if let Some(single) = node.child_by_field_name("parameter") {
        // JS `x => ...`
        let _ = single;
        return 1;
    }
    let params = node
        .child_by_field_name("parameters")
        .or_else(|| c_function_declarator(node).and_then(|d| d.child_by_field_name("parameters")));
    let Some(params) = params else {
        let mut c = node.walk();
        let kids: Vec<Node> = node.named_children(&mut c).collect();
        let list = kids
            .iter()
            .find(|n| matches!(n.kind(), "closure_parameters" | "lambda_parameters" | "function_value_parameters"))
            .copied()
            // Swift closures: `{ (z: Int) -> Int in ... }`
            .or_else(|| {
                let ty = node.child_by_field_name("type").filter(|t| t.kind() == "lambda_function_type")?;
                let mut c = ty.walk();
                let found = ty.named_children(&mut c).find(|n| n.kind() == "lambda_function_type_parameters");
                found
            });
        if let Some(p) = list {
            return count_param_list(spec, src, p);
        }
        // Swift functions list `parameter` nodes directly, with no wrapper
        return kids.iter().filter(|n| n.kind() == "parameter").count() as u32;
    };
    if matches!(params.kind(), "implicit_parameter" | "identifier") {
        return 1;
    }
    count_param_list(spec, src, params)
}

fn count_param_list(spec: &LangSpec, src: &[u8], params: Node) -> u32 {
    let mut n = 0;
    let mut c = params.walk();
    for p in params.named_children(&mut c) {
        let k = p.kind();
        if spec.is(spec.comment_kinds, k)
            || matches!(k, "self_parameter" | "keyword_separator" | "positional_separator" | "receiver_parameter")
        {
            continue;
        }
        let t = text(src, p);
        let bare = t.split([':', '=']).next().unwrap_or(t).trim();
        // C `f(void)` takes no parameters
        if spec.implicit_params.contains(&bare) || (k == "parameter_declaration" && bare == "void") {
            continue;
        }
        if spec.param_style == ParamStyle::Go && k == "parameter_declaration" {
            let mut c2 = p.walk();
            let names = p.children_by_field_name("name", &mut c2).count();
            n += names.max(1) as u32;
            continue;
        }
        n += 1;
    }
    n
}

fn error_ratio(root: Node, len: usize) -> f64 {
    if !root.has_error() || len == 0 {
        return 0.0;
    }
    fn sum(n: Node) -> usize {
        if n.is_error() || n.is_missing() {
            return n.byte_range().len().max(1);
        }
        if !n.has_error() {
            return 0;
        }
        let mut c = n.walk();
        let total = n.children(&mut c).map(sum).sum();
        total
    }
    (sum(root) as f64 / len as f64).min(1.0)
}

// ---------------------------------------------------------------------------
// Positions: tree-sitter counts bytes, VS Code counts UTF-16 code units.

pub struct LineIndex {
    starts: Vec<usize>,
}

impl LineIndex {
    pub fn new(src: &[u8]) -> Self {
        let mut starts = vec![0];
        for (i, b) in src.iter().enumerate() {
            if *b == b'\n' {
                starts.push(i + 1);
            }
        }
        LineIndex { starts }
    }

    pub fn line_count(&self) -> usize {
        self.starts.len()
    }

    pub fn utf16_col(&self, src: &[u8], row: usize, byte_col: usize) -> u32 {
        let Some(&start) = self.starts.get(row) else { return byte_col as u32 };
        let end = (start + byte_col).min(src.len());
        let slice = &src[start..end];
        if slice.is_ascii() {
            return slice.len() as u32;
        }
        String::from_utf8_lossy(slice).encode_utf16().count() as u32
    }

    pub fn utf16_len_of_line(&self, src: &[u8], row: usize) -> u32 {
        let Some(&start) = self.starts.get(row) else { return 0 };
        let end = self.starts.get(row + 1).map(|e| e.saturating_sub(1)).unwrap_or(src.len());
        let mut slice = &src[start..end.max(start)];
        if slice.last() == Some(&b'\r') {
            slice = &slice[..slice.len() - 1];
        }
        String::from_utf8_lossy(slice).encode_utf16().count() as u32
    }
}

fn range_of(lines: &LineIndex, src: &[u8], node: Node) -> Range {
    let s = node.start_position();
    let e = node.end_position();
    Range {
        start_line: s.row as u32,
        start_char: lines.utf16_col(src, s.row, s.column),
        end_line: e.row as u32,
        end_char: lines.utf16_col(src, e.row, e.column),
    }
}
