//! Findings as SARIF 2.1.0, the format GitHub code scanning reads, so they
//! show in a repository's Security tab.

use maintainable_core::extract::TOP_LEVEL;
use maintainable_core::report::{Band, Range, Report, Severity, Verdict};
use serde_json::{json, Value};

const INFO_URI: &str = "https://github.com/BharathMuppaneni571/MaintAInable";

/// The rules a result can name, with the text code scanning shows for each.
const RULES: &[(&str, &str, &str)] = &[
    ("refactor", "New code needs a refactor", "A new or changed function is over a limit for complexity, nesting, length, parameters or copying."),
    ("review", "New code needs a review", "A new or changed function is close to a limit, or its complexity rose sharply."),
    ("hotspot", "Hard-to-maintain function", "A function that is complex and changes often, so it costs the most to maintain."),
    ("security", "Security slip", "A key or password in the code, eval, turned-off certificate checks, or SQL built from strings."),
    ("imports", "Import that may not exist", "An import of a package that isn't declared or installed, or of a file that doesn't exist."),
    ("untested", "Untested change", "A new or changed function that no test mentions."),
    ("comments", "Comment out of step", "A doc comment that lists parameters the function doesn't have, or misses ones it does."),
    ("dead-code", "Dead code", "Code nothing reaches, or debug output left in new code."),
    ("dependencies", "New dependency", "A package added since the comparison point."),
    ("errors", "Swallowed error", "A catch or except block, or a promise catch, that drops the error so a failure goes unnoticed."),
    ("unfinished", "Unfinished code", "A placeholder comment standing in for missing code, a stub that only says it isn't implemented, or a TODO left in new code."),
    ("design", "Design problem", "A condition that joins too many checks, a class or file that has grown too big, or files that import each other in a loop."),
];

fn region(r: &Range) -> Value {
    json!({ "startLine": r.start_line + 1, "endLine": r.end_line.max(r.start_line) + 1 })
}

fn result(rule: &str, level: &str, message: String, path: &str, region: Value, fingerprint: &str) -> Value {
    json!({
        "ruleId": format!("maintainable/{rule}"),
        "level": level,
        "message": { "text": message },
        "locations": [{ "physicalLocation": { "artifactLocation": { "uri": path, "uriBaseId": "%SRCROOT%" }, "region": region } }],
        "partialFingerprints": { "maintainable/v1": fingerprint },
    })
}

fn reason(reasons: &[String]) -> String {
    reasons.first().cloned().unwrap_or_default()
}

/// Verdicts on changed code when the report has them, otherwise the hot and critical functions.
fn function_results(report: &Report) -> Vec<Value> {
    if let Some(changes) = &report.changes {
        return changes
            .functions
            .iter()
            .filter(|c| c.verdict != Verdict::Pass && c.ignored.is_none())
            .map(|c| {
                let (rule, level) = if c.verdict == Verdict::Refactor { ("refactor", "error") } else { ("review", "warning") };
                let what = if c.verdict == Verdict::Refactor { "needs a refactor" } else { "needs a review" };
                result(rule, level, format!("`{}` {what}: {}.", c.qualified_name, reason(&c.reasons)), &c.path, region(&c.range), &c.id)
            })
            .collect();
    }
    report
        .files
        .iter()
        .flat_map(|f| f.functions.iter().map(move |fun| (f, fun)))
        .filter(|(_, f)| matches!(f.band, Band::Hot | Band::Critical) && f.qualified_name != TOP_LEVEL && f.ignored.is_none())
        .map(|(file, f)| {
            let level = if f.band == Band::Critical { "warning" } else { "note" };
            result("hotspot", level, format!("`{}` has risk {} of 100: {}.", f.qualified_name, f.risk, reason(&f.reasons)), &file.path, region(&f.range), &f.id)
        })
        .collect()
}

pub fn sarif(report: &Report) -> Value {
    let mut results = function_results(report);
    for i in &report.issues {
        let kind = serde_json::to_value(i.kind).ok().and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default();
        let level = if i.severity == Severity::Warning { "warning" } else { "note" };
        let line = json!({ "startLine": i.line + 1 });
        results.push(result(&kind, level, i.message.clone(), &i.path, line, &format!("{kind}|{}|{}", i.path, i.message)));
    }
    let rules: Vec<Value> = RULES
        .iter()
        .map(|(id, name, about)| json!({ "id": format!("maintainable/{id}"), "name": name, "shortDescription": { "text": name }, "fullDescription": { "text": about } }))
        .collect();
    json!({
        "$schema": "https://json.schemastore.org/sarif-2.1.0.json",
        "version": "2.1.0",
        "runs": [{
            "tool": { "driver": { "name": "MaintAInable", "version": report.maintainable_version, "informationUri": INFO_URI, "rules": rules } },
            "results": results,
        }],
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sample_report_becomes_valid_sarif() {
        let report: Report = serde_json::from_str(include_str!("../../../extension/media/sample-report.json")).unwrap();
        let s = sarif(&report);
        assert_eq!(s["version"], "2.1.0");
        let results = s["runs"][0]["results"].as_array().unwrap();
        assert!(!results.is_empty());
        let rules: Vec<&str> = s["runs"][0]["tool"]["driver"]["rules"].as_array().unwrap().iter().map(|r| r["id"].as_str().unwrap()).collect();
        for r in results {
            assert!(rules.contains(&r["ruleId"].as_str().unwrap()), "{} has no rule", r["ruleId"]);
            assert!(["error", "warning", "note"].contains(&r["level"].as_str().unwrap()));
            let loc = &r["locations"][0]["physicalLocation"];
            assert_eq!(loc["artifactLocation"]["uriBaseId"], "%SRCROOT%");
            assert!(loc["region"]["startLine"].as_u64().unwrap() >= 1);
            assert!(r["partialFingerprints"]["maintainable/v1"].is_string());
        }
        let refactors = report.changes.as_ref().unwrap().summary.refactor as usize;
        assert_eq!(results.iter().filter(|r| r["level"] == "error").count(), refactors);
    }
}
