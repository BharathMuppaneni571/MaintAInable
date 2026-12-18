//! Language definitions. Each supported language is described by one
//! [`LangSpec`]: mostly tables of tree-sitter node kinds. The metric code in
//! `extract.rs` is generic and only reads these tables, so adding a language
//! means adding one spec and its fixtures.

use std::path::Path;

/// How a parameter list is counted.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ParamStyle {
    /// Every named child of the parameter node is one parameter.
    Plain,
    /// Go: one `parameter_declaration` can declare several names (`a, b int`).
    Go,
}

#[derive(Debug)]
pub struct LangSpec {
    /// Stable language id used in reports ("typescript", "python", ...).
    pub id: &'static str,
    pub extensions: &'static [&'static str],
    language: fn() -> tree_sitter::Language,
    /// Function nodes that always have their own name (declarations, methods).
    pub named_function_kinds: &'static [&'static str],
    /// Function nodes that are only scored on their own when assigned to a
    /// name or property; otherwise they belong to the enclosing function.
    pub anonymous_function_kinds: &'static [&'static str],
    /// Nodes that give methods a qualified name (classes, impls, traits).
    pub container_kinds: &'static [&'static str],
    pub if_kinds: &'static [&'static str],
    /// Wrapper nodes for `else` branches (JS, Python, Rust). Languages without
    /// a wrapper put the branch in the `alternative` field of the `if`.
    pub else_kinds: &'static [&'static str],
    pub elif_kinds: &'static [&'static str],
    pub loop_kinds: &'static [&'static str],
    pub switch_kinds: &'static [&'static str],
    /// Each node of these kinds is one `case` (default branches are not listed).
    pub case_kinds: &'static [&'static str],
    pub catch_kinds: &'static [&'static str],
    pub ternary_kinds: &'static [&'static str],
    /// Binary-expression nodes that may carry a logical operator.
    pub logical_kinds: &'static [&'static str],
    pub logical_operators: &'static [&'static str],
    /// Python comprehension clauses (`for ... in`, `if`), counted by cyclomatic only.
    pub comprehension_kinds: &'static [&'static str],
    pub call_kinds: &'static [&'static str],
    pub jump_kinds: &'static [&'static str],
    pub goto_kinds: &'static [&'static str],
    pub comment_kinds: &'static [&'static str],
    pub param_style: ParamStyle,
    /// Parameter names that are not counted (`self`, `cls`).
    pub implicit_params: &'static [&'static str],
}

impl LangSpec {
    pub fn language(&self) -> tree_sitter::Language {
        (self.language)()
    }

    pub fn is(&self, set: &[&str], kind: &str) -> bool {
        set.contains(&kind)
    }
}

fn ts() -> tree_sitter::Language {
    tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into()
}
fn tsx() -> tree_sitter::Language {
    tree_sitter_typescript::LANGUAGE_TSX.into()
}
fn js() -> tree_sitter::Language {
    tree_sitter_javascript::LANGUAGE.into()
}
fn py() -> tree_sitter::Language {
    tree_sitter_python::LANGUAGE.into()
}
fn rs() -> tree_sitter::Language {
    tree_sitter_rust::LANGUAGE.into()
}
fn go() -> tree_sitter::Language {
    tree_sitter_go::LANGUAGE.into()
}
fn java() -> tree_sitter::Language {
    tree_sitter_java::LANGUAGE.into()
}
fn cs() -> tree_sitter::Language {
    tree_sitter_c_sharp::LANGUAGE.into()
}

const JS_NAMED: &[&str] = &[
    "function_declaration",
    "generator_function_declaration",
    "method_definition",
];
const JS_ANON: &[&str] = &["function_expression", "function", "generator_function", "arrow_function"];
const JS_CONTAINERS: &[&str] = &["class_declaration", "class", "abstract_class_declaration"];
const JS_LOOPS: &[&str] = &["for_statement", "for_in_statement", "while_statement", "do_statement"];
const JS_JUMPS: &[&str] = &["break_statement", "continue_statement"];

