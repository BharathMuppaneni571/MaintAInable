//! Planted near-copies must be found: at least 9 of 10.

use maintainable_core::{dup, extract, lang};

const STATEMENTS: [&str; 12] = [
    "let a = input.length * 2;",
    "if (a > limit) { a = limit; }",
    "for (const v of values) { total += v.size; }",
    "const name = user.first + ' ' + user.last;",
    "while (queue.length > 0) { queue.pop(); }",
    "result.push({ id: item.id, label: item.title });",
    "try { save(record); } catch (e) { log(e.message); }",
    "const parts = text.split(',').map(s => s.trim());",
    "switch (mode) { case 'a': run(1); break; default: run(2); }",
    "return cache.get(key) ?? compute(key, options);",
    "items.sort((x, y) => x.rank - y.rank);",
    "const ok = flag && other || fallback;",
];

/// The i-th original: a distinct sequence of 7 statements.
fn original(i: usize) -> Vec<&'static str> {
    (0..7).map(|k| STATEMENTS[(i * 5 + k * (i % 5 + 1)) % STATEMENTS.len()]).collect()
}

fn function(name: &str, body: &[&str]) -> String {
    format!("function {name}(input, limit, values) {{\n  {}\n}}\n", body.join("\n  "))
}

#[test]
fn finds_planted_copies() {
    let mut src = String::new();
    for i in 0..10 {
        src += &function(&format!("orig{i}"), &original(i));
    }
    for i in 0..10 {
        // Renamed, with one extra statement in the middle, the way a copy
        // gets "adapted" when pasted.
        let mut body = original(i);
        body.insert(3, "console.log('copied');");
        let renamed = function(&format!("copy{i}"), &body).replace("total", "sum").replace("record", "row");
        src += &renamed;
    }
    let ex = extract::extract(&lang::JAVASCRIPT, src.as_bytes()).unwrap();
    let prints: Vec<&[u64]> = ex.functions.iter().map(|f| f.fingerprints.as_slice()).collect();
    let index = dup::Index::new(prints);
    let mut found = 0;
    for i in 0..10 {
        let me = ex.functions.iter().position(|f| f.name == format!("copy{i}")).unwrap();
        if let Some((j, sim)) = index.best_match(&ex.functions[me].fingerprints, me) {
            if ex.functions[j].name == format!("orig{i}") && sim >= 0.85 {
                found += 1;
            } else {
                eprintln!("copy{i}: best {} at {sim:.2}", ex.functions[j].name);
            }
        }
    }
    assert!(found >= 9, "found {found} of 10");
}

#[test]
fn distinct_functions_are_not_copies() {
    let a = function("a", &original(0));
    let b = function("b", &original(3));
    let ex = extract::extract(&lang::JAVASCRIPT, (a + &b).as_bytes()).unwrap();
    let s = dup::similarity(&ex.functions[0].fingerprints, &ex.functions[1].fingerprints);
    assert!(s < 0.7, "{s}");
}

#[test]
fn different_markup_is_not_a_copy() {
    // Same shape, different elements and attributes: two distinct pieces of UI.
    let src = r#"
function Badge(props) {
  return <span className="badge" title={props.label}><strong>{props.value}</strong><em>{props.unit}</em><small>{props.hint}</small></span>;
}
function Meter(props) {
  return <div role="meter" aria-label={props.label}><svg>{props.value}</svg><path>{props.unit}</path><circle>{props.hint}</circle></div>;
}
function BadgeCopy(p) {
  return <span className="tag" title={p.text}><strong>{p.amount}</strong><em>{p.kind}</em><small>{p.note}</small></span>;
}
"#;
    let ex = extract::extract(&lang::TSX, src.as_bytes()).unwrap();
    let prints: Vec<&[u64]> = ex.functions.iter().map(|f| f.fingerprints.as_slice()).collect();
    let index = dup::Index::new(prints);
    let at = |n: &str| ex.functions.iter().position(|f| f.name == n).unwrap();
    let meter = index.best_match(&ex.functions[at("Meter")].fingerprints, at("Meter"));
    assert!(meter.map_or(true, |(_, sim)| sim < 0.7), "different markup matched: {meter:?}");
    let copy = index.best_match(&ex.functions[at("BadgeCopy")].fingerprints, at("BadgeCopy"));
    assert!(copy.is_some_and(|(j, sim)| ex.functions[j].name == "Badge" && sim >= 0.85), "renamed copy missed: {copy:?}");
}
