//! Whole runs against small real repositories.

mod common;

use std::sync::atomic::AtomicBool;

use common::TempRepo;
use maintainable_core::analyze::{analyze, Options};
use maintainable_core::report::{ChangeStatus, Report, Verdict};

fn run(opts: Options) -> Report {
    analyze(&opts, &|_| {}, &AtomicBool::new(false)).unwrap()
}

const INVOICE: &str = r#"export function formatInvoice(order, currency) {
  const lines = [];
  for (const item of order.items) {
    const total = item.price * item.quantity;
    lines.push(`${item.name}: ${total.toFixed(2)} ${currency}`);
  }
  const sum = order.items.reduce((acc, item) => acc + item.price * item.quantity, 0);
  lines.push(`Total: ${sum.toFixed(2)} ${currency}`);
  return lines.join("\n");
}
"#;

#[test]
fn changes_mode_gives_each_new_function_a_verdict() {
    let mut r = TempRepo::new();
    r.write("src/invoice.ts", INVOICE);
    r.write("src/util.ts", "export function add(a, b) {\n  return a + b;\n}\n");
    r.commit(0, "base");

    // The kind of code an assistant might add: one deeply nested function,
    // one near-copy of existing code, one small clean helper.
    r.write(
        "src/new.ts",
        r#"export function syncAll(users, store, log) {
  for (const user of users) {
    if (user.active) {
      for (const device of user.devices) {
        if (device.online) {
          try {
            if (store.has(device.id)) {
              store.update(device.id, device);
            } else {
              store.insert(device.id, device);
            }
          } catch (err) {
            log(err);
          }
        }
      }
    }
  }
}

export function formatReceipt(sale, unit) {
  const rows = [];
  for (const entry of sale.items) {
    const amount = entry.price * entry.quantity;
    rows.push(`${entry.name}: ${amount.toFixed(2)} ${unit}`);
  }
  const grand = sale.items.reduce((acc, entry) => acc + entry.price * entry.quantity, 0);
  rows.push(`Total: ${grand.toFixed(2)} ${unit}`);
  rows.push("Thank you");
  return rows.join("\n");
}

export function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value));
}
"#,
    );
    // An edit to an existing function that keeps it simple.
    r.write("src/util.ts", "export function add(a, b) {\n  return Number(a) + Number(b);\n}\n");

    let report = run(Options { root: r.path().into(), changes: Some(None), ..Default::default() });
    let changes = report.changes.expect("changes section");
    assert_eq!(changes.base, "HEAD");
    let verdict = |name: &str| {
        changes.functions.iter().find(|f| f.name == name).unwrap_or_else(|| panic!("{name} missing: {:#?}", changes.functions))
    };

    let sync = verdict("syncAll");
    assert_eq!(sync.verdict, Verdict::Refactor, "{:?}", sync.reasons);
    // 5 levels of nesting is over the limit; cognitive 21 is close to it.
    assert_eq!(sync.reasons[0], "Nested 5 levels deep");
    assert!(sync.reasons[1].starts_with("Cognitive complexity 21"), "{:?}", sync.reasons);
    assert_eq!(sync.status, ChangeStatus::New);

    let receipt = verdict("formatReceipt");
    assert_eq!(receipt.verdict, Verdict::Refactor, "{:?}", receipt.reasons);
    let similar = receipt.similar_to.as_ref().expect("near-copy found");
    assert_eq!(similar.path, "src/invoice.ts");
    assert!(similar.similarity >= 0.85, "{}", similar.similarity);

    assert_eq!(verdict("clamp").verdict, Verdict::Pass);
    let add = verdict("add");
    assert_eq!(add.status, ChangeStatus::Changed);
    assert_eq!(add.verdict, Verdict::Pass);
    assert!(add.before.is_some());

    // Unchanged code doesn't appear.
    assert!(changes.functions.iter().all(|f| f.name != "formatInvoice"));
    assert_eq!(changes.summary.refactor, 2);
    assert_eq!(changes.summary.pass, 2);
    assert_eq!(changes.summary.files, 2);
    // Worst first.
    assert_eq!(changes.functions[0].verdict, Verdict::Refactor);
}