macro_rules! js_like {
    ($id:expr, $exts:expr, $lang:expr) => {
        LangSpec {
            id: $id,
            extensions: $exts,
            language: $lang,
            named_function_kinds: JS_NAMED,
            anonymous_function_kinds: JS_ANON,
            container_kinds: JS_CONTAINERS,
            if_kinds: &["if_statement"],
            else_kinds: &["else_clause"],
            elif_kinds: &[],
            loop_kinds: JS_LOOPS,
            switch_kinds: &["switch_statement"],
            case_kinds: &["switch_case"],
            catch_kinds: &["catch_clause"],
            ternary_kinds: &["ternary_expression"],
            logical_kinds: &["binary_expression"],
            logical_operators: &["&&", "||", "??"],
            comprehension_kinds: &[],
            call_kinds: &["call_expression"],
            jump_kinds: JS_JUMPS,
            goto_kinds: &[],
            comment_kinds: &["comment", "html_comment"],
            param_style: ParamStyle::Plain,
            implicit_params: &["this"],
        }
    };
}

pub static TYPESCRIPT: LangSpec = js_like!("typescript", &["ts", "mts", "cts"], ts);
pub static TSX: LangSpec = js_like!("tsx", &["tsx"], tsx);
pub static JAVASCRIPT: LangSpec = js_like!("javascript", &["js", "jsx", "mjs", "cjs"], js);

pub static PYTHON: LangSpec = LangSpec {
    id: "python",
    extensions: &["py", "pyi"],
    language: py,
    named_function_kinds: &["function_definition"],
    anonymous_function_kinds: &["lambda"],
    container_kinds: &["class_definition"],
    if_kinds: &["if_statement"],
    else_kinds: &["else_clause"],
    elif_kinds: &["elif_clause"],
    loop_kinds: &["for_statement", "while_statement"],
    switch_kinds: &["match_statement"],
    case_kinds: &["case_clause"],
    catch_kinds: &["except_clause", "except_group_clause"],
    ternary_kinds: &["conditional_expression"],
    logical_kinds: &["boolean_operator"],
    logical_operators: &["and", "or"],
    comprehension_kinds: &["for_in_clause", "if_clause"],
    call_kinds: &["call"],
    jump_kinds: &[],
    goto_kinds: &[],
    comment_kinds: &["comment"],
    param_style: ParamStyle::Plain,
    implicit_params: &["self", "cls"],
};

pub static RUST: LangSpec = LangSpec {
    id: "rust",
    extensions: &["rs"],
    language: rs,
    named_function_kinds: &["function_item"],
    anonymous_function_kinds: &["closure_expression"],
    container_kinds: &["impl_item", "trait_item", "mod_item"],
    if_kinds: &["if_expression"],
    else_kinds: &["else_clause"],
    elif_kinds: &[],
    loop_kinds: &["for_expression", "while_expression", "loop_expression"],
    switch_kinds: &["match_expression"],
    // match arms are handled specially (every arm after the first, plus guards)
    case_kinds: &[],
    catch_kinds: &[],
    ternary_kinds: &[],
    logical_kinds: &["binary_expression"],
    logical_operators: &["&&", "||"],
    comprehension_kinds: &[],
    call_kinds: &["call_expression"],
    jump_kinds: &["break_expression", "continue_expression"],
    goto_kinds: &[],
    comment_kinds: &["line_comment", "block_comment"],
    param_style: ParamStyle::Plain,
    implicit_params: &[],
};

pub static GO: LangSpec = LangSpec {
    id: "go",
    extensions: &["go"],
    language: go,
    named_function_kinds: &["function_declaration", "method_declaration"],
    anonymous_function_kinds: &["func_literal"],
    container_kinds: &[],
    if_kinds: &["if_statement"],
    else_kinds: &[],
    elif_kinds: &[],
    loop_kinds: &["for_statement"],
    switch_kinds: &["expression_switch_statement", "type_switch_statement", "select_statement"],
    case_kinds: &["expression_case", "type_case", "communication_case"],
    catch_kinds: &[],
    ternary_kinds: &[],
    logical_kinds: &["binary_expression"],
    logical_operators: &["&&", "||"],
    comprehension_kinds: &[],
    call_kinds: &["call_expression"],
    jump_kinds: &["break_statement", "continue_statement"],
    goto_kinds: &["goto_statement"],
    comment_kinds: &["comment"],
    param_style: ParamStyle::Go,
    implicit_params: &[],
};

