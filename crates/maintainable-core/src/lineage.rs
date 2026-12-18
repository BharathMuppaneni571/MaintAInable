//! Line lineage: when each line added in the history window was written,
//! and when it was changed or deleted again. The rewrite rate and code
//! half-life come from here.
//!
//! Changes are applied oldest first. A line keeps its birth while a diff
//! leaves it equal; a deleted or replaced line dies; an inserted line is
//! born. Lines that existed before the window have no birth and only stop
//! being tracked when they change. Blank lines and lines of one character
//! (a lone brace) are never counted, since rewriting them says nothing.

use std::collections::HashMap;

use crate::report::{HalfLife, RewriteRate};

/// A line counts as rewritten when it dies within this many days of being written.
pub const REWRITE_DAYS: u32 = 14;
const DAY: i64 = 86_400;
/// Fewer tracked lines than this give no half-life.
pub const MIN_LINES_HALF_LIFE: usize = 20;
/// Fewer lines old enough to judge than this give no rewrite rate.
pub const MIN_LINES_REWRITE: u32 = 10;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Life {
    /// Index into `Lineage::files`.
    pub file: u32,
    /// The commit that wrote the line, as an index into the history's commits.
    pub commit: u32,
    pub born: i64,
    pub died: Option<i64>,
}

#[derive(Debug, Default)]
pub struct Lineage {
    pub lives: Vec<Life>,
    /// File paths, by index.
    pub files: Vec<String>,
    /// Per file: its index and, for each line of its latest version, the life it belongs to.
    state: HashMap<String, (u32, Vec<Option<u32>>)>,
}

fn counts(line: &str) -> bool {
    line.trim().chars().count() > 1
}

impl Lineage {
    fn take(&mut self, rel: &str) -> (u32, Vec<Option<u32>>) {
        if let Some(s) = self.state.remove(rel) {
            return s;
        }
        let i = self.files.iter().position(|f| f == rel).unwrap_or_else(|| {
            self.files.push(rel.to_string());
            self.files.len() - 1
        }) as u32;
        (i, Vec::new())
    }

    fn kill(&mut self, life: Option<u32>, time: i64) {
        if let Some(l) = life {
            self.lives[l as usize].died.get_or_insert(time);
        }
    }

    fn born(&mut self, file: u32, line: &str, time: i64, commit: u32) -> Option<u32> {
        if !counts(line) {
            return None;
        }
        self.lives.push(Life { file, commit, born: time, died: None });
        Some(self.lives.len() as u32 - 1)
    }

    /// Apply one file's change in one commit. `None` means the file doesn't
    /// exist on that side. Returns the lines added and deleted.
    pub fn change(&mut self, rel: &str, old: Option<&str>, new: Option<&str>, time: i64, commit: u32) -> (u32, u32) {
        let (file, mut lines) = self.take(rel);
        let old = old.unwrap_or("");
        let diff = similar::TextDiff::from_lines(old, new.unwrap_or(""));
        if lines.len() != diff.old_slices().len() {
            // Lines from before the window, or a version we couldn't read.
            lines = vec![None; diff.old_slices().len()];
        }
        let new_lines = diff.new_slices();
        let mut next = Vec::with_capacity(new_lines.len());
        let (mut added, mut deleted) = (0u32, 0u32);
        for op in diff.ops() {
            let (o, n) = (op.old_range(), op.new_range());
            if let similar::DiffOp::Equal { .. } = op {
                next.extend_from_slice(&lines[o]);
                continue;
            }
            deleted += o.len() as u32;
            added += n.len() as u32;
            for i in o {
                self.kill(lines[i], time);
            }
            for i in n {
                let life = self.born(file, new_lines[i], time, commit);
                next.push(life);
            }
        }
        if new.is_some() {
            self.state.insert(rel.to_string(), (file, next));
        }
        (added, deleted)
    }

    /// A file moved without changing: its lines keep their births.
    pub fn rename(&mut self, from: &str, to: &str) {
        if let Some((file, lines)) = self.state.remove(from) {
            self.files[file as usize] = to.to_string();
            self.state.insert(to.to_string(), (file, lines));
        }
    }

    /// A version that couldn't be read: stop tracking the file's lines.
    pub fn forget(&mut self, rel: &str) {
        self.state.remove(rel);
    }

    pub fn file_index(&self, rel: &str) -> Option<u32> {
        self.files.iter().position(|f| f == rel).map(|i| i as u32)
    }
}

/// Share of lines written between `from` and `head` minus the rewrite
/// window that died within it. Lines younger than that can't be judged yet.
pub fn rewrite<'a>(lives: impl Iterator<Item = &'a Life>, from: i64, head: i64) -> Option<RewriteRate> {
    let window = REWRITE_DAYS as i64 * DAY;
    let (mut lines, mut rewritten) = (0u32, 0u32);
    for l in lives.filter(|l| l.born >= from && l.born <= head - window) {
        lines += 1;
        if l.died.is_some_and(|d| d - l.born <= window) {
            rewritten += 1;
        }
    }
    (lines >= MIN_LINES_REWRITE).then(|| RewriteRate {
        lines,
        rewritten,
        rate: (rewritten as f64 / lines as f64 * 1000.0).round() / 1000.0,
        days: REWRITE_DAYS,
    })
}