#[test]
fn top_level_code_is_never_called_a_copy() {
    // Two test files with the same shape of suite at the top level, and a
    // helper whose body also appears inside one of them.
    let suite = |name: &str| {
        format!(
            "describe('{name}', () => {{\n  it('adds', () => {{\n    const list = [];\n    for (const v of [1, 2, 3]) {{\n      list.push(v * 2);\n    }}\n    expect(list.length).toBe(3);\n    expect(list[0]).toBe(2);\n    expect(list[2]).toBe(6);\n  }});\n  it('reads', () => {{\n    const map = new Map();\n    map.set('a', 1);\n    map.set('b', 2);\n    expect(map.get('a')).toBe(1);\n    expect(map.size).toBe(2);\n  }});\n}});\n"
        )
    };
    let mut r = TempRepo::new();
    r.write("a.test.js", &suite("a"));
    r.commit(0, "base");
    r.write("b.test.js", &suite("b"));

    let report = run(Options { root: r.path().into(), changes: Some(None), ..Default::default() });
    let changes = report.changes.unwrap();
    for f in &changes.functions {
        assert!(f.similar_to.is_none(), "{} in {} was called a copy: {:?}", f.qualified_name, f.path, f.reasons);
        if f.qualified_name == "(top level)" {
            assert_eq!(f.verdict, Verdict::Pass, "{:?}", f.reasons);
        }
    }
}

#[test]
fn changes_against_a_branch_use_the_merge_base() {
    let mut r = TempRepo::new();
    r.write("a.py", "def a():\n    return 1\n");
    r.commit(0, "base");
    r.git(&["checkout", "-q", "-b", "feature"]);
    r.write("b.py", "def b(x):\n    if x:\n        return 2\n    return 3\n");
    r.commit(1, "feature work");
    // main moves on after the branch point; that must not count as a change here.
    r.git(&["checkout", "-q", "main"]);
    r.write("c.py", "def c():\n    return 4\n");
    r.commit(1, "main work");
    r.git(&["checkout", "-q", "feature"]);

    let report = run(Options { root: r.path().into(), changes: Some(Some("main".into())), ..Default::default() });
    let changes = report.changes.unwrap();
    let names: Vec<_> = changes.functions.iter().map(|f| f.name.as_str()).collect();
    assert_eq!(names, vec!["b"]);
    assert_eq!(changes.base, "main");
    assert!(changes.base_commit.is_some());
}

#[test]
fn churn_makes_busy_code_riskier() {
    let mut r = TempRepo::new();
    let body = |n: u32| {
        format!(
            "export function {{name}}(xs) {{\n  let t = 0;\n  for (const x of xs) {{\n    if (x > {n}) {{\n      t += x;\n    }}\n  }}\n  return t;\n}}\n"
        )
    };
    r.write("quiet.ts", &body(0).replace("{name}", "quiet"));
    r.write("busy.ts", &body(0).replace("{name}", "busy"));
    r.commit(0, "init");
    for i in 1..6 {
        r.write("busy.ts", &body(i).replace("{name}", "busy"));
        r.commit(1, "tweak");
    }
    let report = run(Options { root: r.path().into(), ..Default::default() });
    assert!(report.git.available);
    assert_eq!(report.git.commits_scanned, 6);
    let risk = |p: &str| report.files.iter().find(|f| f.path == p).unwrap().functions[0].risk;
    assert!(risk("busy.ts") > risk("quiet.ts"), "{} vs {}", risk("busy.ts"), risk("quiet.ts"));
    let busy = &report.files.iter().find(|f| f.path == "busy.ts").unwrap().functions[0];
    // Blame sees the commits whose lines survive: the first version and the
    // last tweak of the `if` line, not every tweak in between.
    assert_eq!(busy.churn.as_ref().unwrap().commits, 2);
    assert!(!busy.churn.as_ref().unwrap().estimated);

    let no_git = run(Options { root: r.path().into(), no_git: true, ..Default::default() });
    assert!(!no_git.git.available);
    assert!(no_git.files[0].functions[0].churn.is_none());
}

