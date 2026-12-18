//! Git history: how often each file and function changed recently.
//!
//! The window is counted back from the HEAD commit's time, not from today, so
//! a project that has been quiet for a month still shows where its work went.
//! Merge commits are skipped (like `git log --no-merges`) so a merged branch
//! isn't counted twice.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;

use gix::bstr::{BStr, ByteSlice};
use gix::ObjectId;

use crate::lang;
use crate::report::{Coupling, FileChurn};

/// Most commits read from history, newest first.
pub const MAX_COMMITS: usize = 5000;
/// Commits that change more source files than this don't count toward
/// change coupling.
const MAX_COUPLED_FILES: usize = 30;
/// Blobs bigger than this are not line-diffed.
const MAX_DIFF_BYTES: u64 = 1024 * 1024;

#[derive(Debug, Default, Clone)]
struct FileStats {
    commits: u32,
    added: u32,
    deleted: u32,
    authors: HashSet<String>,
}

pub struct GitHistory {
    repo: gix::ThreadSafeRepository,
    head: Option<ObjectId>,
    /// The analysis root relative to the repository's worktree, `/`-separated
    /// with a trailing `/`, or empty when they are the same folder.
    prefix: String,
    files: HashMap<String, FileStats>,
    window_commits: HashSet<ObjectId>,
    /// How many commits changed each pair of source files together, keyed
    /// with the smaller path first.
    pairs: HashMap<(String, String), u32>,
    pub window_days: u32,
    pub commits_scanned: u32,
    pub shallow: bool,
    /// Commit time cutoff, in seconds since the epoch.
    cutoff: i64,
}

impl std::fmt::Debug for GitHistory {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("GitHistory")
            .field("head", &self.head)
            .field("prefix", &self.prefix)
            .field("files", &self.files.len())
            .field("commits_scanned", &self.commits_scanned)
            .finish()
    }
}

/// Every blob path whose content differs between two trees.
fn changed_paths(
    repo: &gix::Repository,
    old: Option<ObjectId>,
    new: Option<ObjectId>,
    dir: &mut Vec<u8>,
    out: &mut Vec<(String, Option<ObjectId>, Option<ObjectId>)>,
) -> anyhow::Result<()> {
    // (is_tree, id) per entry name
    fn entries(repo: &gix::Repository, id: Option<ObjectId>) -> anyhow::Result<BTreeMap<Vec<u8>, (bool, ObjectId)>> {
        let mut map = BTreeMap::new();
        if let Some(id) = id {
            let tree = repo.find_tree(id)?;
            for e in tree.iter() {
                let e = e?;
                let mode = e.mode();
                if mode.is_tree() {
                    map.insert(e.filename().to_vec(), (true, e.oid().to_owned()));
                } else if mode.is_blob() {
                    map.insert(e.filename().to_vec(), (false, e.oid().to_owned()));
                }
            }
        }
        Ok(map)
    }
    let a = entries(repo, old)?;
    let b = entries(repo, new)?;
    let names: std::collections::BTreeSet<&Vec<u8>> = a.keys().chain(b.keys()).collect();
    for name in names {
        let x = a.get(name).copied();
        let y = b.get(name).copied();
        if x.map(|v| v.1) == y.map(|v| v.1) {
            continue;
        }
        let len = dir.len();
        if !dir.is_empty() {
            dir.push(b'/');
        }
        dir.extend_from_slice(name);
        let (xt, xb) = match x {
            Some((true, id)) => (Some(id), None),
            Some((false, id)) => (None, Some(id)),
            None => (None, None),
        };
        let (yt, yb) = match y {
            Some((true, id)) => (Some(id), None),
            Some((false, id)) => (None, Some(id)),
            None => (None, None),
        };
        if xt.is_some() || yt.is_some() {
            changed_paths(repo, xt, yt, dir, out)?;
        }
        if xb.is_some() || yb.is_some() {
            out.push((dir.to_str_lossy().into_owned(), xb, yb));
        }
        dir.truncate(len);
    }
    Ok(())
}