pub static JAVA: LangSpec = LangSpec {
    id: "java",
    extensions: &["java"],
    language: java,
    named_function_kinds: &["method_declaration", "constructor_declaration", "compact_constructor_declaration"],
    anonymous_function_kinds: &["lambda_expression"],
    container_kinds: &[
        "class_declaration",
        "interface_declaration",
        "enum_declaration",
        "record_declaration",
    ],
    if_kinds: &["if_statement"],
    else_kinds: &[],
    elif_kinds: &[],
    loop_kinds: &["for_statement", "enhanced_for_statement", "while_statement", "do_statement"],
    switch_kinds: &["switch_expression", "switch_statement"],
    // `switch_label` nodes count only when they start with `case` (see extract.rs)
    case_kinds: &[],
    catch_kinds: &["catch_clause"],
    ternary_kinds: &["ternary_expression"],
    logical_kinds: &["binary_expression"],
    logical_operators: &["&&", "||"],
    comprehension_kinds: &[],
    call_kinds: &["method_invocation"],
    jump_kinds: &["break_statement", "continue_statement"],
    goto_kinds: &[],
    comment_kinds: &["line_comment", "block_comment"],
    param_style: ParamStyle::Plain,
    implicit_params: &[],
};

pub static CSHARP: LangSpec = LangSpec {
    id: "csharp",
    extensions: &["cs"],
    language: cs,
    named_function_kinds: &[
        "method_declaration",
        "constructor_declaration",
        "destructor_declaration",
        "local_function_statement",
        "operator_declaration",
        "conversion_operator_declaration",
        "accessor_declaration",
    ],
    anonymous_function_kinds: &["lambda_expression", "anonymous_method_expression"],
    container_kinds: &[
        "class_declaration",
        "struct_declaration",
        "interface_declaration",
        "record_declaration",
        "enum_declaration",
        "property_declaration",
    ],
    if_kinds: &["if_statement"],
    else_kinds: &[],
    elif_kinds: &[],
    loop_kinds: &["for_statement", "foreach_statement", "while_statement", "do_statement"],
    switch_kinds: &["switch_statement", "switch_expression"],
    // `switch_section` counts its `case` labels; `switch_expression_arm` counts
    // unless it is the discard arm (see extract.rs)
    case_kinds: &[],
    catch_kinds: &["catch_clause"],
    ternary_kinds: &["conditional_expression"],
    logical_kinds: &["binary_expression"],
    logical_operators: &["&&", "||", "??"],
    comprehension_kinds: &[],
    call_kinds: &["invocation_expression"],
    jump_kinds: &[],
    goto_kinds: &["goto_statement"],
    comment_kinds: &["comment"],
    param_style: ParamStyle::Plain,
    implicit_params: &[],
};

pub static ALL: &[&LangSpec] = &[&TYPESCRIPT, &TSX, &JAVASCRIPT, &PYTHON, &RUST, &GO, &JAVA, &CSHARP];

/// Versions of the grammars compiled in. Part of the cache key, so a grammar
/// upgrade never serves stale metrics.
pub const GRAMMAR_SET: &str =
    "ts0.27.3;typescript0.23.2;javascript0.25.0;python0.25.0;rust0.24.2;go0.25.0;java0.23.5;csharp0.25.0";

pub fn for_path(path: &Path) -> Option<&'static LangSpec> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    ALL.iter().copied().find(|l| l.extensions.contains(&ext.as_str()))
}

pub fn by_id(id: &str) -> Option<&'static LangSpec> {
    ALL.iter().copied().find(|l| l.id == id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_grammar_loads() {
        for l in ALL {
            let mut p = tree_sitter::Parser::new();
            p.set_language(&l.language()).unwrap_or_else(|e| panic!("{}: {e}", l.id));
        }
    }

    #[test]
    fn detects_by_extension() {
        assert_eq!(for_path(Path::new("a/b.tsx")).unwrap().id, "tsx");
        assert_eq!(for_path(Path::new("a/b.PY")).unwrap().id, "python");
        assert!(for_path(Path::new("a/b.txt")).is_none());
    }
}
