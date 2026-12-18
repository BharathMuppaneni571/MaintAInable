import { useState } from "preact/hooks";
import type { Issue, IssueKind } from "../../src/report.ts";
import { CHECKS } from "../../src/checks.ts";
import { Location, onTablistKey } from "./common.tsx";
import { vscode } from "../vscode.ts";

const SHOWN = 8;

/** The other checks: security, made-up imports, dead code and the rest. */
export function Checks({ issues }: { issues: Issue[] }) {
  const [kind, setKind] = useState<IssueKind | "all">("all");
  const [expanded, setExpanded] = useState(false);
  const counts = CHECKS.map((c) => ({ ...c, n: issues.filter((i) => i.kind === c.kind).length, warn: issues.some((i) => i.kind === c.kind && i.severity === "warning") })).filter((c) => c.n > 0);
  const filtered = (kind === "all" ? issues : issues.filter((i) => i.kind === kind)).slice().sort((a, b) => sev(a) - sev(b) || a.path.localeCompare(b.path) || a.line - b.line);
  const visible = expanded ? filtered : filtered.slice(0, SHOWN);
  const warnings = issues.filter((i) => i.severity === "warning").length;

  return (
    <section class="panel checks" aria-label="Other checks">
      <div class="panel-head">
        <div>
          <h2 class="panel-title">Other checks</h2>
          <p class="subtle">
            {issues.length === 0
              ? "No security slips, made-up imports, swallowed errors, unfinished code or other problems found."
              : `${warnings} ${warnings === 1 ? "warning" : "warnings"} and ${issues.length - warnings} ${issues.length - warnings === 1 ? "note" : "notes"}. Checked on this computer; nothing was sent anywhere.`}
          </p>
        </div>
      </div>
      {counts.length > 0 && (
        <div class="check-filters" role="tablist" aria-label="Filter by check" onKeyDown={onTablistKey}>
          <button role="tab" class="check-chip" aria-selected={kind === "all"} tabIndex={kind === "all" ? 0 : -1} onClick={() => { setKind("all"); setExpanded(false); }}>
            All <span class="check-n">{issues.length}</span>
          </button>
          {counts.map((c) => (
            <button key={c.kind} role="tab" class={`check-chip ${c.warn ? "has-warn" : ""}`} aria-selected={kind === c.kind} tabIndex={kind === c.kind ? 0 : -1} title={c.about} onClick={() => { setKind(kind === c.kind ? "all" : c.kind); setExpanded(false); }}>
              {c.label} <span class="check-n">{c.n}</span>
            </button>
          ))}
        </div>
      )}
      {visible.length > 0 && (
        <ul class="issue-list">
          {visible.map((i) => (
            <li key={`${i.path}:${i.line}:${i.kind}:${i.message}`}>
              <button
                class="row-button issue-row"
                onClick={() => vscode.postMessage({ type: "open", path: i.path, range: { startLine: i.line, startChar: 0, endLine: i.line, endChar: 0 } })}
              >
                <SeverityGlyph severity={i.severity} />
                <span class="issue-msg">{i.message}</span>
                <Location path={i.path} line={i.line} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {filtered.length > SHOWN && (
        <button class="link more" onClick={() => setExpanded(!expanded)}>
          {expanded ? "Show fewer" : `Show ${filtered.length - SHOWN} more`}
        </button>
      )}
    </section>
  );
}

function sev(i: Issue): number {
  return i.severity === "warning" ? 0 : 1;
}

function SeverityGlyph({ severity }: { severity: Issue["severity"] }) {
  if (severity === "warning")
    return (
      <svg class="glyph sev-warning" viewBox="0 0 16 16" aria-label="Warning" role="img">
        <path d="M8 2.2 14.3 13.3H1.7Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" />
        <path d="M8 6.4v3.2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
        <circle cx="8" cy="11.5" r="0.9" fill="currentColor" />
      </svg>
    );
  return (
    <svg class="glyph sev-info" viewBox="0 0 16 16" aria-label="Note" role="img">
      <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.4" />
      <path d="M8 7.3v3.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
      <circle cx="8" cy="5" r="0.9" fill="currentColor" />
    </svg>
  );
}