fn blob_text(repo: &gix::Repository, id: Option<ObjectId>) -> Option<String> {
    let id = id?;
    let header = repo.find_header(id).ok()?;
    if header.size() > MAX_DIFF_BYTES {
        return None;
    }
    let blob = repo.find_blob(id).ok()?;
    Some(String::from_utf8_lossy(&blob.data).into_owned())
}

fn line_counts(old: &str, new: &str) -> (u32, u32) {
    let diff = similar::TextDiff::from_lines(old, new);
    let (mut added, mut deleted) = (0u32, 0u32);
    for op in diff.ops() {
        match op {
            similar::DiffOp::Insert { new_len, .. } => added += *new_len as u32,
            similar::DiffOp::Delete { old_len, .. } => deleted += *old_len as u32,
            similar::DiffOp::Replace { old_len, new_len, .. } => {
                added += *new_len as u32;
                deleted += *old_len as u32;
            }
            similar::DiffOp::Equal { .. } => {}
        }
    }
    (added, deleted)
}

/// For each line of `work`, the index of the identical line in `head`, if
/// it is unchanged. Lets blame (which reads HEAD) answer for edited files.
pub fn map_lines(head: &str, work: &str) -> Vec<Option<usize>> {
    let diff = similar::TextDiff::from_lines(head, work);
    let mut out = vec![None; work.lines().count().max(diff.new_slices().len())];
    for op in diff.ops() {
        if let similar::DiffOp::Equal { old_index, new_index, len } = *op {
            for i in 0..len {
                if let Some(slot) = out.get_mut(new_index + i) {
                    *slot = Some(old_index + i);
                }
            }
        }
    }
    out
}

/// The repository containing `root`, and `root`'s path inside its worktree
/// (`/`-separated with a trailing `/`, or empty at the top). `Ok(None)` when
/// `root` isn't inside a git worktree.
pub(crate) fn open_repo(root: &Path) -> anyhow::Result<Option<(gix::Repository, String)>> {
    let repo = match gix::discover(root) {
        Ok(r) => r,
        Err(_) => return Ok(None),
    };
    let Some(workdir) = repo.workdir() else { return Ok(None) };
    let workdir = workdir.canonicalize()?;
    let root = root.canonicalize()?;
    let prefix = match root.strip_prefix(&workdir) {
        Ok(rel) if rel.as_os_str().is_empty() => String::new(),
        Ok(rel) => format!("{}/", crate::walk::rel_path(Path::new(""), rel)),
        Err(_) => return Ok(None),
    };
    Ok(Some((repo, prefix)))
}

