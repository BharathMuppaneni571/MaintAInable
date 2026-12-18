// A standalone HTML report: one file, no scripts, no links to the internet.
// It opens in any browser, and the browser's Print can save it as a PDF.

import { CHECKS, checkInfo } from "./checks.ts";
import { healthChange, type Snapshot } from "./history.ts";
import type { Band, ChangedFunction, FunctionReport, Report } from "./report.ts";

const BAND_WORD: Record<Band, string> = { cool: "Cool", warm: "Warm", hot: "Hot", critical: "Critical" };

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

// Same words and tones as the dashboard header.
function healthWord(h: number): string {
  return h >= 85 ? "Healthy" : h >= 70 ? "Mostly healthy" : h >= 40 ? "Needs attention" : "Hard to maintain";
}

/** The whole report as one HTML page. `history` adds the health-over-time chart. */
export function renderHtmlReport(report: Report, history: readonly Snapshot[] = []): string {
  const s = report.summary;
  const name = report.root.replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop() || "Project";
  const fns: { fn: FunctionReport; path: string }[] = [];
  for (const f of report.files) for (const fn of f.functions) if (fn.qualifiedName !== "(top level)" && !fn.ignored) fns.push({ fn, path: f.path });
  fns.sort((a, b) => b.fn.risk - a.fn.risk);
  const worst = fns.slice(0, 20);
  const files = [...report.files].sort((a, b) => b.risk - a.risk).slice(0, 15);
  const changes = report.changes?.functions.filter((c) => c.verdict !== "pass") ?? [];
  const issues = report.issues ?? [];
  const e = escapeHtml;

  const parts: string[] = [];
  parts.push(`<header>
  <div class="ring tone-${s.health >= 70 ? "good" : s.health >= 40 ? "fair" : "poor"}"><span>${s.health}</span><small>health</small></div>
  <div>
    <p class="eyebrow">MaintAInable report</p>
    <h1>${e(name)} <span class="word">${healthWord(s.health)}</span></h1>
    <p class="muted">Generated ${e(new Date(report.generatedAt).toLocaleString())}. ${report.git.available ? `History: last ${report.git.windowDays} days, ${report.git.commitsScanned} commits.` : e(report.git.note ?? "No git history, so risk uses complexity only.")}</p>
  </div>
</header>`);

  parts.push(`<section class="facts">
  ${fact("Files", s.files)}${fact("Functions", s.functions)}${fact("Lines", s.sloc)}${fact("Hot", s.hot, s.hot ? "hot" : "")}${fact("Critical", s.critical, s.critical ? "critical" : "")}
</section>`);

  const total = Math.max(1, s.bands.cool + s.bands.warm + s.bands.hot + s.bands.critical);
  parts.push(`<section>
  <h2>Risk across functions</h2>
  <div class="bandbar">${(["cool", "warm", "hot", "critical"] as Band[])
    .filter((b) => s.bands[b] > 0)
    .map((b) => `<span class="b-${b}" style="width:${((s.bands[b] / total) * 100).toFixed(2)}%" title="${BAND_WORD[b]}: ${s.bands[b]}"></span>`)
    .join("")}</div>
  <p class="legend">${(["cool", "warm", "hot", "critical"] as Band[]).map((b) => `<span><i class="b-${b}"></i>${BAND_WORD[b]} ${s.bands[b]}</span>`).join("")}</p>
</section>`);

  if (history.length > 1) parts.push(trendSection(history));

  if (report.changes) {
    const c = report.changes.summary;
    parts.push(`<section>
  <h2>Changes since ${e(report.changes.base === "HEAD" ? "the last commit" : report.changes.base)}</h2>
  <p>${c.refactor} to refactor, ${c.review} to review, ${c.pass} pass.</p>
  ${changes.length ? `<table><thead><tr><th>Verdict</th><th>Function</th><th>Where</th><th>Why</th></tr></thead><tbody>${changes.map(changeRow).join("")}</tbody></table>` : `<p class="muted">Everything that changed is within the limits for new code.</p>`}
</section>`);
  }

  parts.push(`<section>
  <h2>Riskiest functions</h2>
  <table><thead><tr><th class="num">Risk</th><th>Function</th><th>Where</th><th class="num">Cognitive</th><th class="num">Nesting</th><th class="num">Lines</th><th>Why</th></tr></thead><tbody>
  ${worst.map(({ fn, path }) => `<tr><td class="num"><span class="badge b-${fn.band}">${fn.risk}</span></td><td><code>${e(fn.qualifiedName)}</code></td><td class="muted">${e(path)}:${fn.range.startLine + 1}</td><td class="num">${fn.metrics.cognitive}</td><td class="num">${fn.metrics.nesting}</td><td class="num">${fn.metrics.sloc}</td><td>${e(fn.reasons.slice(0, 2).join("; "))}</td></tr>`).join("")}
  </tbody></table>
</section>`);

  parts.push(`<section>
  <h2>Riskiest files</h2>
  <table><thead><tr><th class="num">Risk</th><th>File</th><th class="num">Lines</th><th class="num">Commits</th></tr></thead><tbody>
  ${files.map((f) => `<tr><td class="num"><span class="badge b-${f.band}">${f.risk}</span></td><td>${e(f.path)}</td><td class="num">${f.sloc}</td><td class="num">${f.churn?.commits ?? 0}</td></tr>`).join("")}
  </tbody></table>
</section>`);

  if (report.issues) {
    const counts = CHECKS.map((c) => ({ c, n: issues.filter((i) => i.kind === c.kind).length })).filter((x) => x.n > 0);
    parts.push(`<section>
  <h2>Other checks</h2>
  ${issues.length === 0 ? `<p class="muted">No security slips, made-up imports, dead code or stale comments found.</p>` : `<p>${counts.map(({ c, n }) => `${e(c.label)} ${n}`).join(" · ")}</p>
  <table><thead><tr><th>Check</th><th>Where</th><th>What</th></tr></thead><tbody>
  ${[...issues].sort((a, b) => (a.severity === b.severity ? a.path.localeCompare(b.path) || a.line - b.line : a.severity === "warning" ? -1 : 1)).slice(0, 100).map((i) => `<tr><td><span class="tag ${i.severity === "warning" ? "warn" : ""}">${e(checkInfo(i.kind).label)}</span></td><td class="muted">${e(i.path)}:${i.line + 1}</td><td>${e(i.message)}</td></tr>`).join("")}
  </tbody></table>${issues.length > 100 ? `<p class="muted">And ${issues.length - 100} more.</p>` : ""}`}
</section>`);
  }

  if (report.coupling?.length) {
    parts.push(`<section>
  <h2>Files that change together</h2>
  <table><thead><tr><th>File</th><th>Usually changes with</th><th class="num">Shared commits</th></tr></thead><tbody>
  ${report.coupling.slice(0, 15).map((c) => `<tr><td>${e(c.a)}</td><td>${e(c.b)}</td><td class="num">${c.shared} (${c.degree}%)</td></tr>`).join("")}
  </tbody></table>
</section>`);
  }

  parts.push(`<footer class="muted">Made by MaintAInable ${e(report.maintainableVersion)} on this computer. Nothing was sent anywhere. To save as PDF, use your browser's Print and choose Save as PDF.</footer>`);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${e(name)}: MaintAInable report</title>
<style>${CSS}</style>
</head>
<body>
<main>
${parts.join("\n")}
</main>
</body>
</html>
`;
}

function fact(label: string, value: number, tone = ""): string {
  return `<div class="fact ${tone}"><small>${label}</small><b>${value.toLocaleString("en-US")}</b></div>`;
}

function changeRow(c: ChangedFunction): string {
  const e = escapeHtml;
  return `<tr><td><span class="verdict v-${c.verdict}">${c.verdict === "refactor" ? "Refactor" : "Review"}</span></td><td><code>${e(c.qualifiedName)}</code></td><td class="muted">${e(c.path)}:${c.range.startLine + 1}</td><td>${e(c.reasons.slice(0, 2).join("; "))}</td></tr>`;
}

function trendSection(history: readonly Snapshot[]): string {
  const w = 640;
  const h = 120;
  const pad = 8;
  const values = history.map((p) => p.health);
  const lo = Math.max(0, Math.min(...values) - 5);
  const hi = Math.min(100, Math.max(...values) + 5);
  const x = (i: number) => pad + (i * (w - 2 * pad)) / (history.length - 1);
  const y = (v: number) => h - pad - ((v - lo) / Math.max(1, hi - lo)) * (h - 2 * pad);
  const points = history.map((p, i) => `${x(i).toFixed(1)},${y(p.health).toFixed(1)}`).join(" ");
  const week = healthChange(history, 7);
  const first = new Date(history[0].at).toLocaleDateString();
  return `<section>
  <h2>Health over time</h2>
  <svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" role="img" aria-label="Health from ${values[0]} to ${values.at(-1)}"><polyline points="${points}" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>
  <p class="muted">${history.length} analyses since ${escapeHtml(first)}.${week ? ` ${week.change === 0 ? "Steady" : week.change > 0 ? `Up ${week.change}` : `Down ${-week.change}`} over the last week.` : ""}</p>
</section>`;
}

const CSS = `
:root { --fg:#1d1f23; --muted:#646a73; --bg:#ffffff; --line:#e3e5e8; --surface:#f6f7f8;
  --cool:#3b82f6; --warm:#d4a106; --hot:#e07a10; --critical:#e5484d; --pass:#2f9e44; color-scheme: light dark; }
@media (prefers-color-scheme: dark) { :root { --fg:#e6e7e9; --muted:#9aa0a8; --bg:#16181b; --line:#2b2f34; --surface:#1d2024; } }
* { box-sizing: border-box; }
body { margin:0; background:var(--bg); color:var(--fg); font:14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
main { max-width: 980px; margin: 0 auto; padding: 40px 28px 56px; }
header { display:flex; gap:24px; align-items:center; margin-bottom: 24px; }
.ring { width:96px; height:96px; border-radius:50%; border:8px solid var(--line); display:flex; flex-direction:column; align-items:center; justify-content:center; flex:none; }
.ring span { font-size:28px; font-weight:700; line-height:1; font-variant-numeric: tabular-nums; }
.ring small { color:var(--muted); font-size:11px; }
.tone-good { border-color: var(--pass); } .tone-fair { border-color: var(--warm); } .tone-poor { border-color: var(--critical); }
.eyebrow { margin:0; color:var(--muted); font-size:12px; text-transform:uppercase; letter-spacing:.08em; }
h1 { margin:4px 0; font-size:26px; letter-spacing:-.01em; }
h1 .word { font-size:15px; font-weight:500; color:var(--muted); margin-left:8px; }
h2 { font-size:15px; margin:0 0 10px; }
section { margin: 28px 0; }
.muted { color: var(--muted); }
.facts { display:grid; grid-template-columns: repeat(5, 1fr); gap:10px; }
.fact { background:var(--surface); border:1px solid var(--line); border-radius:8px; padding:10px 12px; }
.fact small { display:block; color:var(--muted); font-size:12px; }
.fact b { font-size:20px; font-variant-numeric: tabular-nums; }
.fact.hot b { color: var(--hot); } .fact.critical b { color: var(--critical); }
.bandbar { display:flex; height:12px; border-radius:6px; overflow:hidden; background:var(--line); }
.bandbar span { display:block; height:100%; }
.b-cool { background: var(--cool); } .b-warm { background: var(--warm); } .b-hot { background: var(--hot); } .b-critical { background: var(--critical); }
.legend { display:flex; gap:16px; color:var(--muted); font-size:12px; margin:8px 0 0; }
.legend i { display:inline-block; width:9px; height:9px; border-radius:2px; margin-right:6px; }
table { width:100%; border-collapse: collapse; font-size:13px; }
th { text-align:left; font-weight:600; color:var(--muted); font-size:12px; border-bottom:1px solid var(--line); padding:6px 8px; }
td { border-bottom:1px solid var(--line); padding:6px 8px; vertical-align: top; }
.num { text-align:right; font-variant-numeric: tabular-nums; white-space:nowrap; }
code { font: 12.5px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.badge { display:inline-block; min-width:30px; text-align:center; border-radius:4px; color:#fff; font-weight:600; padding:0 6px; }
.badge.b-warm { color:#1d1f23; }
.tag { display:inline-block; border:1px solid var(--line); border-radius:4px; padding:0 6px; font-size:11.5px; white-space:nowrap; }
.tag.warn { border-color: var(--hot); color: var(--hot); }
.verdict { font-weight:600; } .v-refactor { color: var(--critical); } .v-review { color: var(--hot); }
svg { color: var(--fg); display:block; }
footer { margin-top: 40px; font-size: 12px; }
@media print { main { padding: 0; } section { break-inside: avoid; } body { font-size: 12px; } }
@media (max-width: 640px) { .facts { grid-template-columns: repeat(2, 1fr); } header { flex-direction: column; align-items: flex-start; } }
`;
