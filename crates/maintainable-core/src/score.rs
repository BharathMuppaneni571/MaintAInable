//! Risk scoring: complexity relative to the project, weighted by churn.
//!
//! Each metric becomes a 0..1 score that is half "how does this compare to the
//! rest of the project" (percentile) and half "how bad is it in absolute
//! terms" (value over a cap). Absolute terms keep a uniformly messy project
//! from looking healthy; percentiles keep a uniformly clean one from
//! flagging nothing.

use crate::report::{Band, Metrics};

pub const CAP_COGNITIVE: f64 = 30.0;
pub const CAP_CYCLOMATIC: f64 = 20.0;
pub const CAP_NESTING: f64 = 6.0;
pub const CAP_SLOC: f64 = 100.0;

/// Functions shorter than this don't shape the project's distribution.
pub const MIN_SLOC_FOR_DISTRIBUTION: u32 = 3;

/// Any function this tangled is at least "warm" whatever its peers look like.
pub const FLOOR_COGNITIVE: u32 = 25;
pub const FLOOR_NESTING: u32 = 5;
pub const FLOOR_RISK: u32 = 50;

/// Sorted values, for mid-rank percentiles.
#[derive(Debug, Default, Clone)]
pub struct Sorted(Vec<f64>);

impl Sorted {
    pub fn new(mut v: Vec<f64>) -> Self {
        v.sort_by(|a, b| a.total_cmp(b));
        Sorted(v)
    }

    pub fn len(&self) -> usize {
        self.0.len()
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// Mid-rank percentile of `x`: share of values below it plus half the
    /// share equal to it. 0 for an empty distribution.
    pub fn pct(&self, x: f64) -> f64 {
        let n = self.0.len();
        if n == 0 {
            return 0.0;
        }
        let below = self.0.partition_point(|v| *v < x);
        let upto = self.0.partition_point(|v| *v <= x);
        (below as f64 + 0.5 * (upto - below) as f64) / n as f64
    }
}

/// Complexity distribution of the whole project.
#[derive(Debug, Default, Clone)]
pub struct Distribution {
    pub cognitive: Sorted,
    pub cyclomatic: Sorted,
    pub nesting: Sorted,
    pub sloc: Sorted,
}

impl Distribution {
    pub fn from_metrics<'a>(all: impl IntoIterator<Item = &'a Metrics>) -> Self {
        let (mut cog, mut cyc, mut nest, mut sloc) = (vec![], vec![], vec![], vec![]);
        for m in all {
            if m.sloc < MIN_SLOC_FOR_DISTRIBUTION {
                continue;
            }
            cog.push(m.cognitive as f64);
            cyc.push(m.cyclomatic as f64);
            nest.push(m.nesting as f64);
            sloc.push(m.sloc as f64);
        }
        Distribution {
            cognitive: Sorted::new(cog),
            cyclomatic: Sorted::new(cyc),
            nesting: Sorted::new(nest),
            sloc: Sorted::new(sloc),
        }
    }

    pub fn len(&self) -> usize {
        self.cognitive.len()
    }
}

fn blend(pct: f64, value: f64, cap: f64) -> f64 {
    0.5 * pct + 0.5 * (value / cap).min(1.0)
}

/// Complexity score C in 0..1.
pub fn complexity(m: &Metrics, d: &Distribution) -> f64 {
    let cog = blend(d.cognitive.pct(m.cognitive as f64), m.cognitive as f64, CAP_COGNITIVE);
    let cyc = blend(d.cyclomatic.pct(m.cyclomatic as f64), m.cyclomatic as f64, CAP_CYCLOMATIC);
    let nest = blend(d.nesting.pct(m.nesting as f64), m.nesting as f64, CAP_NESTING);
    let sloc = blend(d.sloc.pct(m.sloc as f64), m.sloc as f64, CAP_SLOC);
    0.5 * cog + 0.25 * cyc + 0.15 * nest + 0.10 * sloc
}

/// Commits in the window at which churn counts as fully "busy" in absolute terms.
pub const CAP_CHURN: f64 = 10.0;

/// Churn heat H in 0.2..1. `churn_pct` is the percentile of this function's
/// commit count among all functions, or `None` when it has no commits in the
/// window. Like complexity, it blends the percentile with an absolute scale, so
/// in a young repo where every function has one commit, one commit isn't "busy".
pub fn heat(churn_pct: Option<f64>, commits: u32) -> f64 {
    match churn_pct {
        Some(p) => 0.2 + 0.8 * (0.5 * p + 0.5 * (commits as f64 / CAP_CHURN).min(1.0)),
        None => 0.2,
    }
}