#[test]
fn a_folder_without_git_still_gets_a_report_when_changes_are_asked_for() {
    // The editor always asks for changes; a plain folder must still work.
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("a.ts"), "export function a(x) {\n  return x ? 1 : 2;\n}\n").unwrap();
    let report = run(Options { root: dir.path().into(), changes: Some(None), ..Default::default() });
    assert!(!report.git.available);
    assert!(report.changes.is_none());
    assert_eq!(report.summary.functions, 1);
}

#[test]
fn report_shape_and_cache() {
    let r = TempRepo::new();
    r.write("src/deep/a.rs", "fn a(x: i32) -> i32 {\n    if x > 0 { x } else { -x }\n}\n");
    r.write("src/b.go", "package b\n\nfunc B() int {\n\treturn 1\n}\n");
    r.write("src/gen.ts", "// Code generated by tool. DO NOT EDIT.\nexport const x = 1;\n");
    let cache = tempfile::tempdir().unwrap();
    let opts = Options { root: r.path().into(), cache_dir: Some(cache.path().into()), ..Default::default() };
    let first = run(opts.clone());
    assert_eq!(first.schema, 1);
    assert_eq!(first.summary.files, 2);
    assert_eq!(first.skipped.len(), 1);
    assert_eq!(first.skipped[0].reason, "generated code");
    assert!(!first.git.available || first.git.head.is_none());
    let folders: Vec<_> = first.folders.iter().map(|f| f.path.as_str()).collect();
    assert_eq!(folders, vec!["src", "src/deep"]);
    assert_eq!(first.files[1].functions[0].id, "src/deep/a.rs#a#0");
    assert!(first.summary.health <= 100 && first.summary.health > 50);
    assert!(cache.path().join("extract-cache-v1.json").exists());

    // Second run reads from the cache and gives the same numbers.
    let second = run(opts);
    assert_eq!(serde_json::to_value(&first.files).unwrap(), serde_json::to_value(&second.files).unwrap());

    // Round-trips through JSON with camelCase keys.
    let json = serde_json::to_string(&second).unwrap();
    assert!(json.contains("\"maintainableVersion\":\"0.0.1\""));
    assert!(json.contains("\"startLine\""));
    let back: Report = serde_json::from_str(&json).unwrap();
    assert_eq!(back.summary.functions, second.summary.functions);
}

#[test]
fn cancel_stops_the_run() {
    let r = TempRepo::new();
    r.write("a.py", "def a():\n    return 1\n");
    let cancelled = AtomicBool::new(true);
    let err = analyze(&Options { root: r.path().into(), ..Default::default() }, &|_| {}, &cancelled).unwrap_err();
    assert!(err.to_string().contains("cancelled"));
}

