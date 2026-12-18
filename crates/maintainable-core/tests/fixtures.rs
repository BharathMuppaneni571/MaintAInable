//! Checks every `expect` line in fixtures/metrics against the extractor.

use std::path::PathBuf;

use maintainable_core::{extract, lang};

fn fixtures_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/metrics")
}

#[derive(Debug)]
struct Expect {
    name: String,
    values: Vec<(String, u32)>,
}

fn parse_expectations(src: &str) -> Vec<Expect> {
    src.lines()
        .filter_map(|l| {
            let l = l.trim_start_matches(|c: char| c.is_whitespace() || c == '/' || c == '#');
            let rest = l.trim().strip_prefix("expect ")?;
            let (name, vals) = rest.split_once(": ")?;
            if name.starts_with('<') {
                return None; // the format description in a header comment
            }
            let values = vals
                .split_whitespace()
                .map(|kv| {
                    let (k, v) = kv.split_once('=').expect("key=value");
                    (k.to_string(), v.parse().expect("number"))
                })
                .collect();
            Some(Expect { name: name.to_string(), values })
        })
        .collect()
}

#[test]
fn fixture_expectations_hold() {
    let mut failures = Vec::new();
    let mut checked = 0;
    for entry in std::fs::read_dir(fixtures_dir()).unwrap() {
        let path = entry.unwrap().path();
        let Some(spec) = lang::for_path(&path) else { continue };
        let src = std::fs::read_to_string(&path).unwrap();
        let out = extract::extract(spec, src.as_bytes()).unwrap();
        assert_eq!(out.error_ratio, 0.0, "{} has syntax errors", path.display());
        for exp in parse_expectations(&src) {
            checked += 1;
            let Some(f) = out.functions.iter().find(|f| f.qualified_name == exp.name) else {
                let names: Vec<_> = out.functions.iter().map(|f| f.qualified_name.as_str()).collect();
                failures.push(format!("{}: no function {} (found {:?})", path.display(), exp.name, names));
                continue;
            };
            for (k, v) in &exp.values {
                let actual = match k.as_str() {
                    "cyc" => f.metrics.cyclomatic,
                    "cog" => f.metrics.cognitive,
                    "nest" => f.metrics.nesting,
                    "sloc" => f.metrics.sloc,
                    "params" => f.metrics.params,
                    other => panic!("unknown key {other}"),
                };
                if actual != *v {
                    failures.push(format!(
                        "{} {}: {k} expected {v}, got {actual}\n    increments: {:?}",
                        path.file_name().unwrap().to_string_lossy(),
                        exp.name,
                        f.increments.iter().map(|i| format!("L{} +{} {}", i.line + 1, i.points, i.reason)).collect::<Vec<_>>()
                    ));
                }
            }
        }
    }
    assert!(checked >= 20, "only {checked} expectations found");
    assert!(failures.is_empty(), "\n{}", failures.join("\n"));
}

/// Cognitive increments must add up to the cognitive score, so every point
/// shown in the editor can be traced to a line.
#[test]
fn increments_sum_to_cognitive() {
    for entry in std::fs::read_dir(fixtures_dir()).unwrap() {
        let path = entry.unwrap().path();
        let Some(spec) = lang::for_path(&path) else { continue };
        let src = std::fs::read(&path).unwrap();
        for f in extract::extract(spec, &src).unwrap().functions {
            let sum: u32 = f.increments.iter().map(|i| i.points).sum();
            assert_eq!(sum, f.metrics.cognitive, "{} {}", path.display(), f.qualified_name);
        }
    }
}

/// Columns are UTF-16 code units, so emoji and CJK text before a function do
/// not shift where click-to-open lands.
#[test]
fn ranges_use_utf16_columns() {
    let src = "const s = \"😀漢字\"; const f = () => { return 1 };\n";
    let out = extract::extract(&lang::TYPESCRIPT, src.as_bytes()).unwrap();
    let f = out.functions.iter().find(|f| f.name == "f").unwrap();
    let expected_col = src.find("() =>").map(|b| src[..b].encode_utf16().count()).unwrap() as u32;
    assert_eq!(f.range.start_char, expected_col);
    assert_ne!(f.range.start_char as usize, src.find("() =>").unwrap(), "byte and UTF-16 columns must differ here");
}
