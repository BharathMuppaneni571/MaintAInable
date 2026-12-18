//! One analysis run: find files, measure them (in parallel, with a cache),
//! read git history, score, and assemble the report.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use rayon::prelude::*;

use crate::cache::{self, Cache};
use crate::changes::{self, CurrentFile, RANK_MIN_FUNCTIONS};
use crate::churn::{self, GitHistory};
use crate::config::{Config, Preset, Rules};
use crate::extract::{self, FileExtract};
use crate::insights;
use crate::report::*;
use crate::score::{self, Distribution, Sorted};
use crate::walk::{self, SourceFile};

/// Syntax errors over this share of a file mean the numbers can't be trusted.
const MAX_ERROR_RATIO: f64 = 0.10;

#[derive(Debug, Clone, Default)]
pub struct Options {
    pub root: PathBuf,
    /// Overrides `window-days` from the config file.
    pub window_days: Option<u32>,
    pub no_git: bool,
    /// Worker threads; 0 lets rayon decide.
    pub threads: usize,
    pub cache_dir: Option<PathBuf>,
    /// Also judge new and changed code since this base (`Some(None)` = HEAD).
    pub changes: Option<Option<String>>,
    /// Overrides `preset` from the config file.
    pub preset: Option<Preset>,
}

/// Progress events, for a progress bar.
#[derive(Debug, Clone)]
pub enum Progress {
    Phase { name: &'static str },
    Files { done: usize, total: usize },
}

#[derive(Debug, thiserror::Error)]
#[error("analysis cancelled")]
pub struct Cancelled;

struct Measured {
    file: SourceFile,
    content: Vec<u8>,
    extract: FileExtract,
}

/// `YYYY-MM-DDTHH:MM:SSZ` for a Unix timestamp.
pub fn rfc3339(secs: i64) -> String {
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    // Civil-from-days (Howard Hinnant).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", rem / 3600, rem % 3600 / 60, rem % 60)
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Report ids: `path#qualifiedName#n`, where n counts earlier functions in
/// the same file with the same name. Stable while the code above doesn't
/// add a same-named function.
fn function_ids(rel: &str, ex: &FileExtract) -> Vec<String> {
    let mut seen: HashMap<&str, usize> = HashMap::new();
    ex.functions
        .iter()
        .map(|f| {
            let n = seen.entry(&f.qualified_name).or_default();
            let id = format!("{rel}#{}#{}", f.qualified_name, n);
            *n += 1;
            id
        })
        .collect()
}

pub fn analyze(opts: &Options, progress: &(dyn Fn(Progress) + Sync), cancel: &AtomicBool) -> anyhow::Result<Report> {
    let pool = rayon::ThreadPoolBuilder::new().num_threads(opts.threads).build()?;
    pool.install(|| run(opts, progress, cancel))
}

fn run(opts: &Options, progress: &(dyn Fn(Progress) + Sync), cancel: &AtomicBool) -> anyhow::Result<Report> {
    let root = opts.root.canonicalize().map_err(|e| anyhow::anyhow!("{}: {e}", opts.root.display()))?;
    let mut config = Config::load(&root)?;
    if let Some(w) = opts.window_days {
        config.window_days = w;
    }
    let rules = Rules::new(&config, opts.preset)?;
    let check = || if cancel.load(Ordering::Relaxed) { Err(Cancelled) } else { Ok(()) };

    progress(Progress::Phase { name: "finding files" });
    let walked = walk::walk(&root, &config)?;
    let mut skipped = walked.skipped;
    let mut errors = Vec::new();

    progress(Progress::Phase { name: "measuring" });
    let mut cache = match &opts.cache_dir {
        Some(dir) => Cache::open(dir),
        None => Cache::disabled(),
    };
    let settings = config.file_hash();
    let total = walked.files.len();
    let done = AtomicUsize::new(0);
    enum Outcome {
        Ok(Measured, String, bool),
        Skip(Skipped),
        Err(FileError),
    }
    let outcomes: Vec<Outcome> = walked
        .files
        .into_par_iter()
        .map(|file| -> Result<Outcome, Cancelled> {
            check()?;
            let n = done.fetch_add(1, Ordering::Relaxed) + 1;
            if n % 25 == 0 || n == total {
                progress(Progress::Files { done: n, total });
            }
            let content = match std::fs::read(&file.abs) {
                Ok(c) => c,
                Err(e) => return Ok(Outcome::Err(FileError { path: file.rel, message: e.to_string() })),
            };
            if let Some(reason) = walk::content_skip_reason(&content) {
                return Ok(Outcome::Skip(Skipped { path: file.rel, reason: reason.to_string() }));
            }
            let key = cache::key(file.lang.id, &settings, &content);
            if let Some(hit) = cache.get(&file.rel, &key) {
                let extract = hit.clone();
                return Ok(Outcome::Ok(Measured { file, content, extract }, key, true));
            }
            match extract::extract(file.lang, &content) {
                Ok(extract) if extract.error_ratio > MAX_ERROR_RATIO => Ok(Outcome::Skip(Skipped {
                    path: file.rel,
                    reason: format!("{}% of the file doesn't parse", (extract.error_ratio * 100.0).round()),
                })),
                Ok(extract) => Ok(Outcome::Ok(Measured { file, content, extract }, key, false)),
                Err(e) => Ok(Outcome::Err(FileError { path: file.rel, message: e.to_string() })),
            }
        })
        .collect::<Result<_, Cancelled>>()?;
    let mut measured = Vec::with_capacity(outcomes.len());
    for o in outcomes {
        match o {
            Outcome::Ok(m, key, hit) => {
                if hit {
                    cache.hits += 1;
                }
                cache.put(m.file.rel.clone(), key, m.extract.clone());
                measured.push(m);
            }
            Outcome::Skip(s) => skipped.push(s),
            Outcome::Err(e) => errors.push(e),
        }
    }
    measured.sort_by(|a, b| a.file.rel.cmp(&b.file.rel));
    skipped.sort_by(|a, b| a.path.cmp(&b.path));
    if let Err(e) = cache.save() {
        errors.push(FileError { path: String::new(), message: format!("couldn't save the cache: {e}") });
    }
    check()?;

    // Git history.
    let git = if opts.no_git {
        None
    } else {
        progress(Progress::Phase { name: "reading git history" });
        match GitHistory::open(&root, config.window_days, churn::MAX_COMMITS) {
            Ok(g) => g,
            Err(e) => {
                errors.push(FileError { path: String::new(), message: format!("couldn't read git history: {e}") });
                None
            }
        }
    };
    let git = git.filter(|g| g.head().is_some() || opts.changes.is_some());
    check()?;

    // Function churn: blame for the most-changed files, file churn as an
    // estimate past that, none for files that didn't change in the window.
    progress(Progress::Phase { name: "reading blame" });
    let blamed: HashMap<&str, usize> = git
        .as_ref()
        .map(|g| g.files_by_churn().into_iter().take(config.blame_limit).enumerate().map(|(i, p)| (p, i)).collect())
        .unwrap_or_default();
    // Each file's churn per function, and its blame when there is one.
    type Blame = (Vec<Option<u32>>, Option<Vec<Option<usize>>>);
    let churned: Vec<(Vec<Option<FunctionChurn>>, Option<Blame>)> = measured
        .par_iter()
        .map(|m| -> Result<(Vec<Option<FunctionChurn>>, Option<Blame>), Cancelled> {
            check()?;
            let n = m.extract.functions.len();
            let Some(g) = &git else { return Ok((vec![None; n], None)) };
            let Some(fc) = g.file_churn(&m.file.rel) else {
                return Ok((vec![Some(FunctionChurn { commits: 0, estimated: false }); n], None));
            };
            if blamed.contains_key(m.file.rel.as_str()) {
                if let Ok(Some(blame)) = g.blame_lines(&m.file.rel) {
                    let head = g.head_blob(&m.file.rel);
                    let map = match &head {
                        Some(h) if h.as_slice() != m.content.as_slice() => Some(churn::map_lines(
                            &String::from_utf8_lossy(h),
                            &String::from_utf8_lossy(&m.content),
                        )),
                        _ => None,
                    };
                    let churn = m
                        .extract
                        .functions
                        .iter()
                        .map(|f| {
                            let commits = churn::commits_in_range(&blame, map.as_deref(), f.range.start_line, f.range.end_line);
                            Some(FunctionChurn { commits, estimated: false })
                        })
                        .collect();
                    return Ok((churn, Some((blame, map))));
                }
            }
            Ok((vec![Some(FunctionChurn { commits: fc.commits, estimated: true }); n], None))
        })
        .collect::<Result<_, Cancelled>>()?;
    let (function_churn, blames): (Vec<_>, Vec<_>) = churned.into_iter().unzip();
    check()?;

    progress(Progress::Phase { name: "scoring" });
    let dist = Distribution::from_metrics(measured.iter().flat_map(|m| m.extract.functions.iter().map(|f| &f.metrics)));
    let churn_dist = Sorted::new(
        measured
            .iter()
            .zip(&function_churn)
            .flat_map(|(m, fc)| m.extract.functions.iter().zip(fc))
            .filter(|(f, _)| f.metrics.sloc >= score::MIN_SLOC_FOR_DISTRIBUTION)
            .map(|(_, c)| c.as_ref().map_or(0.0, |c| c.commits as f64))
            .collect(),
    );
    let file_churn_dist = Sorted::new(
        measured
            .iter()
            .map(|m| git.as_ref().and_then(|g| g.file_churn(&m.file.rel)).map_or(0.0, |c| c.commits as f64))
            .collect(),
    );

    let mut files = Vec::with_capacity(measured.len());
    let mut all_ids = Vec::with_capacity(measured.len());
    let mut all_cpct = Vec::with_capacity(measured.len());
    let mut complexities: Vec<f64> = Vec::new();
    for m in &measured {
        for f in &m.extract.functions {
            complexities.push(score::complexity(&f.metrics, &dist));
        }
    }
    let complexity_dist = Sorted::new(complexities.clone());
    let rank_ok = dist.len() >= RANK_MIN_FUNCTIONS;
    let mut ci = 0;
    for (m, fchurn) in measured.iter().zip(&function_churn) {
        let ids = function_ids(&m.file.rel, &m.extract);
        let file_churn = git.as_ref().and_then(|g| g.file_churn(&m.file.rel));
        let mut functions = Vec::with_capacity(m.extract.functions.len());
        let mut cpct = Vec::with_capacity(m.extract.functions.len());
        for ((f, id), fc) in m.extract.functions.iter().zip(&ids).zip(fchurn) {
            let c = complexities[ci];
            ci += 1;
            cpct.push(rank_ok.then(|| complexity_dist.pct(c)));
            let churn_pct = fc.as_ref().filter(|c| c.commits > 0).map(|c| churn_dist.pct(c.commits as f64));
            let h = git.as_ref().map(|_| score::heat(churn_pct, fc.as_ref().map_or(0, |c| c.commits)));
            let risk = score::risk(&f.metrics, c, h);
            functions.push(FunctionReport {
                id: id.clone(),
                name: f.name.clone(),
                qualified_name: f.qualified_name.clone(),
                range: f.range,
                metrics: f.metrics,
                churn: fc.clone(),
                risk,
                band: Band::of(risk),
                complexity: (c * 1000.0).round() / 1000.0,
                reasons: score::reasons(&f.metrics, &dist, fc.as_ref().map(|c| (c.commits, churn_pct.unwrap_or(0.0)))),
                increments: f.increments.clone(),
                ignored: crate::checks::ignore_reason(&m.content, f.range.start_line),
                reading_seconds: insights::reading_seconds(f),
                knowledge: None,
                split: f.split.clone(),
            });
        }
        let max_risk = functions.iter().map(|f| f.risk).max().unwrap_or(0);
        let fpct = file_churn.as_ref().filter(|c| c.commits > 0).map(|c| file_churn_dist.pct(c.commits as f64));
        let risk = score::file_risk(max_risk, fpct);
        files.push(FileReport {
            path: m.file.rel.clone(),
            lang: m.extract.lang.clone(),
            sloc: m.extract.sloc,
            risk,
            band: Band::of(risk),
            churn: file_churn,
            functions,
        });
        all_ids.push(ids);
        all_cpct.push(cpct);
    }

    // Folders: every ancestor directory of a file.
    let mut folder_items: BTreeMap<String, Vec<(u32, u32)>> = BTreeMap::new();
    for f in &files {
        let mut dir = f.path.as_str();
        while let Some(i) = dir.rfind('/') {
            dir = &dir[..i];
            folder_items.entry(dir.to_string()).or_default().push((f.risk, f.sloc));
        }
    }
    let folders = folder_items
        .into_iter()
        .map(|(path, items)| FolderReport {
            risk: score::weighted_mean(items.iter().copied()),
            sloc: items.iter().map(|i| i.1).sum(),
            files: items.len() as u32,
            path,
        })
        .collect();

    let mut summary = Summary { files: files.len() as u32, skipped: skipped.len() as u32, ..Default::default() };
    let mut risks = Vec::new();
    for f in &files {
        summary.sloc += f.sloc;
        for func in &f.functions {
            summary.functions += 1;
            risks.push((func.risk, func.metrics.sloc));
            match func.band {
                Band::Cool => summary.bands.cool += 1,
                Band::Warm => summary.bands.warm += 1,
                Band::Hot => summary.bands.hot += 1,
                Band::Critical => summary.bands.critical += 1,
            }
        }
    }
    summary.hot = summary.bands.hot;
    summary.critical = summary.bands.critical;
    summary.health = score::health(risks);

    let computed = match (&opts.changes, &git) {
        (Some(base), Some(g)) => {
            progress(Progress::Phase { name: "checking changes" });
            let current: Vec<CurrentFile> = measured
                .iter()
                .zip(&all_ids)
                .zip(&all_cpct)
                .map(|((m, ids), cpct)| CurrentFile {
                    rel: &m.file.rel,
                    lang: m.file.lang,
                    content: &m.content,
                    extract: &m.extract,
                    ids,
                    complexity_pct: cpct,
                    preset: rules.for_file(&m.file.rel).preset,
                })
                .collect();
            Some(changes::compute(g, base.as_deref(), &current)?)
        }
        // Without git there is nothing to compare with. The report says so in
        // `git.note`; commands that need changes check for them.
        _ => None,
    };
    let (changes, drifted, changed_files) = match computed {
        Some(c) => (Some(c.changes), c.drifted, c.changed_files),
        None => (None, Vec::new(), Vec::new()),
    };

    // The extra checks: security, imports, comments, dead code, tests, dependencies.
    progress(Progress::Phase { name: "running checks" });
    let check_files: Vec<crate::checks::File> = measured
        .iter()
        .zip(&all_ids)
        .map(|(m, ids)| crate::checks::File {
            rel: &m.file.rel,
            lang: m.file.lang.id,
            content: &m.content,
            functions: &m.extract.functions,
            ids,
            settings: rules.for_file(&m.file.rel),
        })
        .collect();
    let base = match (&opts.changes, &git) {
        (Some(b), Some(g)) => g.resolve_base(b.as_deref()).ok().flatten(),
        _ => None,
    };
    let issues = crate::checks::run(&crate::checks::Input {
        root: &root,
        files: &check_files,
        changed: changes.as_ref().map(|c| c.functions.as_slice()),
        git: git.as_ref().map(|g| (g, base)),
    });
    check()?;

    let git_info = match &git {
        Some(g) => GitInfo {
            available: true,
            head: g.head().map(GitHistory::short_id),
            window_days: config.window_days,
            commits_scanned: g.commits_scanned,
            shallow: g.shallow,
            function_churn: if blamed.is_empty() { "none".into() } else { "blame".into() },
            note: if g.shallow {
                Some("This is a shallow clone, so older history is missing and churn may be low.".into())
            } else if g.commits_scanned as usize >= churn::MAX_COMMITS {
                Some(format!("Read the newest {} commits only.", churn::MAX_COMMITS))
            } else {
                None
            },
        },
        None => GitInfo {
            available: false,
            window_days: config.window_days,
            function_churn: "none".into(),
            note: Some(if opts.no_git { "Git history was turned off." } else { "Not a git repository, so risk is complexity only." }.into()),
            ..Default::default()
        },
    };

    // Files that keep changing together, among the ones still here.
    let mut coupling = match &git {
        Some(g) => {
            let here: std::collections::HashSet<&str> = files.iter().map(|f| f.path.as_str()).collect();
            g.coupling(COUPLING_MIN_SHARED, usize::MAX)
                .into_iter()
                .filter(|c| here.contains(c.a.as_str()) && here.contains(c.b.as_str()))
                .take(COUPLING_LIMIT)
                .collect()
        }
        None => Vec::new(),
    };

    let insights = match &git {
        Some(g) if g.head().is_some() => {
            progress(Progress::Phase { name: "measuring outcomes" });
            let texts: Vec<(&str, std::borrow::Cow<str>)> = measured.iter().map(|m| (m.file.rel.as_str(), String::from_utf8_lossy(&m.content))).collect();
            let text_of: HashMap<&str, &str> = texts.iter().map(|(r, t)| (*r, t.as_ref())).collect();
            let hidden_coupling = insights::mark_hidden(&mut coupling, &text_of);
            let blamed: Vec<insights::Blamed> = measured
                .iter()
                .zip(&blames)
                .filter_map(|(m, b)| b.as_ref().map(|(blame, map)| insights::Blamed { rel: &m.file.rel, blame, map: map.as_deref() }))
                .collect();
            let assisted = insights::assisted(g, &files, &blamed, &issues, |rel| changes::Limits::of(rules.for_file(rel).preset));
            let contents: HashMap<&str, &[u8]> = measured.iter().map(|m| (m.file.rel.as_str(), m.content.as_slice())).collect();
            let knowledge = insights::knowledge(g, &mut files, &contents);
            let pairs: Vec<(&str, &str)> = texts.iter().map(|(r, t)| (*r, t.as_ref())).collect();
            Some(Insights {
                rewrite: g.rewrite_rate(|_| true),
                half_life: g.half_life(|_| true),
                assisted: Some(assisted),
                drifted,
                hidden_coupling,
                tests: changes.as_ref().and_then(|c| insights::tests(c, &pairs, &changed_files)),
                cost: insights::cost(&files),
                review: changes.as_ref().and_then(insights::review),
                knowledge,
            })
        }
        _ => None,
    };
    check()?;

    Ok(Report {
        schema: SCHEMA,
        maintainable_version: crate::VERSION.to_string(),
        root: root.to_string_lossy().into_owned(),
        generated_at: rfc3339(now()),
        git: git_info,
        summary,
        folders,
        files,
        skipped,
        errors,
        changes,
        issues,
        preset: rules.for_file("").preset,
        coupling,
        insights,
    })
}

/// Pairs must share at least this many commits to count as coupled.
const COUPLING_MIN_SHARED: u32 = 3;
/// At most this many coupled pairs go in the report.
const COUPLING_LIMIT: usize = 50;

/// Analyze one file on its own, scored against a previous project report's
/// distribution when one is given (so editor feedback matches the dashboard).
pub fn analyze_file(path: &Path, project: Option<&Report>) -> anyhow::Result<FileReport> {
    let spec = crate::lang::for_path(path).ok_or_else(|| anyhow::anyhow!("{}: not a supported language", path.display()))?;
    let content = std::fs::read(path).map_err(|e| anyhow::anyhow!("{}: {e}", path.display()))?;
    let ex = extract::extract(spec, &content)?;
    let rel = match project {
        Some(r) => walk::rel_path(Path::new(&r.root), &path.canonicalize()?),
        None => path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
    };
    let previous = project.and_then(|r| r.files.iter().find(|f| f.path == rel));
    let dist = match project {
        Some(r) => Distribution::from_metrics(r.files.iter().flat_map(|f| f.functions.iter().map(|f| &f.metrics))),
        None => Distribution::from_metrics(ex.functions.iter().map(|f| &f.metrics)),
    };
    let ids = function_ids(&rel, &ex);
    let functions: Vec<FunctionReport> = ex
        .functions
        .iter()
        .zip(ids)
        .map(|(f, id)| {
            let c = score::complexity(&f.metrics, &dist);
            // Keep the churn and knowledge the project run found for the same function.
            let earlier = previous.and_then(|p| p.functions.iter().find(|pf| pf.id == id));
            let churn = earlier.and_then(|pf| pf.churn.clone());
            let risk = score::risk(&f.metrics, c, None);
            FunctionReport {
                id: id.clone(),
                name: f.name.clone(),
                qualified_name: f.qualified_name.clone(),
                range: f.range,
                metrics: f.metrics,
                churn,
                risk,
                band: Band::of(risk),
                complexity: (c * 1000.0).round() / 1000.0,
                reasons: score::reasons(&f.metrics, &dist, None),
                increments: f.increments.clone(),
                ignored: crate::checks::ignore_reason(&content, f.range.start_line),
                reading_seconds: insights::reading_seconds(f),
                knowledge: earlier.and_then(|pf| pf.knowledge.clone()),
                split: f.split.clone(),
            }
        })
        .collect();
    let risk = functions.iter().map(|f| f.risk).max().unwrap_or(0);
    Ok(FileReport {
        path: rel,
        lang: ex.lang,
        sloc: ex.sloc,
        risk,
        band: Band::of(risk),
        churn: previous.and_then(|p| p.churn.clone()),
        functions,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_dates() {
        assert_eq!(rfc3339(0), "1970-01-01T00:00:00Z");
        assert_eq!(rfc3339(1_767_225_600), "2026-01-01T00:00:00Z");
        assert_eq!(rfc3339(951_782_400 + 3661), "2000-02-29T01:01:01Z");
    }
}