/// Median days a line lasts before it is changed or deleted (Kaplan-Meier,
/// so lines still alive at `head` count for as long as they were watched).
/// When fewer than half the lines have died, the median isn't reached and
/// `days` is the longest time any line was watched.
pub fn half_life<'a>(lives: impl Iterator<Item = &'a Life>, head: i64) -> Option<HalfLife> {
    let mut d: Vec<(i64, bool)> = lives.map(|l| (l.died.unwrap_or(head).max(l.born) - l.born, l.died.is_some())).collect();
    if d.len() < MIN_LINES_HALF_LIFE {
        return None;
    }
    d.sort_unstable();
    let total = d.len();
    let mut alive = 1.0f64;
    let mut i = 0;
    while i < total {
        let t = d[i].0;
        let at_risk = (total - i) as f64;
        let mut deaths = 0;
        while i < total && d[i].0 == t {
            deaths += d[i].1 as u32;
            i += 1;
        }
        alive *= 1.0 - deaths as f64 / at_risk;
        if alive <= 0.5 {
            return Some(HalfLife { days: (t as f64 / DAY as f64).round() as u32, reached: true, lines: total as u32 });
        }
    }
    let longest = d.last().map_or(0, |x| x.0);
    // Too little history to say anything about how long lines last.
    if longest < REWRITE_DAYS as i64 * DAY {
        return None;
    }
    Some(HalfLife { days: (longest / DAY) as u32, reached: false, lines: total as u32 })
}

#[cfg(test)]
mod tests {
    use super::*;

    const T0: i64 = 1_700_000_000;

    #[test]
    fn tracks_births_and_deaths() {
        let mut g = Lineage::default();
        assert_eq!(g.change("a.rs", None, Some("fn a() {\n    one();\n}\n"), T0, 0), (3, 0));
        // `one();` is born, `{` and `}` are too short to count.
        assert_eq!(g.lives.len(), 2);
        assert_eq!(g.change("a.rs", Some("fn a() {\n    one();\n}\n"), Some("fn a() {\n    two();\n}\n"), T0 + DAY, 1), (1, 1));
        assert_eq!(g.lives[1].died, Some(T0 + DAY));
        assert_eq!(g.lives[0].died, None);
        assert_eq!(g.lives[2].born, T0 + DAY);
        assert_eq!(g.lives[2].commit, 1);
        // A rename keeps births and the file follows, a delete ends every line.
        g.rename("a.rs", "b.rs");
        assert_eq!(g.file_index("b.rs"), Some(0));
        g.change("b.rs", Some("fn a() {\n    two();\n}\n"), None, T0 + 2 * DAY, 2);
        assert_eq!(g.lives[2].died, Some(T0 + 2 * DAY));
        assert_eq!(g.lives[0].died, Some(T0 + 2 * DAY));
    }

    #[test]
    fn older_lines_have_no_birth() {
        let mut g = Lineage::default();
        g.change("a.py", Some("x = 1\ny = 2\n"), Some("x = 1\ny = 3\n"), T0, 0);
        assert_eq!(g.lives.len(), 1);
        assert_eq!(g.lives[0].born, T0);
    }

    fn life(born_day: i64, died_day: Option<i64>) -> Life {
        Life { file: 0, commit: 0, born: T0 + born_day * DAY, died: died_day.map(|d| T0 + d * DAY) }
    }

    #[test]
    fn rewrite_rate_counts_lines_old_enough() {
        let head = T0 + 60 * DAY;
        let mut lives: Vec<Life> = (0..8).map(|_| life(0, None)).collect();
        lives.extend((0..2).map(|_| life(0, Some(3))));
        lives.push(life(0, Some(30))); // died after the window: not a rewrite
        lives.push(life(55, Some(56))); // too young to judge
        let r = rewrite(lives.iter(), T0, head).unwrap();
        assert_eq!((r.lines, r.rewritten), (11, 2));
        assert_eq!(r.rate, 0.182);
        assert!(rewrite(lives[..5].iter(), T0, head).is_none());
    }

    #[test]
    fn half_life_is_a_median() {
        let head = T0 + 100 * DAY;
        let lives: Vec<Life> = (0..20).map(|i| life(0, (i < 12).then_some(10 + i))).collect();
        let h = half_life(lives.iter(), head).unwrap();
        assert!(h.reached);
        assert_eq!(h.days, 19);
        let alive: Vec<Life> = (0..20).map(|_| life(40, None)).collect();
        let h = half_life(alive.iter(), head).unwrap();
        assert_eq!((h.reached, h.days), (false, 60));
        assert!(half_life(alive[..5].iter(), head).is_none());
    }
}
