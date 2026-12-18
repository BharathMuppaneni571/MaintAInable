//! Where to split a function: the block that holds the most of its
//! complexity, found from the syntax tree. No AI and nothing sent anywhere.

use serde::{Deserialize, Serialize};

use crate::report::Increment;

/// A loop, branch or `try` inside a function, as the walker saw it.
#[derive(Debug, Clone)]
pub struct Block {
    pub start_line: u32,
    pub end_line: u32,
    /// How deep the block itself sits (0 = directly in the function).
    pub nesting: u32,
    pub label: String,
}

/// A suggestion to move one block into a function of its own.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Split {
    /// 0-based, inclusive.
    pub start_line: u32,
    pub end_line: u32,
    /// What the block is: "for", "if", "catch" and so on.
    pub label: String,
    /// Complexity points inside the block now.
    pub moved: u32,
    /// About what the new function would score, once the block's own nesting is gone.
    pub extracted: u32,
    /// About what would stay in this function.
    pub left: u32,
}

/// Below these, a function is small enough to leave whole.
const MIN_COGNITIVE: u32 = 10;
const MIN_NESTING: u32 = 4;
/// A block shorter than this isn't worth a function of its own.
const MIN_LINES: u32 = 4;
/// A block that covers nearly all the function only moves the problem.
const MAX_SHARE: f64 = 0.85;

pub fn suggest(blocks: &[Block], increments: &[Increment], cognitive: u32, nesting: u32, fn_lines: u32) -> Option<Split> {
    if cognitive < MIN_COGNITIVE && nesting < MIN_NESTING {
        return None;
    }
    let mut best: Option<Split> = None;
    for b in blocks {
        let lines = b.end_line - b.start_line + 1;
        if lines < MIN_LINES || f64::from(lines) > MAX_SHARE * f64::from(fn_lines) {
            continue;
        }
        let inside: Vec<&Increment> = increments.iter().filter(|i| i.line >= b.start_line && i.line <= b.end_line).collect();
        let moved: u32 = inside.iter().map(|i| i.points).sum();
        if moved == 0 || moved >= cognitive {
            continue;
        }
        let extracted: u32 = inside.iter().map(|i| i.points - if i.nesting >= b.nesting { b.nesting } else { 0 }).sum();
        let candidate = Split { start_line: b.start_line, end_line: b.end_line, label: b.label.clone(), moved, extracted, left: cognitive - moved };
        // The most points moved wins; on a tie, the smaller block.
        let better = match &best {
            None => true,
            Some(s) => moved > s.moved || (moved == s.moved && lines < s.end_line - s.start_line + 1),
        };
        if better {
            best = Some(candidate);
        }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;

    fn inc(line: u32, points: u32, nesting: u32) -> Increment {
        Increment { line, points, reason: "if".into(), nesting }
    }

    #[test]
    fn picks_the_block_holding_most_of_the_complexity() {
        let blocks = [
            Block { start_line: 2, end_line: 30, nesting: 0, label: "for".into() },
            Block { start_line: 5, end_line: 20, nesting: 1, label: "if".into() },
            Block { start_line: 8, end_line: 9, nesting: 2, label: "if".into() },
        ];
        let incs = [inc(2, 1, 0), inc(5, 2, 1), inc(8, 3, 2), inc(12, 4, 3), inc(25, 2, 1)];
        // The outer loop covers too much of a 32-line function; the tiny block is too short.
        let s = suggest(&blocks, &incs, 12, 4, 32).unwrap();
        assert_eq!((s.start_line, s.end_line, s.label.as_str()), (5, 20, "if"));
        assert_eq!((s.moved, s.extracted, s.left), (9, 6, 3));
    }

    #[test]
    fn leaves_small_functions_alone() {
        let blocks = [Block { start_line: 1, end_line: 6, nesting: 0, label: "if".into() }];
        assert_eq!(suggest(&blocks, &[inc(1, 1, 0)], 3, 1, 20), None);
    }
}
