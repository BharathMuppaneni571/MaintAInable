//! `maintainable`: the command-line front end of MaintAInable.
//!
//! Exit codes: 0 ok, 1 analysis error, 2 bad arguments, 3 `check` failed.

use std::io::{IsTerminal, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use clap::{Parser, Subcommand, ValueEnum};

mod hook;
mod markdown;
use maintainable_core::analyze::{self, Options, Progress};
use maintainable_core::config::Preset;
use maintainable_core::report::{Band, ChangeStatus, Issue, Report, Severity, Verdict};

#[derive(Parser)]
#[command(name = "maintainable", version, about = "Find code that will be hard to maintain, and check new code before it lands.")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Clone, Copy, ValueEnum, PartialEq)]
enum ProgressMode {
    /// A status line when stderr is a terminal, nothing otherwise.
    Auto,
    /// One JSON object per line on stderr (for editors).
    Json,
    None,
}

#[derive(clap::Args, Clone)]
struct Common {
    /// Days of git history that count as recent changes (default 90, or the config file).
    #[arg(long)]
    window: Option<u32>,
    /// Ignore git history; score complexity only.
    #[arg(long)]
    no_git: bool,
    /// Worker threads (default: one per core).
    #[arg(long, default_value_t = 0)]
    threads: usize,
    /// Keep a cache here so repeat runs only re-read changed files.
    #[arg(long)]
    cache_dir: Option<PathBuf>,
    #[arg(long, value_enum, default_value_t = ProgressMode::Auto)]
    progress: ProgressMode,
    /// How strict the verdicts are (default: the config file, or balanced).
    #[arg(long, value_enum)]
    preset: Option<PresetArg>,
}

#[derive(Clone, Copy, ValueEnum)]
enum PresetArg {
    Relaxed,
    Balanced,
    Strict,
}

impl From<PresetArg> for Preset {
    fn from(p: PresetArg) -> Preset {
        match p {
            PresetArg::Relaxed => Preset::Relaxed,
            PresetArg::Balanced => Preset::Balanced,
            PresetArg::Strict => Preset::Strict,
        }
    }
}

#[derive(Subcommand)]
enum HookAction {
    Install {
        #[arg(default_value = ".")]
        path: PathBuf,
        /// Also stop commits with Review verdicts.
        #[arg(long)]
        strict: bool,
    },
    Uninstall {
        #[arg(default_value = ".")]
        path: PathBuf,
    },
}

#[derive(Subcommand)]
enum Command {
    /// Score every function in a project.
    Analyze {
        #[arg(default_value = ".")]
        path: PathBuf,
        /// Write the full report as JSON to this file (`-` for stdout).
        #[arg(long)]
        json: Option<PathBuf>,
        /// How many of the riskiest functions to list.
        #[arg(long, default_value_t = 10)]
        top: usize,
        /// Also give a verdict on new and changed code (against HEAD, or --base).
        #[arg(long)]
        changes: bool,
        /// Compare changes against the merge base with this branch or commit.
        #[arg(long)]
        base: Option<String>,
        /// List functions that pass too.
        #[arg(long)]
        all: bool,
        #[command(flatten)]
        common: Common,
    },
    /// Score one file.
    File {
        file: PathBuf,
        /// A project report to rank against, so scores match the project view.
        #[arg(long)]
        report: Option<PathBuf>,
        #[arg(long)]
        json: Option<PathBuf>,
    },
    /// Verdicts for new and changed functions: Pass, Review or Refactor.
    Changes {
        #[arg(default_value = ".")]
        path: PathBuf,
        #[arg(long)]
        base: Option<String>,
        #[arg(long)]
        json: Option<PathBuf>,
        /// Write the verdicts as Markdown to this file (`-` for stdout), for a pull request comment.
        #[arg(long)]
        markdown: Option<PathBuf>,
        /// List functions that pass too.
        #[arg(long)]
        all: bool,
        #[command(flatten)]
        common: Common,
    },
    /// How one function's measures moved across the commits that changed its file, as JSON.
    History {
        #[arg(default_value = ".")]
        path: PathBuf,
        /// The function's id from a report: `path#qualifiedName#n`.
        #[arg(long)]
        id: String,
        /// Most commits to list.
        #[arg(long, default_value_t = 12)]
        points: usize,
    },
    /// Install or remove a git pre-commit check that stops commits adding code that needs a refactor.
    Hook {
        #[command(subcommand)]
        action: HookAction,
    },
    /// For CI: fail (exit 3) when new code needs a refactor, or health drops below a baseline.
    Check {
        #[arg(default_value = ".")]
        path: PathBuf,
        #[arg(long)]
        base: Option<String>,
        /// A previous report; fail if project health is now lower.
        #[arg(long)]
        baseline: Option<PathBuf>,
        /// Also fail on Review verdicts and on warnings from the extra checks in changed files.
        #[arg(long)]
        strict: bool,
        #[command(flatten)]
        common: Common,
    },
}

struct Style {
    on: bool,
}

impl Style {
    fn stdout() -> Style {
        Style { on: std::io::stdout().is_terminal() && std::env::var_os("NO_COLOR").is_none() }
    }
    fn paint(&self, code: &str, s: &str) -> String {
        if self.on { format!("\x1b[{code}m{s}\x1b[0m") } else { s.to_string() }
    }
    fn bold(&self, s: &str) -> String {
        self.paint("1", s)
    }
    fn dim(&self, s: &str) -> String {
        self.paint("2", s)
    }
    fn band(&self, b: Band, s: &str) -> String {
        let code = match b {
            Band::Cool => "36",
            Band::Warm => "33",
            Band::Hot => "38;5;208",
            Band::Critical => "31",
        };
        self.paint(code, s)
    }
    fn verdict(&self, v: Verdict) -> String {
        match v {
            Verdict::Pass => self.paint("32", "Pass    "),
            Verdict::Review => self.paint("33", "Review  "),
            Verdict::Refactor => self.paint("31", "Refactor"),
        }
    }
}

fn progress_sink(mode: ProgressMode) -> Box<dyn Fn(Progress) + Sync> {
    let tty = std::io::stderr().is_terminal();
    match mode {
        ProgressMode::Json => Box::new(|p| {
            let line = match p {
                Progress::Phase { name } => serde_json::json!({ "type": "phase", "name": name }),
                Progress::Files { done, total } => serde_json::json!({ "type": "files", "done": done, "total": total }),
            };
            let mut err = std::io::stderr().lock();
            let _ = writeln!(err, "{line}");
        }),
        ProgressMode::Auto if tty => Box::new(|p| {
            let text = match p {
                Progress::Phase { name } => name.to_string(),
                Progress::Files { done, total } => format!("measuring {done}/{total} files"),
            };
            let mut err = std::io::stderr().lock();
            let _ = write!(err, "\r\x1b[2K{text}");
        }),
        _ => Box::new(|_| {}),
    }
}

fn clear_progress(mode: ProgressMode) {
    if mode == ProgressMode::Auto && std::io::stderr().is_terminal() {
        eprint!("\r\x1b[2K");
    }
}

fn cancel_flag() -> Arc<AtomicBool> {
    Arc::new(AtomicBool::new(false))
}

/// `changes` and `check` compare with git; say so plainly outside a repository.
fn need_changes(report: &Report) -> anyhow::Result<()> {
    if report.changes.is_none() {
        anyhow::bail!("checking changes needs a git repository");
    }
    Ok(())
}

fn run_analysis(path: &Path, common: &Common, changes: Option<Option<String>>) -> anyhow::Result<Report> {
    let opts = Options {
        root: path.to_path_buf(),
        window_days: common.window,
        no_git: common.no_git,
        threads: common.threads,
        cache_dir: common.cache_dir.clone(),
        changes,
        preset: common.preset.map(Preset::from),
    };
    let cancel = cancel_flag();
    let sink = progress_sink(common.progress);
    let result = analyze::analyze(&opts, &*sink, &cancel);
    clear_progress(common.progress);
    if cancel.load(Ordering::Relaxed) {
        anyhow::bail!("cancelled");
    }
    result
}

/// Splits a report id, `path#qualifiedName#n`, into its parts.
fn parse_id(id: &str) -> anyhow::Result<(&str, &str, usize)> {
    let bad = || anyhow::anyhow!("{id:?} isn't a function id like src/a.ts#name#0");
    let (rest, n) = id.rsplit_once('#').ok_or_else(bad)?;
    let (rel, qualified) = rest.split_once('#').ok_or_else(bad)?;
    Ok((rel, qualified, n.parse().map_err(|_| bad())?))
}

fn write_json<T: serde::Serialize>(target: &Path, value: &T) -> anyhow::Result<()> {
    if target == Path::new("-") {
        let mut out = std::io::stdout().lock();
        serde_json::to_writer(&mut out, value)?;
        writeln!(out)?;
    } else {
        let tmp = target.with_extension("tmp");
        std::fs::write(&tmp, serde_json::to_vec(value)?)?;
        std::fs::rename(&tmp, target)?;
    }
    Ok(())
}

fn write_text(target: &Path, text: &str) -> anyhow::Result<()> {
    if target == Path::new("-") {
        std::io::stdout().lock().write_all(text.as_bytes())?;
    } else {
        std::fs::write(target, text)?;
    }
    Ok(())
}

fn plural(n: u32, one: &str, many: &str) -> String {
    format!("{n} {}", if n == 1 { one } else { many })
}

fn print_summary(r: &Report, top: usize, s: &Style) {
    let sum = &r.summary;
    let health_band = Band::of(100 - sum.health.min(100));
    println!(
        "{}  {}",
        s.bold(&format!("Health {}", s.band(health_band, &sum.health.to_string()))),
        s.dim(&format!(
            "{} · {} · {} lines",
            plural(sum.files, "file", "files"),
            plural(sum.functions, "function", "functions"),
            sum.sloc
        ))
    );
    println!(
        "{}  {}  {}  {}",
        s.band(Band::Critical, &format!("{} critical", sum.bands.critical)),
        s.band(Band::Hot, &format!("{} hot", sum.bands.hot)),
        s.band(Band::Warm, &format!("{} warm", sum.bands.warm)),
        s.band(Band::Cool, &format!("{} cool", sum.bands.cool)),
    );
    if let Some(note) = &r.git.note {
        println!("{}", s.dim(note));
    }
    let mut all: Vec<_> = r.files.iter().flat_map(|f| f.functions.iter().map(move |func| (f, func))).collect();
    all.sort_by(|a, b| b.1.risk.cmp(&a.1.risk).then(a.1.id.cmp(&b.1.id)));
    let shown: Vec<_> = all.into_iter().filter(|(_, f)| f.risk >= 30).take(top).collect();
    if !shown.is_empty() {
        println!("\n{}", s.bold("Riskiest functions"));
        for (file, f) in shown {
            println!(
                "  {}  {}  {}",
                s.band(f.band, &format!("{:>3}", f.risk)),
                f.qualified_name,
                s.dim(&format!("{}:{}", file.path, f.range.start_line + 1))
            );
            if let Some(reason) = f.reasons.first() {
                println!("       {}", s.dim(reason));
            }
        }
    }
    if !r.skipped.is_empty() {
        println!("\n{}", s.dim(&format!("Skipped {}", plural(r.skipped.len() as u32, "file", "files"))));
    }
    for e in &r.errors {
        eprintln!("warning: {}{}", if e.path.is_empty() { String::new() } else { format!("{}: ", e.path) }, e.message);
    }
}

/// Issues in files with new or changed code, plus new dependencies: what a
/// change brought in, not what the project already had.
pub(crate) fn change_issues(r: &Report) -> Vec<&Issue> {
    let Some(c) = &r.changes else { return r.issues.iter().collect() };
    let touched: std::collections::HashSet<&str> = c.functions.iter().map(|f| f.path.as_str()).collect();
    r.issues
        .iter()
        .filter(|i| touched.contains(i.path.as_str()) || i.kind == maintainable_core::report::IssueKind::Dependencies)
        .collect()
}

fn print_issues(issues: &[&Issue], s: &Style, limit: usize) {
    if issues.is_empty() {
        return;
    }
    let warnings = issues.iter().filter(|i| i.severity == Severity::Warning).count() as u32;
    println!(
        "\n{}  {}",
        s.bold("Other checks"),
        s.dim(&format!("{}, {}", plural(warnings, "warning", "warnings"), plural(issues.len() as u32 - warnings, "note", "notes")))
    );
    let mut sorted: Vec<&&Issue> = issues.iter().collect();
    sorted.sort_by_key(|i| (i.severity, i.path.as_str(), i.line));
    for i in sorted.iter().take(limit) {
        let tag = match i.severity {
            Severity::Warning => s.paint("33", &format!("{:<15}", i.kind.label())),
            Severity::Info => s.dim(&format!("{:<15}", i.kind.label())),
        };
        println!("  {tag}  {}  {}", i.message, s.dim(&format!("{}:{}", i.path, i.line + 1)));
    }
    if issues.len() > limit {
        println!("  {}", s.dim(&format!("{} more in the JSON report", issues.len() - limit)));
    }
}

fn print_changes(r: &Report, s: &Style, all: bool) {
    let Some(c) = &r.changes else { return };
    let base = match &c.base_commit {
        Some(id) => format!("{} ({id})", c.base),
        None => c.base.clone(),
    };
    println!("{} {}", s.bold("Changes since"), base);
    if c.functions.is_empty() {
        println!("  {}", s.dim("No new or changed functions."));
        return;
    }
    println!(
        "  {} to refactor, {} to review, {} pass, in {}",
        c.summary.refactor,
        c.summary.review,
        c.summary.pass,
        plural(c.summary.files, "file", "files")
    );
    for f in c.functions.iter().filter(|f| all || f.verdict != Verdict::Pass) {
        let status = match f.status {
            ChangeStatus::New => "new",
            ChangeStatus::Changed => "changed",
        };
        println!(
            "  {}  {}  {}",
            s.verdict(f.verdict),
            f.qualified_name,
            s.dim(&format!("{}:{} · {status}", f.path, f.range.start_line + 1))
        );
        for reason in &f.reasons {
            println!("            {}", s.dim(reason));
        }
    }
    if !all && c.summary.pass > 0 {
        println!("  {}", s.dim(&format!("{} pass (use --all to list them)", plural(c.summary.pass, "function", "functions"))));
    }
}

fn main() -> ExitCode {
    // Exit quietly when output is piped into something that stops reading
    // (`maintainable analyze | head`), like other command-line tools.
    #[cfg(unix)]
    unsafe {
        libc::signal(libc::SIGPIPE, libc::SIG_DFL);
    }
    let cli = Cli::parse();
    match real_main(cli) {
        Ok(code) => code,
        Err(e) => {
            eprintln!("error: {e:#}");
            ExitCode::from(1)
        }
    }
}

fn real_main(cli: Cli) -> anyhow::Result<ExitCode> {
    let s = Style::stdout();
    match cli.command {
        Command::Analyze { path, json, top, changes, base, all, common } => {
            let changes = (changes || base.is_some()).then_some(base);
            let report = run_analysis(&path, &common, changes)?;
            match &json {
                Some(target) => write_json(target, &report)?,
                None => {}
            }
            if json.as_deref() != Some(Path::new("-")) {
                print_summary(&report, top, &s);
                if report.changes.is_some() {
                    println!();
                    print_changes(&report, &s, all);
                }
                print_issues(&change_issues(&report), &s, if all { usize::MAX } else { 15 });
            }
            Ok(ExitCode::SUCCESS)
        }
        Command::File { file, report, json } => {
            let project: Option<Report> = match report {
                Some(p) => Some(serde_json::from_slice(&std::fs::read(&p).map_err(|e| anyhow::anyhow!("{}: {e}", p.display()))?)?),
                None => None,
            };
            let fr = analyze::analyze_file(&file, project.as_ref())?;
            match &json {
                Some(target) => write_json(target, &fr)?,
                None => {
                    println!("{}  {}", s.bold(&fr.path), s.band(fr.band, &format!("risk {}", fr.risk)));
                    for f in &fr.functions {
                        let m = &f.metrics;
                        println!(
                            "  {}  {}  {}",
                            s.band(f.band, &format!("{:>3}", f.risk)),
                            f.qualified_name,
                            s.dim(&format!(
                                "line {} · cognitive {} · branches {} · nesting {} · {} lines",
                                f.range.start_line + 1,
                                m.cognitive,
                                m.cyclomatic,
                                m.nesting,
                                m.sloc
                            ))
                        );
                    }
                }
            }
            Ok(ExitCode::SUCCESS)
        }
        Command::Changes { path, base, json, markdown, all, common } => {
            let report = run_analysis(&path, &common, Some(base))?;
            need_changes(&report)?;
            if let Some(target) = &json {
                write_json(target, &report.changes)?;
            }
            if let Some(target) = &markdown {
                write_text(target, &markdown::changes(&report))?;
            }
            let to_stdout = |t: &Option<PathBuf>| t.as_deref() == Some(Path::new("-"));
            if !to_stdout(&json) && !to_stdout(&markdown) && (json.is_none() || markdown.is_some()) {
                print_changes(&report, &s, all);
                print_issues(&change_issues(&report), &s, if all { usize::MAX } else { 15 });
            }
            Ok(ExitCode::SUCCESS)
        }
        Command::History { path, id, points } => {
            let (rel, qualified, n) = parse_id(&id)?;
            let list = maintainable_core::history::function_history(&path, rel, qualified, n, points)?;
            write_json(Path::new("-"), &serde_json::json!({ "id": id, "points": list }))?;
            Ok(ExitCode::SUCCESS)
        }
        Command::Hook { action } => {
            match action {
                HookAction::Install { path, strict } => {
                    let binary = std::env::current_exe()?;
                    let hook = hook::install(&path, &binary, strict)?;
                    println!("Installed the pre-commit check at {}.", hook.display());
                    println!("Skip it once with: git commit --no-verify");
                }
                HookAction::Uninstall { path } => {
                    if hook::uninstall(&path)? {
                        println!("Removed the pre-commit check.");
                    } else {
                        println!("There was no pre-commit check to remove.");
                    }
                }
            }
            Ok(ExitCode::SUCCESS)
        }
        Command::Check { .. } if std::env::var_os("MAINTAINABLE_SKIP").is_some_and(|v| v == "1") => {
            println!("MaintAInable check skipped (MAINTAINABLE_SKIP=1).");
            Ok(ExitCode::SUCCESS)
        }
        Command::Check { path, base, baseline, strict, common } => {
            let report = run_analysis(&path, &common, Some(base))?;
            need_changes(&report)?;
            print_changes(&report, &s, false);
            let issues = change_issues(&report);
            print_issues(&issues, &s, 15);
            let c = report.changes.as_ref().expect("changes requested");
            let mut failed = Vec::new();
            if c.summary.refactor > 0 {
                failed.push(format!("{} to refactor", plural(c.summary.refactor, "function needs", "functions need")));
            }
            if strict && c.summary.review > 0 {
                failed.push(format!("{} to review", plural(c.summary.review, "function needs", "functions need")));
            }
            let warnings = issues.iter().filter(|i| i.severity == Severity::Warning).count() as u32;
            if strict && warnings > 0 {
                failed.push(plural(warnings, "warning from the other checks", "warnings from the other checks"));
            }
            if let Some(b) = baseline {
                let old: Report = serde_json::from_slice(&std::fs::read(&b).map_err(|e| anyhow::anyhow!("{}: {e}", b.display()))?)?;
                println!("Health {} (baseline {})", report.summary.health, old.summary.health);
                if report.summary.health < old.summary.health {
                    failed.push(format!("health fell from {} to {}", old.summary.health, report.summary.health));
                }
            }
            if failed.is_empty() {
                println!("\n{}", s.paint("32", "Check passed"));
                Ok(ExitCode::SUCCESS)
            } else {
                println!("\n{} {}", s.paint("31", "Check failed:"), failed.join("; "));
                if std::env::var_os("MAINTAINABLE_HOOK").is_some() {
                    println!("The commit was stopped. Fix the code above, or commit anyway with: git commit --no-verify");
                }
                Ok(ExitCode::from(3))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::parse_id;

    #[test]
    fn splits_report_ids() {
        assert_eq!(parse_id("src/a.ts#Walker.walk#2").unwrap(), ("src/a.ts", "Walker.walk", 2));
        assert_eq!(parse_id("a.py#(top level)#0").unwrap(), ("a.py", "(top level)", 0));
        assert!(parse_id("a.ts#f").is_err());
        assert!(parse_id("a.ts#f#x").is_err());
    }
}