/// Risk 0..100. Complexity leads and churn adjusts it: a weighted geometric
/// mean C^0.75 * H^0.25, so busy code that is simple stays cool and tangled
/// code that nobody touches still shows. Without git history, risk is C alone.
pub fn risk(m: &Metrics, c: f64, h: Option<f64>) -> u32 {
    let raw = match h {
        Some(h) => c.powf(0.75) * h.powf(0.25),
        None => c,
    };
    let mut r = (100.0 * raw).round().clamp(0.0, 100.0) as u32;
    if m.cognitive > FLOOR_COGNITIVE || m.nesting > FLOOR_NESTING {
        r = r.max(FLOOR_RISK);
    }
    r
}

/// Short reasons, worst first, for the hover and the dashboard.
pub fn reasons(m: &Metrics, d: &Distribution, churn: Option<(u32, f64)>) -> Vec<String> {
    let mut out: Vec<(f64, String)> = Vec::new();
    let top = |p: f64| {
        let share = ((1.0 - p) * 100.0).ceil().max(1.0) as u32;
        format!("top {share}% here")
    };
    let mut push = |p: f64, v: u32, cap: f64, label: &str, min: u32| {
        if v >= min && (p >= 0.8 || v as f64 >= cap * 0.5) {
            out.push((blend(p, v as f64, cap), format!("{label} {v} ({})", top(p))));
        }
    };
    push(d.cognitive.pct(m.cognitive as f64), m.cognitive, CAP_COGNITIVE, "Cognitive complexity", 5);
    push(d.nesting.pct(m.nesting as f64), m.nesting, CAP_NESTING, "Nesting depth", 3);
    push(d.cyclomatic.pct(m.cyclomatic as f64), m.cyclomatic, CAP_CYCLOMATIC, "Branches", 5);
    push(d.sloc.pct(m.sloc as f64), m.sloc, CAP_SLOC, "Length", 30);
    if m.params > 4 {
        out.push((0.4, format!("{} parameters", m.params)));
    }
    out.sort_by(|a, b| b.0.total_cmp(&a.0));
    let mut out: Vec<String> = out.into_iter().map(|(_, s)| s).collect();
    // Churn explains why the score is high, not what to fix, so it goes last.
    if let Some((commits, p)) = churn {
        if commits > 0 && p >= 0.7 {
            out.push(format!("Changed in {commits} commits recently ({})", top(p)));
        }
    }
    out
}

/// File risk: its worst function plus up to 10 points for how often the file changes.
pub fn file_risk(max_function_risk: u32, file_churn_pct: Option<f64>) -> u32 {
    let bump = (10.0 * file_churn_pct.unwrap_or(0.0)).round() as u32;
    (max_function_risk + bump).min(100)
}

/// SLOC-weighted mean of `(risk, sloc)` pairs.
pub fn weighted_mean(items: impl IntoIterator<Item = (u32, u32)>) -> u32 {
    let (mut num, mut den) = (0u64, 0u64);
    for (r, s) in items {
        let w = s.max(1) as u64;
        num += r as u64 * w;
        den += w;
    }
    if den == 0 { 0 } else { ((num as f64) / den as f64).round() as u32 }
}

/// Project health: 100 minus the SLOC-weighted mean risk of the riskiest 20%
/// of functions. A few bad hotspots move it; a long tail of tiny functions
/// can't hide them.
pub fn health(mut function_risks: Vec<(u32, u32)>) -> u32 {
    if function_risks.is_empty() {
        return 100;
    }
    function_risks.sort_by(|a, b| b.0.cmp(&a.0));
    let take = ((function_risks.len() as f64) * 0.2).ceil().max(1.0) as usize;
    100 - weighted_mean(function_risks.into_iter().take(take)).min(100)
}

