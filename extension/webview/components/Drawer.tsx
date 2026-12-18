import { useEffect, useRef, useState } from "preact/hooks";
import type { ChangedFunction, FileReport, FunctionReport, Increment, Issue, Metrics, Report } from "../../src/report.ts";
import { partnersOf } from "../../src/coupling.ts";
import { checkInfo } from "../../src/checks.ts";
import { CAPS, metricLevel, type MetricKey } from "../data.ts";
import { vscode } from "../vscode.ts";
import { Deltas } from "./Changes.tsx";
import { Button, Location, RiskBadge, VerdictPill } from "./common.tsx";

export type Selection = { kind: "function"; id: string } | { kind: "change"; id: string } | { kind: "file"; path: string };

interface Props {
  report: Report;
  selection: Selection | undefined;
  onClose: () => void;
  onSelect: (s: Selection) => void;
}

/** Side drawer with the details of a function, a change or a file. Stays mounted while it slides out. */
export function Drawer({ report, selection, onClose, onSelect }: Props) {
  const [shown, setShown] = useState<Selection | undefined>(selection);
  const [open, setOpen] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (selection) {
      setShown(selection);
      // Next frame, so the closed position is painted first and the slide runs.
      const id = requestAnimationFrame(() => setOpen(true));
      return () => cancelAnimationFrame(id);
    }
    setOpen(false);
    const t = setTimeout(() => setShown(undefined), 220);
    return () => clearTimeout(t);
  }, [selection]);

  useEffect(() => {
    if (open) closeRef.current?.focus({ preventScroll: true });
  }, [open, shown]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && selection && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selection, onClose]);

  if (!shown) return null;
  return (
    <>
      <div class={`scrim ${open ? "open" : ""}`} onClick={onClose} aria-hidden="true" />
      <aside class={`drawer ${open ? "open" : ""}`} role="dialog" aria-label="Details">
        <button ref={closeRef} class="drawer-close" onClick={onClose} aria-label="Close details">
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
            <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
          </svg>
        </button>
        <div class="drawer-body">
          <Content report={report} selection={shown} onSelect={onSelect} />
        </div>
      </aside>
    </>
  );
}

function Content({ report, selection, onSelect }: { report: Report; selection: Selection; onSelect: (s: Selection) => void }) {
  if (selection.kind === "file") {
    const file = report.files.find((f) => f.path === selection.path);
    return file ? <FileDetail file={file} report={report} onSelect={onSelect} /> : <Gone />;
  }
  const change = report.changes?.functions.find((c) => c.id === selection.id);
  const found = findFunction(report, selection.id);
  if (selection.kind === "change" && change) return <ChangeDetail change={change} fn={found?.fn} onSelect={onSelect} />;
  if (found) return <FunctionDetail fn={found.fn} file={found.file} change={change} issues={(report.issues ?? []).filter((i) => i.function === found.fn.id)} onSelect={onSelect} />;
  return <Gone />;
}

function findFunction(report: Report, id: string): { fn: FunctionReport; file: FileReport } | undefined {
  for (const file of report.files) {
    const fn = file.functions.find((f) => f.id === id);
    if (fn) return { fn, file };
  }
  return undefined;
}

function copyPrompt(path: string, id: string) {
  vscode.postMessage({ type: "copyPrompt", path, id });
}

function open(path: string, range: FunctionReport["range"]) {
  vscode.postMessage({ type: "open", path, range });
}