impl GitHistory {
    /// Read history for the repository containing `root`. `Ok(None)` when
    /// `root` isn't inside a git repository.
    pub fn open(root: &Path, window_days: u32, max_commits: usize) -> anyhow::Result<Option<GitHistory>> {
        let Some((repo, prefix)) = open_repo(root)? else { return Ok(None) };
        let shallow = repo.is_shallow().unwrap_or(false);
        let mut hist = GitHistory {
            repo: repo.clone().into_sync(),
            head: None,
            prefix,
            files: HashMap::new(),
            window_commits: HashSet::new(),
            pairs: HashMap::new(),
            window_days,
            commits_scanned: 0,
            shallow,
            cutoff: 0,
        };
        let head = match repo.head_commit() {
            Ok(c) => c,
            Err(_) => return Ok(Some(hist)), // unborn branch: a repo with no commits yet
        };
        hist.head = Some(head.id);
        let head_time = head.time()?.seconds;
        hist.cutoff = head_time - window_days as i64 * 86_400;

        let walk = repo
            .rev_walk([head.id])
            .sorting(gix::revision::walk::Sorting::ByCommitTimeCutoff {
                order: gix::revision::walk::CommitTimeOrder::NewestFirst,
                seconds: hist.cutoff,
            })
            .all()?;
        let mut dir = Vec::new();
        let mut changes = Vec::new();
        let mut touched: Vec<String> = Vec::new();
        for info in walk {
            let info = info?;
            if hist.commits_scanned as usize >= max_commits {
                break;
            }
            let commit = repo.find_commit(info.id)?;
            let parents: Vec<ObjectId> = commit.parent_ids().map(|p| p.detach()).collect();
            if parents.len() > 1 {
                continue;
            }
            hist.commits_scanned += 1;
            hist.window_commits.insert(info.id);
            let author = commit.author()?.email.to_str_lossy().to_lowercase();
            let new_tree = commit.tree_id()?.detach();
            let old_tree = match parents.first() {
                Some(p) => Some(repo.find_commit(*p)?.tree_id()?.detach()),
                None => None,
            };
            changes.clear();
            changed_paths(&repo, old_tree, Some(new_tree), &mut dir, &mut changes)?;
            touched.clear();
            for (path, old, new) in changes.drain(..) {
                let Some(rel) = path.strip_prefix(hist.prefix.as_str()) else { continue };
                if lang::for_path(Path::new(rel)).is_none() {
                    continue;
                }
                let (added, deleted) = match (blob_text(&repo, old), blob_text(&repo, new)) {
                    (Some(a), Some(b)) => line_counts(&a, &b),
                    (None, Some(b)) if old.is_none() => (b.lines().count() as u32, 0),
                    (Some(a), None) if new.is_none() => (0, a.lines().count() as u32),
                    _ => (0, 0),
                };
                let s = hist.files.entry(rel.to_string()).or_default();
                s.commits += 1;
                s.added += added;
                s.deleted += deleted;
                s.authors.insert(author.clone());
                touched.push(rel.to_string());
            }
            // A commit that touches many files (a rename, a reformat, a big
            // merge squash) says little about which files belong together.
            if (2..=MAX_COUPLED_FILES).contains(&touched.len()) {
                touched.sort();
                for (i, a) in touched.iter().enumerate() {
                    for b in &touched[i + 1..] {
                        *hist.pairs.entry((a.clone(), b.clone())).or_default() += 1;
                    }
                }
            }
        }
        Ok(Some(hist))
    }

    pub fn head(&self) -> Option<ObjectId> {
        self.head
    }

    pub fn file_churn(&self, rel: &str) -> Option<FileChurn> {
        self.files.get(rel).map(|s| FileChurn {
            commits: s.commits,
            added: s.added,
            deleted: s.deleted,
            authors: s.authors.len() as u32,
        })
    }

    /// Commit counts of every file that changed in the window, for percentiles.
    pub fn file_commit_counts(&self) -> impl Iterator<Item = (&str, u32)> {
        self.files.iter().map(|(k, v)| (k.as_str(), v.commits))
    }

    /// Pairs of files that were changed together in at least `min_shared`
    /// commits, most-shared first, at most `limit` of them. `degree` is the
    /// share of the less-changed file's commits that also changed the other,
    /// in percent.
    pub fn coupling(&self, min_shared: u32, limit: usize) -> Vec<Coupling> {
        let mut out: Vec<Coupling> = self
            .pairs
            .iter()
            .filter(|(_, n)| **n >= min_shared)
            .map(|((a, b), n)| {
                let fewer = self.files[a].commits.min(self.files[b].commits).max(1);
                Coupling { a: a.clone(), b: b.clone(), shared: *n, degree: (n * 100 / fewer).min(100) }
            })
            .collect();
        out.sort_by(|x, y| y.shared.cmp(&x.shared).then(y.degree.cmp(&x.degree)).then(x.a.cmp(&y.a)).then(x.b.cmp(&y.b)));
        out.truncate(limit);
        out
    }

