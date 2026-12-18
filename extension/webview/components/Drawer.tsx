import { useEffect, useRef, useState } from "preact/hooks";
import type { ChangedFunction, FileReport, FunctionReport, HistoryPoint, Increment, Issue, Metrics, Preset, Report, Split } from "../../src/report.ts";
import type { ToWebview } from "../../src/messages.ts";
import { partnersOf } from "../../src/coupling.ts";
import { checkInfo } from "../../src/checks.ts";
import { aboutMinutes, knowledgeLabel, percent } from "../../src/insights.ts";
import { CAPS, limitsFor, linePoints, metricLevel, verdictRows, type MetricKey } from "../data.ts";
import { vscode } from "../vscode.ts";
import { Deltas } from "./Changes.tsx";
import { Button, Location, RiskBadge, VerdictPill } from "./common.tsx";

export type Selection = { kind: "function"; id: string } | { kind: "change"; id: string } | { kind: "file"; path: string };

interface Props {
  report: Report;
  sample?: boolean;
  selection: Selection | undefined;
  onClose: () => void;
  onSelect: (s: Selection) => void;
}

/** Side drawer with the details of a function, a change or a file. Stays mounted while it slides out. */
export function Drawer({ report, sample, selection, onClose, onSelect }: Props) {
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
          <Content report={report} sample={sample === true} selection={shown} onSelect={onSelect} />
        </div>
      </aside>
    </>
  );
}