function FunctionDetail({ fn, file, change, issues, onSelect }: { fn: FunctionReport; file: FileReport; change?: ChangedFunction; issues: Issue[]; onSelect: (s: Selection) => void }) {
  return (
    <>
      <div class="d-eyebrow">Function</div>
      <h2 class="d-title">{fn.qualifiedName}</h2>
      <Location path={file.path} line={fn.range.startLine} />
      <div class="d-score">
        <RiskBadge risk={fn.risk} band={fn.band} />
        <span class="d-score-text">
          Risk {fn.risk} of 100
          {fn.churn && fn.churn.commits > 0 && (
            <span class="subtle">
              {" "}
              · changed in {fn.churn.commits} {fn.churn.commits === 1 ? "commit" : "commits"} recently{fn.churn.estimated ? " (estimated)" : ""}
            </span>
          )}
        </span>
      </div>
      {change && (
        <button class="d-change" onClick={() => onSelect({ kind: "change", id: change.id })}>
          <VerdictPill verdict={change.verdict} />
          <span>This function is {change.status === "new" ? "new" : "changed"}. See the verdict.</span>
        </button>
      )}
      {fn.ignored && <p class="d-note">Left as is on purpose: {fn.ignored}</p>}
      {fn.reasons.length > 0 && <Reasons reasons={fn.reasons} />}
      <MetricGrid metrics={fn.metrics} />
      <Increments increments={fn.increments} total={fn.metrics.cognitive} />
      <IssueList issues={issues} />
      <div class="d-actions">
        <Button kind="primary" onClick={() => open(file.path, fn.range)}>
          Open in editor
        </Button>
        {(fn.band !== "cool" || change?.verdict === "refactor" || change?.verdict === "review") && (
          <Button onClick={() => copyPrompt(file.path, fn.id)} title="Copies a prompt that explains what to fix and where, for your AI assistant">
            Copy fix prompt
          </Button>
        )}
        <Button kind="ghost" onClick={() => onSelect({ kind: "file", path: file.path })}>
          Show file
        </Button>
      </div>
    </>
  );
}

function ChangeDetail({ change, fn, onSelect }: { change: ChangedFunction; fn?: FunctionReport; onSelect: (s: Selection) => void }) {
  return (
    <>
      <div class="d-eyebrow">{change.status === "new" ? "New function" : "Changed function"}</div>
      <h2 class="d-title">{change.qualifiedName}</h2>
      <Location path={change.path} line={change.range.startLine} />
      <div class="d-score">
        <VerdictPill verdict={change.verdict} />
        {fn && <span class="subtle">Risk {fn.risk} of 100</span>}
      </div>
      {change.reasons.length > 0 ? <Reasons reasons={change.reasons} /> : <p class="d-note">Within every limit for new code.</p>}
      {change.before && (
        <section class="d-section">
          <h3 class="d-h">Before and after</h3>
          <Deltas now={change.metrics} before={change.before} />
        </section>
      )}
      {change.similarTo && (
        <section class="d-section">
          <h3 class="d-h">Looks like existing code</h3>
          <button class="similar" onClick={() => onSelect({ kind: "function", id: change.similarTo!.id })}>
            <span class="similar-pct">{Math.round(change.similarTo.similarity * 100)}%</span>
            <span>
              <span class="fn-name">{change.similarTo.name}</span>
              <span class="subtle block">{change.similarTo.path}</span>
            </span>
          </button>
          <p class="d-note">Reusing it may be simpler than keeping two copies in step.</p>
        </section>
      )}
      <MetricGrid metrics={change.metrics} />
      <Increments increments={change.increments} total={change.metrics.cognitive} />
      <div class="d-actions">
        <Button kind="primary" onClick={() => open(change.path, change.range)}>
          Open in editor
        </Button>
        {change.verdict !== "pass" && (
          <Button onClick={() => copyPrompt(change.path, change.id)} title="Copies a prompt that explains what to fix and where, for your AI assistant">
            Copy fix prompt
          </Button>
        )}
      </div>
    </>
  );
}

