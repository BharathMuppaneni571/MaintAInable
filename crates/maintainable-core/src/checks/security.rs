//! Security slips: hard-coded secrets, eval-style calls, SQL built by joining
//! strings, and TLS certificate checks switched off.
// maintainable-ignore-file: this file holds the patterns it looks for.

use std::sync::LazyLock;

use regex::Regex;

use super::{File, Text, is_test_path, issue, owner};
use crate::report::{Issue, IssueKind, Severity};

struct Rule {
    re: Regex,
    langs: &'static [&'static str],
    message: &'static str,
    /// Also checked in test files (real keys don't belong there either).
    in_tests: bool,
}

const ALL: &[&str] = &[];
const JS: &[&str] = &["javascript", "typescript", "tsx"];
const PY: &[&str] = &["python"];

fn rule(pattern: &str, langs: &'static [&'static str], message: &'static str, in_tests: bool) -> Rule {
    Rule { re: Regex::new(pattern).expect("valid pattern"), langs, message, in_tests }
}

static RULES: LazyLock<Vec<Rule>> = LazyLock::new(|| {
    vec![
        rule(r"\bAKIA[0-9A-Z]{16}\b", ALL, "Looks like an AWS access key written into the code. Move it to a secret store or an environment variable.", true),
        rule(r"-----BEGIN (RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY", ALL, "A private key is written into the code. Move it out and replace the key.", true),
        rule(r"\bgh[pousr]_[A-Za-z0-9]{36,}\b", ALL, "Looks like a GitHub token written into the code. Revoke it and load it from the environment.", true),
        rule(r"\bxox[abprs]-[A-Za-z0-9-]{10,}", ALL, "Looks like a Slack token written into the code. Revoke it and load it from the environment.", true),
        rule(r"\bsk_live_[A-Za-z0-9]{16,}", ALL, "Looks like a live Stripe secret key written into the code.", true),
        rule(
            r#"(?i)\b(password|passwd|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key)\b["']?\s*[:=]\s*["'][^"'\s]{8,}["']"#,
            ALL,
            "A password or secret is written into the code. Load it from the environment or a secret store.",
            false,
        ),
        rule(r"(^|[^\w.$])eval\s*\(", &["javascript", "typescript", "tsx", "python"], "eval runs text as code. If any of it comes from outside, it can run anything.", false),
        rule(r"\bnew\s+Function\s*\(", JS, "new Function runs text as code, like eval.", false),
        rule(r"(^|[^\w.])exec\s*\(", PY, "exec runs text as code. If any of it comes from outside, it can run anything.", false),
        rule(r"\bos\.system\s*\(|\bsubprocess\.\w+\([^)]*shell\s*=\s*True", PY, "This runs a shell command. If any part of it comes from outside, it can run anything; pass a list of arguments instead.", false),
        rule(r"\bchild_process\.exec(Sync)?\s*\(|\bexecSync\s*\(\s*`", JS, "exec runs a shell command. If any part of it comes from outside, it can run anything; use execFile with a list of arguments.", false),
        rule(r"rejectUnauthorized\s*:\s*false", JS, "TLS certificate checks are switched off, so anyone in the middle can read and change the traffic.", false),
        rule(r#"NODE_TLS_REJECT_UNAUTHORIZED\s*(=|:)\s*["']?0"#, ALL, "TLS certificate checks are switched off for the whole process.", false),
        rule(r"\bverify\s*=\s*False\b", PY, "TLS certificate checks are switched off for this request.", false),
        rule(r"\bCERT_NONE\b|_create_unverified_context", PY, "TLS certificate checks are switched off.", false),
        rule(r"InsecureSkipVerify\s*:\s*true", &["go"], "TLS certificate checks are switched off.", false),
        rule(r"danger_accept_invalid_(certs|hostnames)\s*\(\s*true", &["rust"], "TLS certificate checks are switched off.", false),
        rule(r"ServerCertificateValidationCallback\s*=.*=>\s*true|ServerCertificateCustomValidationCallback\s*=.*=>\s*true", &["csharp"], "Every TLS certificate is accepted, so the check is off.", false),
        rule(r"\bTrustAllCerts|setHostnameVerifier\s*\(\s*\(?[^)]*\)?\s*->\s*true", &["java"], "Every TLS certificate is accepted, so the check is off.", false),
    ]
});

static SQL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)["'`]\s*(select\s.+\sfrom\s|insert\s+into\s|update\s+\w+\s+set\s|delete\s+from\s)"#).expect("valid pattern")
});
static JOINED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"["']\s*\+\s*[\w$.\[\]()]+|\+\s*["']|\$\{[^}]+\}|\bf["']|\.format\s*\(|["']\s*%\s*[\w(]|\{[a-zA-Z_]\w*\}"#).expect("valid pattern")
});
/// Placeholder values that are fine to commit.
static PLACEHOLDER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(x{4,}|\*{3,}|change.?me|example|dummy|sample|placeholder|your[_-]|<[^>]+>|\$\{|\{\{|redacted|not.?a.?real|fake|test|password123?$)").expect("valid pattern")
});

pub fn check(file: &File, text: &Text, out: &mut Vec<Issue>) {
    let test = is_test_path(file.rel);
    for (i, line) in text.lines.iter().enumerate() {
        if line.len() > 2000 || text.is_comment(file.lang, i) {
            continue;
        }
        for r in RULES.iter() {
            if (test && !r.in_tests) || (!r.langs.is_empty() && !r.langs.contains(&file.lang)) {
                continue;
            }
            let Some(m) = r.re.find(line) else { continue };
            if !r.in_tests && PLACEHOLDER.is_match(m.as_str()) {
                continue;
            }
            // The sample keys in vendors' own documentation end in EXAMPLE.
            if m.as_str().ends_with("EXAMPLE") {
                continue;
            }
            let mut found = issue(IssueKind::Security, Severity::Warning, file.rel, i, r.message.to_string());
            found.function = owner(file, i).map(str::to_string);
            out.push(found);
            // One finding a line: the first rule is the most specific.
            break;
        }
        if !test && SQL.is_match(line) && JOINED.is_match(line) {
            let mut found = issue(
                IssueKind::Security,
                Severity::Warning,
                file.rel,
                i,
                "This SQL is built by joining strings, so a value with a quote in it can change the query. Use query parameters instead.".to_string(),
            );
            found.function = owner(file, i).map(str::to_string);
            out.push(found);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{Checks, FileSettings, Preset};

    fn run(rel: &str, lang: &'static str, src: &str) -> Vec<String> {
        let file = File { rel, lang, content: src.as_bytes(), functions: &[], ids: &[], settings: FileSettings { preset: Preset::Balanced, checks: Checks::default() } };
        let mut out = Vec::new();
        check(&file, &Text::new(src), &mut out);
        out.into_iter().map(|i| format!("{}: {}", i.line, i.message.split('.').next().unwrap())).collect()
    }

    #[test]
    fn finds_the_usual_slips() {
        let src = [
            r#"const apiKey = "a8f5f167f44f4964e6c998dee827110c";"#,
            r#"const password = "changeme";"#,
            "const x = eval(userInput);",
            "// eval(x) in a comment is fine",
            "https.request({ rejectUnauthorized: false });",
            r#"db.query("SELECT * FROM users WHERE id = " + id);"#,
            r#"db.query("SELECT * FROM users WHERE id = ?", [id]);"#,
            "const ok = obj.eval(x);",
        ]
        .join("\n");
        let found = run("src/a.js", "javascript", &src);
        assert_eq!(found.len(), 4, "{found:#?}");
        assert!(found[0].starts_with("0: A password or secret"));
        assert!(found[1].starts_with("2: eval runs"));
        assert!(found[2].starts_with("4: TLS certificate"));
        assert!(found[3].starts_with("5: This SQL"));
    }

    #[test]
    fn python_and_tests() {
        let py = "requests.get(url, verify=False)\ncur.execute(f\"select * from t where a = {a}\")\nexec(code)\n";
        assert_eq!(run("app.py", "python", py).len(), 3);
        // Test files only get the strong key patterns.
        assert_eq!(run("tests/test_app.py", "python", py).len(), 0);
        assert_eq!(run("tests/k.py", "python", concat!("KEY = 'AKIA", "Z7Q3K2M4N5P6R8T1'")).len(), 1);
        assert!(run("tests/k.py", "python", "KEY = 'AKIAIOSFODNN7EXAMPLE'").is_empty());
    }
}