    /// Paths (relative to the analysis root) that changed in the window,
    /// most-changed first.
    pub fn files_by_churn(&self) -> Vec<&str> {
        let mut v: Vec<(&str, u32)> = self.file_commit_counts().collect();
        v.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(b.0)));
        v.into_iter().map(|(k, _)| k).collect()
    }

    /// Content of `rel` at HEAD, if it exists there.
    pub fn head_blob(&self, rel: &str) -> Option<Vec<u8>> {
        let repo = self.repo.to_thread_local();
        let head = self.head?;
        let tree = repo.find_commit(head).ok()?.tree().ok()?;
        let path = format!("{}{}", self.prefix, rel);
        let entry = tree.lookup_entry_by_path(&path).ok()??;
        let data = entry.object().ok()?.detach().data;
        Some(data)
    }

    /// For each line of `rel` at HEAD, an id of the in-window commit that last
    /// touched it, or `None` for lines older than the window. Thread-safe.
    pub fn blame_lines(&self, rel: &str) -> anyhow::Result<Option<Vec<Option<u32>>>> {
        let Some(head) = self.head else { return Ok(None) };
        let repo = self.repo.to_thread_local();
        let path = format!("{}{}", self.prefix, rel);
        let options = gix::repository::blame_file::Options {
            diff_algorithm: None,
            ranges: Default::default(),
            since: Some(gix::date::Time::new(self.cutoff, 0)),
            rewrites: None,
        };
        let outcome = match repo.blame_file(BStr::new(path.as_bytes()), head, options) {
            Ok(o) => o,
            Err(_) => return Ok(None), // not in HEAD (new file) or unreadable
        };
        // Small stable ids for commits, so callers can count distinct ones cheaply.
        let mut ids: HashMap<ObjectId, u32> = HashMap::new();
        let mut lines: Vec<Option<u32>> = Vec::new();
        for e in &outcome.entries {
            let start = e.start_in_blamed_file as usize;
            let end = start + e.len.get() as usize;
            if lines.len() < end {
                lines.resize(end, None);
            }
            if self.window_commits.contains(&e.commit_id) {
                let next = ids.len() as u32;
                let id = *ids.entry(e.commit_id).or_insert(next);
                for slot in &mut lines[start..end] {
                    *slot = Some(id);
                }
            }
        }
        Ok(Some(lines))
    }
}

impl GitHistory {
    /// The commit that changes mode compares against: HEAD, or the merge base
    /// of HEAD and `base` (like a pull request's diff). `Ok(None)` when the
    /// repository has no commits yet.
    pub fn resolve_base(&self, base: Option<&str>) -> anyhow::Result<Option<ObjectId>> {
        let Some(head) = self.head else { return Ok(None) };
        let Some(base) = base else { return Ok(Some(head)) };
        let repo = self.repo.to_thread_local();
        let other = repo
            .rev_parse_single(BStr::new(base.as_bytes()))
            .map_err(|e| anyhow::anyhow!("can't find base {base:?}: {e}"))?
            .object()?
            .peel_to_commit()?
            .id;
        let mb = repo
            .merge_base(head, other)?
            .ok_or_else(|| anyhow::anyhow!("{base:?} has no history in common with HEAD"))?;
        Ok(Some(mb.detach()))
    }

    /// Blob id and content of `rel` in `commit`, if it exists there.
    pub fn blob_at(&self, commit: ObjectId, rel: &str) -> Option<(ObjectId, Vec<u8>)> {
        let repo = self.repo.to_thread_local();
        let tree = repo.find_commit(commit).ok()?.tree().ok()?;
        let path = format!("{}{}", self.prefix, rel);
        let entry = tree.lookup_entry_by_path(&path).ok()??;
        if !entry.mode().is_blob() {
            return None;
        }
        let id = entry.object_id();
        let data = repo.find_blob(id).ok()?.detach().data;
        Some((id, data))
    }

