//! Untested changes: new or changed functions that no test mentions, or
//! that a coverage report (lcov.info) shows were never run by the tests.

use std::collections::HashMap;
use std::path::Path;

use super::{File, Words, is_test_path, issue};
use crate::extract::TOP_LEVEL;
use crate::report::{ChangedFunction, Issue, IssueKind, Severity};

/// Line hits from an lcov file, by path relative to the project root.
pub struct Coverage {
    files: HashMap<String, HashMap<u32, u64>>,
}

const PLACES: &[&str] = &["coverage/lcov.info", "lcov.info", "coverage/lcov/lcov.info", "target/coverage/lcov.info"];

impl Coverage {
    pub fn load(root: &Path) -> Option<Coverage> {
        let text = PLACES.iter().find_map(|p| std::fs::read_to_string(root.join(p)).ok())?;
        Some(Self::parse(root, &text))
    }

    fn parse(root: &Path, text: &str) -> Coverage {
        let mut files: HashMap<String, HashMap<u32, u64>> = HashMap::new();
        let mut current: Option<String> = None;
        for line in text.lines() {
            if let Some(path) = line.strip_prefix("SF:") {
                let p = Path::new(path.trim());
                let rel = p.strip_prefix(root).unwrap_or(p);
                current = Some(rel.to_string_lossy().replace('\\', "/").trim_start_matches("./").to_string());
            } else if let Some(da) = line.strip_prefix("DA:") {
                let mut parts = da.split(',');
                if let (Some(Ok(l)), Some(Ok(h)), Some(file)) = (parts.next().map(str::parse::<u32>), parts.next().map(|h| h.trim().parse::<u64>()), &current) {
                    *files.entry(file.clone()).or_default().entry(l).or_default() += h;
                }
            } else if line == "end_of_record" {
                current = None;
            }
        }
        Coverage { files }
    }

    /// Some(true) when the report covers the lines and none ran.
    fn never_ran(&self, rel: &str, start: u32, end: u32) -> Option<bool> {
        let lines = self.files.get(rel)?;
        // lcov counts from 1; our lines count from 0.
        let hits: Vec<u64> = (start + 1..=end + 1).filter_map(|l| lines.get(&l).copied()).collect();
        if hits.is_empty() {
            return None;
        }
        Some(hits.iter().all(|&h| h == 0))
    }
}

pub fn check(file: &File, words: &Words, changed: &[&ChangedFunction], coverage: Option<&Coverage>, out: &mut Vec<Issue>) {
    if is_test_path(file.rel) {
        return;
    }
    for c in changed {
        if c.qualified_name == TOP_LEVEL || c.name.is_empty() || c.ignored.is_some() {
            continue;
        }
        let measured = coverage.and_then(|cov| cov.never_ran(file.rel, c.range.start_line, c.range.end_line));
        let message = match measured {
            Some(true) => format!("`{}` changed, and the coverage report shows the tests never run it.", c.qualified_name),
            Some(false) => continue,
            None if !words.in_tests.contains(c.name.as_str()) => format!("`{}` changed, and no test mentions it.", c.qualified_name),
            None => continue,
        };
        let mut found = issue(IssueKind::Untested, Severity::Info, file.rel, c.range.start_line as usize, message);
        found.function = Some(c.id.clone());
        out.push(found);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_lcov() {
        let root = Path::new("/repo");
        let cov = Coverage::parse(root, "TN:\nSF:/repo/src/a.ts\nDA:1,0\nDA:2,0\nDA:5,3\nend_of_record\nSF:src/b.ts\nDA:1,1\nend_of_record\n");
        assert_eq!(cov.never_ran("src/a.ts", 0, 1), Some(true));
        assert_eq!(cov.never_ran("src/a.ts", 0, 4), Some(false));
        assert_eq!(cov.never_ran("src/b.ts", 0, 0), Some(false));
        assert_eq!(cov.never_ran("src/c.ts", 0, 0), None);
    }
}