function FileDetail({ file, report, onSelect }: { file: FileReport; report: Report; onSelect: (s: Selection) => void }) {
  const fns = file.functions.filter((f) => f.qualifiedName !== "(top level)").sort((a, b) => b.risk - a.risk);
  const partners = partnersOf(report.coupling, file.path);
  const issues = (report.issues ?? []).filter((i) => i.path === file.path);
  return (
    <>
      <div class="d-eyebrow">File · {file.lang}</div>
      <h2 class="d-title">{file.path.split("/").pop()}</h2>
      <span class="loc">
        <span class="loc-dir">{file.path}</span>
      </span>
      <div class="d-score">
        <RiskBadge risk={file.risk} band={file.band} />
        <span class="d-score-text">
          Risk {file.risk} · {file.sloc} lines
        </span>
      </div>
      {file.churn && file.churn.commits > 0 && (
        <p class="d-note">
          {file.churn.commits} commits by {file.churn.authors} {file.churn.authors === 1 ? "author" : "authors"} recently, +{file.churn.added} −{file.churn.deleted} lines.
        </p>
      )}
      <section class="d-section">
        <h3 class="d-h">{fns.length} functions, riskiest first</h3>
        <ul class="d-fns">
          {fns.map((f) => (
            <li key={f.id}>
              <button class="row-button" onClick={() => onSelect({ kind: "function", id: f.id })}>
                <RiskBadge risk={f.risk} band={f.band} />
                <span class="fn-name">{f.qualifiedName}</span>
                <span class="subtle">line {f.range.startLine + 1}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
      <IssueList issues={issues} />
      {partners.length > 0 && (
        <section class="d-section">
          <h3 class="d-h">Usually changed with</h3>
          <ul class="d-fns">
            {partners.map((p) => (
              <li key={p.path}>
                <button class="row-button" onClick={() => onSelect({ kind: "file", path: p.path })} title={p.path}>
                  <span class="fn-name">{p.path.split("/").pop()}</span>
                  <span class="subtle">
                    {p.shared} shared commits · {p.degree}%
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <p class="d-note">When you change this file, check these too. Files that always move together may belong together.</p>
        </section>
      )}
      <div class="d-actions">
        <Button kind="primary" onClick={() => open(file.path, { startLine: 0, startChar: 0, endLine: 0, endChar: 0 })}>
          Open file
        </Button>
      </div>
    </>
  );
}

function IssueList({ issues }: { issues: Issue[] }) {
  if (issues.length === 0) return null;
  return (
    <section class="d-section">
      <h3 class="d-h">Other checks</h3>
      <ul class="d-issues">
        {issues.map((i) => (
          <li key={`${i.kind}:${i.line}:${i.message}`}>
            <button class="row-button" onClick={() => open(i.path, { startLine: i.line, startChar: 0, endLine: i.line, endChar: 0 })}>
              <span class={`tag ${i.severity === "warning" ? "tag-warn" : ""}`}>{checkInfo(i.kind).label}</span>
              <span class="issue-msg">{i.message}</span>
              <span class="subtle">line {i.line + 1}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Reasons({ reasons }: { reasons: string[] }) {
  return (
    <ul class="d-reasons">
      {reasons.map((r) => (
        <li key={r}>{r}</li>
      ))}
    </ul>
  );
}

const METRICS: { key: MetricKey; label: string }[] = [
  { key: "cognitive", label: "Cognitive" },
  { key: "cyclomatic", label: "Branches" },
  { key: "nesting", label: "Nesting" },
  { key: "sloc", label: "Lines" },
  { key: "params", label: "Params" },
];

function MetricGrid({ metrics }: { metrics: Metrics }) {
  return (
    <section class="d-section">
      <h3 class="d-h">Measures</h3>
      <div class="metrics">
        {METRICS.map(({ key, label }) => {
          const v = metrics[key];
          const level = metricLevel(key, v);
          return (
            <div key={key} class={`metric lvl-${level}`}>
              <div class="metric-top">
                <span class="metric-label">{label}</span>
                <span class="metric-value">{v}</span>
              </div>
              <div class="meter" aria-hidden="true">
                <span class="meter-fill" style={{ transform: `scaleX(${Math.min(1, v / CAPS[key])})` }} />
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function Increments({ increments, total }: { increments: Increment[]; total: number }) {
  if (!increments.length) return null;
  return (
    <section class="d-section">
      <h3 class="d-h">Where the {total} cognitive points come from</h3>
      <ol class="incs">
        {increments.map((inc, i) => (
          <li key={i} class="inc">
            <span class="inc-line">line {inc.line + 1}</span>
            <span class="inc-pts">+{inc.points}</span>
            <span class="inc-reason">
              {inc.reason}
              {inc.nesting ? <span class="subtle"> · nested {inc.nesting}</span> : null}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Gone() {
  return <p class="d-note">This item isn't in the latest analysis. It may have been renamed or removed.</p>;
}