function Content({ report, sample, selection, onSelect }: { report: Report; sample: boolean; selection: Selection; onSelect: (s: Selection) => void }) {
  if (selection.kind === "file") {
    const file = report.files.find((f) => f.path === selection.path);
    return file ? <FileDetail file={file} report={report} onSelect={onSelect} /> : <Gone />;
  }
  const change = report.changes?.functions.find((c) => c.id === selection.id);
  const found = findFunction(report, selection.id);
  if (selection.kind === "change" && change) return <ChangeDetail change={change} fn={found?.fn} report={report} preset={report.preset} sample={sample} onSelect={onSelect} />;
  if (found)
    return (
      <FunctionDetail
        fn={found.fn}
        file={found.file}
        change={change}
        preset={report.preset}
        sample={sample}
        issues={(report.issues ?? []).filter((i) => i.function === found.fn.id)}
        onSelect={onSelect}
      />
    );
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

function open(path: string, range: FunctionReport["range"], select = false) {
  vscode.postMessage({ type: "open", path, range, select });
}

function FunctionDetail({
  fn,
  file,
  change,
  preset,
  sample,
  issues,
  onSelect,
}: {
  fn: FunctionReport;
  file: FileReport;
  change?: ChangedFunction;
  preset?: Preset;
  sample: boolean;
  issues: Issue[];
  onSelect: (s: Selection) => void;
}) {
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
              · changed in {fn.churn.commits} {fn.churn.commits === 1 ? "commit" : "commits"} recently
              {fn.churn.estimated ? " (estimated)" : ""}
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
      <FunctionFacts reading={fn.readingSeconds} knowledge={fn.knowledge} />
      {fn.split && <SplitHint split={fn.split} path={file.path} total={fn.metrics.cognitive} />}
      <MetricGrid metrics={fn.metrics} />
      {!sample && <ComplexityHistory id={fn.id} now={fn.metrics.cognitive} limit={limitsFor(preset).cognitive.review} />}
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

function ChangeDetail({
  change,
  fn,
  report,
  preset,
  sample,
  onSelect,
}: {
  change: ChangedFunction;
  fn?: FunctionReport;
  report: Report;
  preset?: Preset;
  sample: boolean;
  onSelect: (s: Selection) => void;
}) {
  const rows = verdictRows(change, preset);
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
      {change.reviewSeconds ? (
        <p class="d-fact">
          <span class="d-fact-k">Review</span> {aboutMinutes(change.reviewSeconds)} for {change.changedLines ?? 0} changed {change.changedLines === 1 ? "line" : "lines"}{" "}
          <span class="estimate">estimate</span>
        </p>
      ) : null}
      <Drift id={change.id} report={report} onSelect={onSelect} />
      {rows.length > 0 ? (
        <VerdictTable rows={rows} showBefore={change.before !== undefined} />
      ) : (
        change.before && (
          <section class="d-section">
            <h3 class="d-h">Before and after</h3>
            <Deltas now={change.metrics} before={change.before} />
          </section>
        )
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
      {!sample && change.status === "changed" && <ComplexityHistory id={change.id} now={change.metrics.cognitive} limit={limitsFor(preset).cognitive.review} />}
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
          {file.churn.rewrite && ` ${percent(file.churn.rewrite.rate)} of new lines were redone within ${file.churn.rewrite.days} days.`}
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
                  {p.hidden && (
                    <span class="tag tag-warn" title="Neither file imports or names the other, so nothing in the code explains why they change together">
                      hidden
                    </span>
                  )}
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
        <Button
          kind="primary"
          onClick={() =>
            open(file.path, {
              startLine: 0,
              startChar: 0,
              endLine: 0,
              endChar: 0,
            })
          }
        >
          Open file
        </Button>
      </div>
    </>
  );
}

/** Reading time and how many people know the function. Both are rough: one is an estimate, the other counts only. */
function FunctionFacts({ reading, knowledge }: { reading?: number; knowledge?: FunctionReport["knowledge"] }) {
  const read = reading ? aboutMinutes(reading) : undefined;
  const known = knowledgeLabel(knowledge);
  if (!read && !known) return null;
  return (
    <div class="d-facts">
      {read && (
        <p class="d-fact">
          <span class="d-fact-k">To read</span> {read} <span class="estimate">estimate</span>
        </p>
      )}
      {known && (
        <p class="d-fact">
          <span class="d-fact-k">Changed by</span> {known}
        </p>
      )}
    </div>
  );
}

/** Where to split a long function, worked out from its syntax tree. */
function SplitHint({ split, path, total }: { split: Split; path: string; total: number }) {
  const lines = { startLine: split.startLine, startChar: 0, endLine: split.endLine, endChar: 0 };
  return (
    <section class="d-section split">
      <h3 class="d-h">Where to split it</h3>
      <p>
        Move lines {split.startLine + 1} to {split.endLine + 1}, the <code>{split.label}</code> block, into a function of its own. It holds {split.moved} of the {total} complexity points.
      </p>
      <p class="d-note">
        After the move, about {split.extracted} would go with it and about {split.left} would stay here. <span class="estimate">estimate</span>
      </p>
      <Button kind="ghost" onClick={() => open(path, lines, true)}>
        Show these lines
      </Button>
    </section>
  );
}

/** A near-copy of this function that didn't get the same change. */
function Drift({ id, report, onSelect }: { id: string; report: Report; onSelect: (s: Selection) => void }) {
  const d = report.insights?.drifted?.find((x) => x.id === id);
  if (!d) return null;
  return (
    <section class="d-section">
      <h3 class="d-h">Its copy didn't change</h3>
      <button class="similar" onClick={() => onSelect({ kind: "function", id: d.twinId })}>
        <span class="similar-pct">{Math.round(d.now * 100)}%</span>
        <span>
          <span class="fn-name">{d.twinName}</span>
          <span class="subtle block">{d.twinPath}</span>
        </span>
      </button>
      <p class="d-note">These were {Math.round(d.before * 100)}% alike before this change. If this was a fix, the copy may need it too.</p>
    </section>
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
            <button
              class="row-button"
              onClick={() =>
                open(i.path, {
                  startLine: i.line,
                  startChar: 0,
                  endLine: i.line,
                  endChar: 0,
                })
              }
            >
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

const LEVEL_WORD = {
  ok: "Pass",
  review: "Review",
  refactor: "Refactor",
} as const;

/** The numbers behind a verdict: each measure that matters, before and now, next to its limits. */
function VerdictTable({ rows, showBefore }: { rows: ReturnType<typeof verdictRows>; showBefore: boolean }) {
  return (
    <section class="d-section">
      <h3 class="d-h">Why this verdict</h3>
      <table class="verdict-table">
        <thead>
          <tr>
            <th scope="col">Measure</th>
            {showBefore && <th scope="col">Before</th>}
            <th scope="col">Now</th>
            <th scope="col">Review at</th>
            <th scope="col">Refactor over</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label} class={r.level === "ok" ? "" : `vt-${r.level}`}>
              <th scope="row">{r.label}</th>
              {showBefore && <td>{r.before ?? "new"}</td>}
              <td class="vt-now">
                {r.now}
                <span class="sr-only"> ({LEVEL_WORD[r.level]})</span>
              </td>
              <td>{r.review}</td>
              <td>{r.refactor}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

const CHART_W = 260;
const CHART_H = 56;

type Loaded = { state: "loading" } | { state: "done"; points: HistoryPoint[] } | { state: "error"; message: string };

/**
 * Cognitive complexity of one function across the commits that changed it,
 * read from local git history on request. The last dot is the code as it is
 * now, so a rise since the last commit shows too.
 */
function ComplexityHistory({ id, now, limit }: { id: string; now: number; limit: number }) {
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });

  useEffect(() => {
    setLoaded({ state: "loading" });
    const onMessage = (e: MessageEvent<ToWebview>) => {
      const m = e.data;
      if (m.type !== "history" || m.id !== id) return;
      setLoaded(m.error ? { state: "error", message: m.error } : { state: "done", points: m.points ?? [] });
    };
    window.addEventListener("message", onMessage);
    vscode.postMessage({ type: "history", id });
    return () => window.removeEventListener("message", onMessage);
  }, [id]);

  if (loaded.state === "loading") {
    return (
      <section class="d-section" aria-busy="true">
        <h3 class="d-h">Complexity over time</h3>
        <p class="d-note">Reading this function's history…</p>
      </section>
    );
  }
  if (loaded.state === "error") {
    return (
      <section class="d-section">
        <h3 class="d-h">Complexity over time</h3>
        <p class="d-note">Couldn't read the history: {loaded.message}</p>
      </section>
    );
  }

  const committed = loaded.points;
  const last = committed[committed.length - 1];
  const dots = [
    ...committed.map((p) => ({
      value: p.cognitive,
      label: `${p.cognitive} after "${p.subject}", ${shortDate(p.at)}`,
    })),
  ];
  if (!last || last.cognitive !== now) dots.push({ value: now, label: `${now} now, not yet committed` });
  if (dots.length < 2) {
    return (
      <section class="d-section">
        <h3 class="d-h">Complexity over time</h3>
        <p class="d-note">No earlier versions in this repository's history yet.</p>
      </section>
    );
  }

  // The limit is scaled with the line, so it shows where the dots sit against it.
  const all = linePoints([...dots.map((d) => d.value), limit, 0], CHART_W, CHART_H, 4);
  const pts = all.slice(0, dots.length);
  const limitY = all[dots.length].y;
  const first = dots[0].value;
  const change = now - first;
  return (
    <section class="d-section">
      <h3 class="d-h">Complexity over time</h3>
      <svg
        class="history-chart"
        width={CHART_W}
        height={CHART_H}
        viewBox={`0 0 ${CHART_W} ${CHART_H}`}
        role="img"
        aria-label={`Cognitive complexity went from ${first} to ${now} over ${dots.length} versions.`}
      >
        <line class="history-limit" x1={0} x2={CHART_W} y1={limitY} y2={limitY} />
        <polyline class="history-line" points={pts.map((p) => `${p.x},${p.y}`).join(" ")} />
        {pts.map((p, i) => (
          <circle key={i} class={`history-dot ${i === pts.length - 1 ? "now" : ""}`} cx={p.x} cy={p.y} r={3}>
            <title>{dots[i].label}</title>
          </circle>
        ))}
      </svg>
      <p class="d-note history-text">
        {change === 0 ? `Cognitive ${now}, the same as ${dots.length - 1} versions ago.` : `Cognitive ${change > 0 ? "rose" : "fell"} from ${first} to ${now} over ${dots.length} versions.`} The dashed
        line is the review limit, {limit}.
      </p>
    </section>
  );
}

function shortDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleDateString(undefined, {
        day: "numeric",
        month: "short",
        year: "numeric",
      });
}

function Gone() {
  return <p class="d-note">This item isn't in the latest analysis. It may have been renamed or removed.</p>;
}
