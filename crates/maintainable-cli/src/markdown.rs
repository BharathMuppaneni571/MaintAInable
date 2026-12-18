//! The change verdicts as Markdown, for a pull request comment.

use maintainable_core::report::{ChangeStatus, Report, Severity, Verdict};

/// First line of every comment, so a CI job can find and update its own.
pub const MARKER: &str = "<!-- maintainable-changes -->";

/// Most rows to list before folding the rest away; GitHub caps comment size.
const MAX_ROWS: usize = 50;

pub fn changes(r: &Report) -> String {
    let mut out = format!("{MARKER}\n");
    let Some(c) = &r.changes else {
        out.push_str("### MaintAInable\n\nNo comparison was made.\n");
        return out;
    };
    let s = &c.summary;
    let headline = if c.functions.is_empty() {
        "no new or changed functions".to_string()
    } else if s.refactor + s.review == 0 {
        format!("all {} new or changed {} pass", s.pass, if s.pass == 1 { "function" } else { "functions" })
    } else {
        format!("{} to refactor, {} to review, {} pass", s.refactor, s.review, s.pass)
    };
    out.push_str(&format!("### MaintAInable: {headline}\n\n"));
    let base = match &c.base_commit {
        Some(id) => format!("`{}` ({})", c.base, &id[..id.len().min(7)]),
        None => format!("`{}`", c.base),
    };
    out.push_str(&format!("Compared with {base}. Project health is **{}** of 100.\n", r.summary.health));

    let flagged: Vec<_> = c.functions.iter().filter(|f| f.verdict != Verdict::Pass).collect();
    if !flagged.is_empty() {
        out.push_str("\n| Verdict | Function | Where | Why |\n| --- | --- | --- | --- |\n");
        for f in flagged.iter().take(MAX_ROWS) {
            let verdict = if f.verdict == Verdict::Refactor { "**Refactor**" } else { "Review" };
            let status = if f.status == ChangeStatus::New { "new" } else { "changed" };
            out.push_str(&format!(
                "| {verdict} | `{}` ({status}) | `{}:{}` | {} |\n",
                cell(&f.qualified_name),
                cell(&f.path),
                f.range.start_line + 1,
                cell(&f.reasons.join("; "))
            ));
        }
        if flagged.len() > MAX_ROWS {
            out.push_str(&format!("\n{} more not shown. Run `maintainable changes` for the full list.\n", flagged.len() - MAX_ROWS));
        }
    }
    let passed: Vec<_> = c.functions.iter().filter(|f| f.verdict == Verdict::Pass).collect();
    if !passed.is_empty() && !flagged.is_empty() {
        out.push_str(&format!("\n<details><summary>{} pass</summary>\n\n", passed.len()));
        for f in passed.iter().take(MAX_ROWS) {
            out.push_str(&format!("- `{}` in `{}`\n", cell(&f.qualified_name), cell(&f.path)));
        }
        out.push_str("\n</details>\n");
    }
    let issues = crate::change_issues(r);
    if !issues.is_empty() {
        let warnings = issues.iter().filter(|i| i.severity == Severity::Warning).count();
        out.push_str(&format!("\n**Other checks:** {} {}, {} {}.\n\n| Check | Where | What |\n| --- | --- | --- |\n",
            warnings, if warnings == 1 { "warning" } else { "warnings" },
            issues.len() - warnings, if issues.len() - warnings == 1 { "note" } else { "notes" }));
        let mut sorted = issues.clone();
        sorted.sort_by_key(|i| (i.severity, i.path.as_str(), i.line));
        for i in sorted.iter().take(MAX_ROWS) {
            let label = if i.severity == Severity::Warning { format!("**{}**", i.kind.label()) } else { i.kind.label().to_string() };
            out.push_str(&format!("| {label} | `{}:{}` | {} |\n", cell(&i.path), i.line + 1, cell(&i.message)));
        }
        if issues.len() > MAX_ROWS {
            out.push_str(&format!("\n{} more not shown.\n", issues.len() - MAX_ROWS));
        }
    }
    out
}

/// Keeps text from breaking out of a table cell or a code span.
fn cell(s: &str) -> String {
    s.replace('|', "\\|").replace('`', "'").replace(['\n', '\r'], " ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cells_cannot_break_the_table() {
        assert_eq!(cell("a|b`c\nd"), "a\\|b'c d");
    }
}