pub fn band(risk: u32) -> Band {
    Band::of(risk)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn m(cog: u32, cyc: u32, nest: u32, sloc: u32) -> Metrics {
        Metrics { cognitive: cog, cyclomatic: cyc, nesting: nest, sloc, params: 1 }
    }

    #[test]
    fn mid_rank_percentiles() {
        let s = Sorted::new(vec![1.0, 2.0, 2.0, 3.0]);
        for (x, want) in [(0.0, 0.0), (1.0, 0.125), (2.0, 0.5), (3.0, 0.875), (9.0, 1.0)] {
            assert!((s.pct(x) - want).abs() < 1e-9, "pct({x})");
        }
        assert_eq!(Sorted::default().pct(5.0), 0.0);
    }

    #[test]
    fn short_functions_stay_out_of_the_distribution() {
        let all = [m(0, 1, 0, 1), m(0, 1, 0, 2), m(4, 3, 1, 10)];
        assert_eq!(Distribution::from_metrics(all.iter()).len(), 1);
    }

    #[test]
    fn risk_table() {
        // A project of 10 identical simple functions plus one tangled one.
        let mut all: Vec<Metrics> = (0..10).map(|_| m(2, 2, 1, 8)).collect();
        all.push(m(28, 15, 5, 90));
        let d = Distribution::from_metrics(all.iter());

        let simple = complexity(&all[0], &d);
        let tangled = complexity(&all[10], &d);
        assert!(simple < 0.3, "simple C = {simple}");
        assert!(tangled > 0.85, "tangled C = {tangled}");

        // (metrics, C, heat, expected risk)
        let cases: [(Metrics, f64, Option<f64>, u32); 6] = [
            (all[0], simple, None, (100.0 * simple).round() as u32),
            (all[10], tangled, None, (100.0 * tangled).round() as u32),
            (all[10], tangled, Some(heat(Some(1.0), 10)), (100.0 * tangled.powf(0.75)).round() as u32),
            // cold: C^0.75 * 0.2^0.25 still shows tangled code that nobody touches
            (all[10], tangled, Some(heat(None, 0)), (100.0 * tangled.powf(0.75) * 0.2f64.powf(0.25)).round() as u32),
            // floor: cognitive over 25 keeps it at least 50 even when cold
            (m(26, 1, 1, 3), 0.1, Some(0.2), 50),
            (m(1, 1, 6, 3), 0.1, None, 50),
        ];
        for (i, (metrics, c, h, want)) in cases.into_iter().enumerate() {
            assert_eq!(risk(&metrics, c, h), want, "case {i}");
        }
    }

    #[test]
    fn churn_raises_risk() {
        let c = 0.5;
        let metrics = m(10, 6, 2, 30);
        let cold = risk(&metrics, c, Some(heat(None, 0)));
        let hot = risk(&metrics, c, Some(heat(Some(0.95), 12)));
        assert!(cold < hot, "{cold} < {hot}");
        assert_eq!(cold, 40);
    }

    #[test]
    fn one_commit_on_a_trivial_function_stays_cool() {
        // A 3-line function in a young repo, where most functions have one commit.
        let h = heat(Some(0.7), 1);
        assert!((h - 0.52).abs() < 1e-9, "H = {h}");
        assert!(risk(&m(0, 1, 0, 3), 0.12, Some(h)) < 30);
    }

    #[test]
    fn file_and_folder_rollups() {
        assert_eq!(file_risk(70, Some(1.0)), 80);
        assert_eq!(file_risk(95, Some(1.0)), 100);
        assert_eq!(file_risk(40, None), 40);
        assert_eq!(weighted_mean([(80, 100), (20, 300)]), 35);
        assert_eq!(weighted_mean(std::iter::empty()), 0);
    }

    #[test]
    fn health_looks_at_the_worst_fifth() {
        assert_eq!(health(vec![]), 100);
        let mut risks: Vec<(u32, u32)> = (0..8).map(|_| (10, 10)).collect();
        risks.push((90, 50));
        risks.push((70, 50));
        // top 20% of 10 = 2 functions: (90*50 + 70*50)/100 = 80
        assert_eq!(health(risks), 20);
    }

    #[test]
    fn reasons_are_worst_first_and_quiet_for_simple_code() {
        let mut all: Vec<Metrics> = (0..20).map(|_| m(2, 2, 1, 8)).collect();
        all.push(m(28, 15, 5, 90));
        let d = Distribution::from_metrics(all.iter());
        assert!(reasons(&all[0], &d, None).is_empty());
        let r = reasons(&all[20], &d, Some((12, 0.97)));
        assert!(r[0].starts_with("Cognitive complexity 28"), "{r:?}");
        assert!(r.iter().any(|s| s.starts_with("Changed in 12 commits")), "{r:?}");
    }
}
