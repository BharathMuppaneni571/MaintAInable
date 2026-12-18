//! How one function's measures moved across the commits that changed its file.
//!
//! Read on demand for the dashboard's function details, so it walks history
//! only for the one file asked about, and only until it has enough points.

use std::path::Path;

use gix::bstr::ByteSlice;
use gix::ObjectId;
use serde::Serialize;

use crate::analyze::rfc3339;
use crate::{extract, lang};

/// Most commits looked at before giving up on finding more points.
const MAX_SCANNED: usize = 2000;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryPoint {
    /// Short commit id.
    pub commit: String,
    /// Commit time, RFC 3339.
    pub at: String,
    /// First line of the commit message.
    pub subject: String,
    pub cognitive: u32,
    pub nesting: u32,
    pub sloc: u32,
}

/// The `n`th function (counting from 0) named `qualified` in the file at
/// `rel`, measured at each of the last `max_points` commits that changed the
/// file, oldest first. Commits where the function didn't exist are skipped,
/// and the walk stops at the commit that added the file. Empty outside git.
pub fn function_history(root: &Path, rel: &str, qualified: &str, n: usize, max_points: usize) -> anyhow::Result<Vec<HistoryPoint>> {
    let Some(spec) = lang::for_path(Path::new(rel)) else { return Ok(Vec::new()) };
    let Some((repo, prefix)) = crate::churn::open_repo(root)? else { return Ok(Vec::new()) };
    let Ok(head) = repo.head_commit() else { return Ok(Vec::new()) };
    let path = format!("{prefix}{rel}");
    let blob_in = |commit: ObjectId| -> Option<ObjectId> {
        let tree = repo.find_commit(commit).ok()?.tree().ok()?;
        let entry = tree.lookup_entry_by_path(&path).ok()??;
        entry.mode().is_blob().then(|| entry.object_id())
    };

    let mut points = Vec::new();
    let walk = repo.rev_walk([head.id]).first_parent_only().all()?;
    for info in walk.take(MAX_SCANNED) {
        let info = info?;
        let Some(blob) = blob_in(info.id) else { break };
        let parent = info.parent_ids.first().and_then(|p| blob_in(*p));
        if parent == Some(blob) {
            continue;
        }
        let data = repo.find_blob(blob)?.detach().data;
        if let Some(m) = measure(spec, &data, qualified, n) {
            let commit = repo.find_commit(info.id)?;
            let subject = commit.message_raw_sloppy().lines().next().unwrap_or_default().to_str_lossy().trim().to_string();
            points.push(HistoryPoint {
                commit: info.id.to_hex_with_len(7).to_string(),
                at: rfc3339(commit.time()?.seconds),
                subject,
                cognitive: m.cognitive,
                nesting: m.nesting,
                sloc: m.sloc,
            });
            if points.len() >= max_points {
                break;
            }
        }
        if parent.is_none() {
            break;
        }
    }
    points.reverse();
    Ok(points)
}

fn measure(spec: &'static lang::LangSpec, src: &[u8], qualified: &str, n: usize) -> Option<crate::report::Metrics> {
    let file = extract::extract(spec, src).ok()?;
    file.functions.into_iter().filter(|f| f.qualified_name == qualified).nth(n).map(|f| f.metrics)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::churn::tests::TempRepo;

    #[test]
    fn follows_one_function_through_the_commits_that_changed_it() {
        let mut repo = TempRepo::new();
        repo.write("src/a.ts", "function f(x) {\n  return x;\n}\n");
        repo.commit(30, "add f", "a@example.com");
        repo.write("src/b.ts", "function other() {}\n");
        repo.commit(20, "unrelated", "a@example.com");
        repo.write("src/a.ts", "function f(x) {\n  if (x) {\n    if (x > 1) { return 2; }\n  }\n  return x;\n}\n");
        repo.commit(10, "grow f", "a@example.com");
        repo.write("src/a.ts", "function g() {}\nfunction f(x) {\n  if (x) { return 1; }\n  return x;\n}\n");
        repo.commit(5, "add g\n\nbody", "a@example.com");

        let points = function_history(repo.path(), "src/a.ts", "f", 0, 12).unwrap();
        let cognitive: Vec<u32> = points.iter().map(|p| p.cognitive).collect();
        assert_eq!(cognitive, vec![0, 3, 1]);
        assert_eq!(points[2].subject, "add g");
        assert_eq!(points[0].commit.len(), 7);
        assert!(points[0].at < points[2].at);

        assert_eq!(function_history(repo.path(), "src/a.ts", "f", 0, 2).unwrap().len(), 2);
        assert!(function_history(repo.path(), "src/a.ts", "missing", 0, 12).unwrap().is_empty());
        assert!(function_history(repo.path(), "src/none.ts", "f", 0, 12).unwrap().is_empty());
    }
}