#[test]
fn extra_checks_presets_and_ignores() {
    use maintainable_core::config::Preset;
    use maintainable_core::report::{IssueKind, Severity};

    let mut r = TempRepo::new();
    r.write("package.json", r#"{"name":"app","dependencies":{"react":"^18"}}"#);
    r.write("src/util.ts", "export function add(a, b) {\n  return a + b;\n}\n");
    r.commit(0, "base");

    r.write("package.json", r#"{"name":"app","dependencies":{"react":"^18","left-pad":"1"}}"#);
    // Built here so this file doesn't hold a key-shaped string itself.
    let key = format!("AKIA{}", "Z7Q3K2M4N5P6R8T1");
    r.write(
        "src/new.ts",
        &r#"import { pad } from "left-padd";
import { add } from "./util";

const apiKey = "AWS_KEY";

/**
 * @param a first
 * @param c gone
 */
export function total(a, b) {
  console.log(a);
  return add(a, b);
}

// maintainable-ignore: generated parser, kept as is
export function parse(x) {
  return x;
}

function unused() {
  return 1;
}
"#
        .replace("AWS_KEY", &key),
    );
    // A Strict folder: the same function is judged harder there.
    r.write(".maintainable.toml", "[[folder]]\npath = \"src/strict\"\npreset = \"strict\"\nchecks = { security = false }\n");
    r.write("src/strict/s.ts", &format!("export function s(a, b, c, d, e) {{\n  const k = \"{key}\";\n  return a + b + c + d + e;\n}}\n"));

    let report = run(Options { root: r.path().to_path_buf(), changes: Some(None), ..Default::default() });
    let kinds = |k: IssueKind| report.issues.iter().filter(|i| i.kind == k).collect::<Vec<_>>();

    let security = kinds(IssueKind::Security);
    assert_eq!(security.len(), 1, "{:#?}", report.issues);
    assert_eq!((security[0].path.as_str(), security[0].line, security[0].severity), ("src/new.ts", 3, Severity::Warning));
    let imports = kinds(IssueKind::Imports);
    assert_eq!(imports.len(), 1, "{:#?}", report.issues);
    assert!(imports[0].message.contains("left-padd"));
    assert!(kinds(IssueKind::Comments).iter().any(|i| i.message.contains("lists `c`")));
    assert!(kinds(IssueKind::DeadCode).iter().any(|i| i.message.contains("`unused`")));
    assert!(kinds(IssueKind::DeadCode).iter().any(|i| i.message.contains("Debug output")));
    let deps = kinds(IssueKind::Dependencies);
    assert_eq!(deps.len(), 1, "{:#?}", report.issues);
    assert!(deps[0].message.contains("`left-pad`") && deps[0].path == "package.json");
    assert!(kinds(IssueKind::Untested).iter().any(|i| i.message.contains("`total`")));

    let changes = report.changes.as_ref().unwrap();
    let parse = changes.functions.iter().find(|f| f.name == "parse").unwrap();
    assert_eq!(parse.ignored.as_deref(), Some("generated parser, kept as is"));
    let file_fn = report.files.iter().flat_map(|f| &f.functions).find(|f| f.name == "parse").unwrap();
    assert!(file_fn.ignored.is_some());

    // Five parameters: fine under Balanced, a Review under Strict.
    let s = changes.functions.iter().find(|f| f.name == "s").unwrap();
    assert_eq!(s.verdict, Verdict::Review, "{s:#?}");
    let relaxed = run(Options { root: r.path().to_path_buf(), changes: Some(None), preset: Some(Preset::Relaxed), ..Default::default() });
    assert_eq!(relaxed.preset, Preset::Relaxed);
    let s = relaxed.changes.as_ref().unwrap().functions.iter().find(|f| f.name == "s").unwrap();
    assert_eq!(s.verdict, Verdict::Review, "the folder rule beats the project preset");
}

#[test]
fn outcome_measures() {
    let mut r = TempRepo::new();
    r.write("src/invoice.ts", INVOICE);
    r.write("src/receipt.ts", &INVOICE.replace("formatInvoice", "formatReceipt").replace("lines", "rows"));
    r.write("test/invoice.test.ts", "import { formatInvoice } from '../src/invoice';\nformatInvoice({ items: [] }, 'EUR');\n");
    r.write("src/config.ts", "export const timeout = 1;\n");
    r.write("src/flags.ts", "export const beta = 1;\n");
    r.commit(0, "Add invoices\n\nCo-authored-by: Claude <noreply@anthropic.com>");
    for i in 2..=4 {
        r.write("src/config.ts", &format!("export const timeout = {i};\n"));
        r.write("src/flags.ts", &format!("export const beta = {i};\n"));
        r.commit(1, "Tune");
    }
    // Edit one of the two copies and leave the other, and its test, alone.
    r.write("src/invoice.ts", &INVOICE.replace("  return lines.join", "  lines.push(\"Paid\");\n  return lines.join"));

    let report = run(Options { root: r.path().into(), changes: Some(None), ..Default::default() });
    let insights = report.insights.expect("insights");
    let drift = &insights.drifted;
    assert_eq!(drift.len(), 1, "{drift:#?}");
    assert_eq!((drift[0].name.as_str(), drift[0].twin_path.as_str()), ("formatInvoice", "src/receipt.ts"));
    assert!(drift[0].before >= drift[0].now);
    let tests = insights.tests.expect("tests");
    assert_eq!((tests.changed, tests.test_changed, tests.test_unchanged, tests.no_test), (1, 0, 1, 0));
    let review = insights.review.expect("review");
    assert!(review.minutes >= 1 && review.lines >= 1, "{review:?}");
    assert_eq!(insights.hidden_coupling, 1);
    assert!(report.coupling.iter().any(|c| c.hidden && c.a == "src/config.ts" && c.b == "src/flags.ts"));
    let assisted = insights.assisted.expect("assisted");
    assert_eq!((assisted.ai.commits, assisted.unmarked.commits), (1, 3));
    assert_eq!(assisted.assistants, ["Claude"]);
    assert!(assisted.ai.functions >= 2, "{assisted:?}");
    let invoice = report.files.iter().flat_map(|f| &f.functions).find(|f| f.name == "formatInvoice").unwrap();
    assert!(invoice.reading_seconds > 30, "{}", invoice.reading_seconds);
    // Without a changes check there is nothing to review or follow.
    let plain = run(Options { root: r.path().into(), ..Default::default() }).insights.unwrap();
    assert!(plain.review.is_none() && plain.tests.is_none() && plain.drifted.is_empty());
}

#[test]
fn a_baseline_lets_only_new_problems_fail() {
    use maintainable_core::baseline::{self, Budget, New};
    use maintainable_core::changes::Limits;
    use maintainable_core::config::Preset;

    const DEEP: &str = "export function old(a, b, c) {\n  for (const x of a) {\n    if (x) {\n      for (const y of b) {\n        if (y) {\n          while (c) {\n            if (x && y) { c--; } else if (x || y) { c++; } else { break; }\n          }\n        }\n      }\n    }\n  }\n}\n";
    let mut r = TempRepo::new();
    r.write("src/legacy.ts", DEEP);
    r.commit(0, "base");
    let opts = |changes| Options { root: r.path().to_path_buf(), window_days: None, no_git: false, threads: 1, cache_dir: None, changes, preset: None };
    let before = run(opts(None));
    let b = baseline::take(&before, |_| Limits::of(Preset::Balanced));
    assert_eq!(b.kind, baseline::KIND);
    assert!(b.functions.values().any(|v| *v == Verdict::Refactor), "the old function is over the limits: {:?}", b.functions);
    // The outer loop holds everything, so the split is the `if` inside it.
    let split = before.files[0].functions.iter().find(|f| f.name == "old").and_then(|f| f.split.clone()).expect("a split suggestion");
    assert_eq!((split.start_line, split.label.as_str()), (2, "if"));
    assert!(split.extracted < split.moved && split.left >= 1);

    // Touch the old function without making it worse, and add a new deep one.
    r.write("src/legacy.ts", &DEEP.replace("c--", "c -= 1"));
    r.write("src/fresh.ts", &DEEP.replace("old", "fresh"));
    let after = run(opts(Some(None)));
    let issues: Vec<_> = after.issues.iter().collect();

    let without = New::find(&after, &issues, None);
    assert_eq!(without.refactor.len(), 2);
    let with = New::find(&after, &issues, Some(&b));
    assert_eq!(with.refactor.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(), ["fresh"]);
    assert!(with.known >= 1);

    let budget = |refactor| Budget { path: "src".into(), refactor: Some(refactor), review: None, warnings: None };
    assert!(with.over_budgets(&[budget(1)]).unwrap().is_empty());
    assert_eq!(with.over_budgets(&[budget(0)]).unwrap(), ["1 new Refactor in src (budget 0)"]);
}