    /// Git's blob id for `content`, to spot unchanged files without diffing.
    pub fn blob_id(&self, content: &[u8]) -> Option<ObjectId> {
        let kind = self.repo.to_thread_local().object_hash();
        gix::objs::compute_hash(kind, gix::objs::Kind::Blob, content).ok()
    }

    pub fn short_id(id: ObjectId) -> String {
        id.to_hex_with_len(10).to_string()
    }
}

/// Distinct commits touching lines `start..=end` of a file, given the
/// blame of HEAD and a map from current lines to HEAD lines.
pub fn commits_in_range(blame: &[Option<u32>], map: Option<&[Option<usize>]>, start: u32, end: u32) -> u32 {
    let mut seen = HashSet::new();
    for line in start as usize..=end as usize {
        let head_line = match map {
            Some(m) => match m.get(line).copied().flatten() {
                Some(l) => l,
                None => continue,
            },
            None => line,
        };
        if let Some(Some(c)) = blame.get(head_line) {
            seen.insert(*c);
        }
    }
    seen.len() as u32
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::process::Command;

    /// A throwaway repository driven through the git CLI, with fixed dates.
    pub struct TempRepo {
        pub dir: tempfile::TempDir,
        day: u32,
    }

    impl TempRepo {
        pub fn new() -> TempRepo {
            let dir = tempfile::tempdir().unwrap();
            let r = TempRepo { dir, day: 0 };
            r.git(&["init", "-q", "-b", "main"]);
            r
        }

        pub fn path(&self) -> &Path {
            self.dir.path()
        }

        pub fn git(&self, args: &[&str]) -> String {
            let date = git_date(self.day);
            let out = Command::new("git")
                .args(args)
                .current_dir(self.dir.path())
                .env("GIT_AUTHOR_NAME", "Test")
                .env("GIT_COMMITTER_NAME", "Test")
                .env("GIT_AUTHOR_EMAIL", "test@example.com")
                .env("GIT_COMMITTER_EMAIL", "test@example.com")
                .env("GIT_AUTHOR_DATE", &date)
                .env("GIT_COMMITTER_DATE", &date)
                .env("GIT_CONFIG_GLOBAL", "/dev/null")
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .output()
                .unwrap();
            assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
            String::from_utf8_lossy(&out.stdout).into_owned()
        }

        pub fn write(&self, rel: &str, text: &str) {
            let p = self.dir.path().join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, text).unwrap();
        }

        /// Commit everything `days` after the previous commit.
        pub fn commit(&mut self, days: u32, msg: &str, email: &str) {
            self.day += days;
            self.git(&["add", "-A"]);
            self.git(&["-c", &format!("user.email={email}"), "commit", "-q", "--author", &format!("T <{email}>"), "-m", msg]);
        }
    }

    /// A date git accepts, `day` days after 2026-01-01 UTC.
    fn git_date(day: u32) -> String {
        let base = 1_767_225_600i64; // 2026-01-01T00:00:00Z
        format!("{} +0000", base + day as i64 * 86_400)
    }

    #[test]
    fn finds_files_that_change_together() {
        let mut r = TempRepo::new();
        r.write("a.ts", "let a = 0;\n");
        r.write("b.ts", "let b = 0;\n");
        r.write("c.ts", "let c = 0;\n");
        r.write("notes.md", "x\n");
        r.commit(0, "start", "a@x.com");
        for i in 1..=4 {
            r.write("a.ts", &format!("let a = {i};\n"));
            r.write("b.ts", &format!("let b = {i};\n"));
            r.write("notes.md", &format!("{i}\n"));
            r.commit(1, "a and b", "a@x.com");
        }
        r.write("c.ts", "let c = 1;\n");
        r.write("a.ts", "let a = 9;\n");
        r.commit(1, "a and c", "a@x.com");
        let h = GitHistory::open(r.path(), 90, MAX_COMMITS).unwrap().unwrap();
        // The first commit counts too: a, b and c started together.
        let pairs = h.coupling(2, 10);
        assert_eq!(pairs, vec![Coupling { a: "a.ts".into(), b: "b.ts".into(), shared: 5, degree: 100 }, Coupling { a: "a.ts".into(), b: "c.ts".into(), shared: 2, degree: 100 }]);
        assert_eq!(h.coupling(3, 10).len(), 1);
        assert_eq!(h.coupling(2, 1).len(), 1);
    }

    #[test]
    fn maps_edited_lines_back_to_head() {
        let head = "a\nb\nc\n";
        let work = "a\nNEW\nb\nc\n";
        assert_eq!(map_lines(head, work), vec![Some(0), None, Some(1), Some(2)]);
    }

    #[test]
    fn counts_file_and_function_churn() {
        let mut r = TempRepo::new();
        r.write("old.ts", "export function stale() {\n  return 1;\n}\n");
        r.commit(0, "old", "a@x.com");
        // 200 days later: outside a 90-day window.
        r.write("src/hot.ts", "function f() {\n  return 1;\n}\n\nfunction g() {\n  return 2;\n}\n");
        r.commit(200, "add hot", "a@x.com");
        for (i, who) in ["a@x.com", "b@x.com", "a@x.com"].iter().enumerate() {
            r.write("src/hot.ts", &format!("function f() {{\n  return {};\n}}\n\nfunction g() {{\n  return 2;\n}}\n", i + 10));
            r.commit(1, "edit f", who);
        }
        r.write("notes.md", "not code\n");
        r.commit(1, "notes", "a@x.com");

        let h = GitHistory::open(r.path(), 90, MAX_COMMITS).unwrap().unwrap();
        assert!(!h.shallow);
        assert_eq!(h.commits_scanned, 5, "commits in window");
        let hot = h.file_churn("src/hot.ts").unwrap();
        assert_eq!(hot.commits, 4);
        assert_eq!(hot.authors, 2);
        assert_eq!(hot.added, 7 + 3);
        assert_eq!(hot.deleted, 3);
        assert!(h.file_churn("old.ts").is_none(), "old commit is outside the window");
        assert!(h.file_churn("notes.md").is_none(), "not a source file");

        let blame = h.blame_lines("src/hot.ts").unwrap().unwrap();
        // f is lines 0..=2, edited by 3 commits after creation; only line 1 changed,
        // so f's lines carry 2 distinct commits: the creation and the last edit.
        assert_eq!(commits_in_range(&blame, None, 0, 2), 2);
        assert_eq!(commits_in_range(&blame, None, 4, 6), 1);
        let old = h.blame_lines("old.ts").unwrap().unwrap();
        assert_eq!(commits_in_range(&old, None, 0, 2), 0);
        assert!(h.blame_lines("missing.ts").unwrap().is_none());
        assert_eq!(h.head_blob("old.ts").unwrap(), b"export function stale() {\n  return 1;\n}\n");
    }

    #[test]
    fn subfolder_roots_and_no_repo() {
        let mut r = TempRepo::new();
        r.write("pkg/a/x.py", "x = 1\n");
        r.write("other/y.py", "y = 1\n");
        r.commit(0, "init", "a@x.com");
        let h = GitHistory::open(&r.path().join("pkg"), 90, MAX_COMMITS).unwrap().unwrap();
        assert!(h.file_churn("a/x.py").is_some());
        assert!(h.file_churn("other/y.py").is_none());
        assert!(h.blame_lines("a/x.py").unwrap().is_some());

        let plain = tempfile::tempdir().unwrap();
        assert!(GitHistory::open(plain.path(), 90, MAX_COMMITS).unwrap().is_none());
    }

    #[test]
    fn empty_repo_has_no_history() {
        let r = TempRepo::new();
        let h = GitHistory::open(r.path(), 90, MAX_COMMITS).unwrap().unwrap();
        assert!(h.head().is_none());
        assert_eq!(h.commits_scanned, 0);
    }
}
