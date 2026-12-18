//! `maintainable mcp`: the checks as Model Context Protocol tools, so an AI
//! agent can check its own work before it hands it over. JSON-RPC 2.0, one
//! message per line on stdin and stdout. Everything runs on this computer.

use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use maintainable_core::analyze::{self, Options};
use maintainable_core::report::{Report, Severity, Verdict};
use serde_json::{json, Value};

const PROTOCOL: &str = "2024-11-05";

fn tools() -> Value {
    json!([
        {
            "name": "check_changes",
            "description": "Check the new and changed functions in the project's working tree. Each gets a verdict (Pass, Review or Refactor) with the reasons, plus warnings from the extra checks in changed files. Call it after editing code, and fix any Refactor before handing the work over.",
            "inputSchema": {
                "type": "object",
                "properties": { "base": { "type": "string", "description": "Compare with the merge base of this branch or commit instead of HEAD." } },
                "additionalProperties": false
            }
        },
        {
            "name": "check_file",
            "description": "Measure every function in one file: risk, cognitive complexity, nesting, length and parameters.",
            "inputSchema": {
                "type": "object",
                "properties": { "path": { "type": "string", "description": "The file's path, relative to the project root." } },
                "required": ["path"],
                "additionalProperties": false
            }
        },
        {
            "name": "project_health",
            "description": "The project's health score (0 to 100) and its riskiest functions.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        }
    ])
}

pub struct Server {
    root: PathBuf,
}

impl Server {
    pub fn new(root: &Path) -> Server {
        Server { root: root.to_path_buf() }
    }

    fn analyze(&self, changes: Option<Option<String>>) -> anyhow::Result<Report> {
        let opts = Options {
            root: self.root.clone(),
            window_days: None,
            no_git: false,
            threads: 0,
            cache_dir: None,
            changes,
            preset: None,
        };
        analyze::analyze(&opts, &|_| {}, &AtomicBool::new(false))
    }

    fn check_changes(&self, args: &Value) -> anyhow::Result<String> {
        let base = args.get("base").and_then(Value::as_str).map(str::to_string);
        let report = self.analyze(Some(base))?;
        let Some(c) = &report.changes else { anyhow::bail!("checking changes needs a git repository") };
        let mut out = format!(
            "{} Refactor, {} Review, {} Pass against {}.\n",
            c.summary.refactor, c.summary.review, c.summary.pass, c.base
        );
        for f in c.functions.iter().filter(|f| f.verdict != Verdict::Pass) {
            out += &format!("\n{:?}: {} in {} (line {})\n", f.verdict, f.qualified_name, f.path, f.range.start_line + 1);
            for r in &f.reasons {
                out += &format!("  - {r}\n");
            }
        }
        let touched: std::collections::HashSet<&str> = c.functions.iter().map(|f| f.path.as_str()).collect();
        let warnings: Vec<_> = report.issues.iter().filter(|i| i.severity == Severity::Warning && touched.contains(i.path.as_str())).collect();
        if !warnings.is_empty() {
            out += "\nWarnings in changed files:\n";
            for i in warnings {
                out += &format!("  - {}:{} {}\n", i.path, i.line + 1, i.message);
            }
        }
        if c.summary.refactor == 0 && c.summary.review == 0 {
            out += "Nothing to fix.\n";
        }
        Ok(out)
    }

    fn check_file(&self, args: &Value) -> anyhow::Result<String> {
        let rel = args.get("path").and_then(Value::as_str).ok_or_else(|| anyhow::anyhow!("path is required"))?;
        let root = self.root.canonicalize()?;
        let file = root.join(rel).canonicalize().map_err(|e| anyhow::anyhow!("{rel}: {e}"))?;
        if !file.starts_with(&root) {
            anyhow::bail!("{rel} is outside the project");
        }
        let fr = analyze::analyze_file(&file, None)?;
        let mut out = format!("{} risk {}\n", rel, fr.risk);
        for f in &fr.functions {
            let m = &f.metrics;
            out += &format!(
                "  {:>3}  {} (line {}): cognitive {}, nesting {}, {} lines, {} parameters\n",
                f.risk,
                f.qualified_name,
                f.range.start_line + 1,
                m.cognitive,
                m.nesting,
                m.sloc,
                m.params
            );
        }
        Ok(out)
    }

    fn project_health(&self) -> anyhow::Result<String> {
        let report = self.analyze(None)?;
        let mut all: Vec<_> = report.files.iter().flat_map(|f| f.functions.iter().map(move |g| (f, g))).collect();
        all.sort_by_key(|x| std::cmp::Reverse(x.1.risk));
        let mut out = format!("Health {} of 100 across {} files.\nRiskiest functions:\n", report.summary.health, report.files.len());
        for (file, f) in all.iter().take(5) {
            out += &format!("  {:>3}  {} in {} (line {})\n", f.risk, f.qualified_name, file.path, f.range.start_line + 1);
        }
        Ok(out)
    }

    fn call(&self, params: &Value) -> Value {
        let name = params.get("name").and_then(Value::as_str).unwrap_or("");
        let args = params.get("arguments").cloned().unwrap_or(json!({}));
        let result = match name {
            "check_changes" => self.check_changes(&args),
            "check_file" => self.check_file(&args),
            "project_health" => self.project_health(),
            _ => Err(anyhow::anyhow!("no tool named {name:?}")),
        };
        match result {
            Ok(text) => json!({ "content": [{ "type": "text", "text": text }] }),
            Err(e) => json!({ "content": [{ "type": "text", "text": format!("{e:#}") }], "isError": true }),
        }
    }

    /// The reply to one message, or None for a notification.
    pub fn handle(&self, msg: &Value) -> Option<Value> {
        let id = msg.get("id")?.clone();
        let method = msg.get("method").and_then(Value::as_str).unwrap_or("");
        let params = msg.get("params").cloned().unwrap_or(json!({}));
        let result = match method {
            "initialize" => json!({
                "protocolVersion": PROTOCOL,
                "capabilities": { "tools": {} },
                "serverInfo": { "name": "maintainable", "version": env!("CARGO_PKG_VERSION") }
            }),
            "ping" => json!({}),
            "tools/list" => json!({ "tools": tools() }),
            "tools/call" => self.call(&params),
            _ => return Some(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": format!("unknown method {method}") } })),
        };
        Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
    }
}

pub fn serve(root: &Path, input: impl BufRead, mut output: impl Write) -> anyhow::Result<()> {
    let server = Server::new(root);
    for line in input.lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let reply = match serde_json::from_str::<Value>(&line) {
            Ok(msg) => server.handle(&msg),
            Err(e) => Some(json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": e.to_string() } })),
        };
        if let Some(reply) = reply {
            serde_json::to_writer(&mut output, &reply)?;
            writeln!(output)?;
            output.flush()?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn answers_the_handshake_and_lists_tools() {
        let input = concat!(
            r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}"#,
            "\n",
            r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
            "\n",
            r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#,
            "\n",
            r#"{"jsonrpc":"2.0","id":3,"method":"nope"}"#,
            "\n"
        );
        let mut out = Vec::new();
        serve(Path::new("."), input.as_bytes(), &mut out).unwrap();
        let lines: Vec<Value> = String::from_utf8(out).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        assert_eq!(lines.len(), 3, "the notification gets no reply");
        assert_eq!(lines[0]["result"]["serverInfo"]["name"], "maintainable");
        let names: Vec<_> = lines[1]["result"]["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap().to_string()).collect();
        assert_eq!(names, ["check_changes", "check_file", "project_health"]);
        assert_eq!(lines[2]["error"]["code"], -32601);
    }

    #[test]
    fn refuses_files_outside_the_project() {
        let s = Server::new(Path::new("."));
        let r = s.call(&json!({ "name": "check_file", "arguments": { "path": "../../../etc/hostname" } }));
        assert_eq!(r["isError"], true);
    }
}
