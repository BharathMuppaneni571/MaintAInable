import { healthChange, type Snapshot } from "../../src/history.ts";
import type { RunStatus } from "../../src/messages.ts";
import type { Report } from "../../src/report.ts";
import { compact, healthTone, healthWord, relativeTime } from "../data.ts";
import { vscode } from "../vscode.ts";
import { Button } from "./common.tsx";

export function HealthRing({ health, size = 112 }: { health: number; size?: number }) {
  const stroke = 9;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const tone = healthTone(health);
  return (
    <div class={`ring ring-${tone}`} style={{ width: size, height: size }} role="img" aria-label={`Health ${health} of 100`}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <circle class="ring-track" cx={size / 2} cy={size / 2} r={r} stroke-width={stroke} fill="none" />
        <circle
          class="ring-value"
          cx={size / 2}
          cy={size / 2}
          r={r}
          stroke-width={stroke}
          fill="none"
          stroke-linecap="round"
          stroke-dasharray={c}
          style={{ "--ring-c": c, "--ring-offset": c * (1 - health / 100) }}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      <div class="ring-label">
        <span class="ring-number">{health}</span>
        <span class="ring-caption">health</span>
      </div>
    </div>
  );
}

export function Header({ report, status, history = [] }: { report: Report; status: RunStatus; history?: Snapshot[] }) {
  const s = report.summary;
  const name = report.root.replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop() || "Project";
  return (
    <header class="header">
      <HealthRing health={s.health} />
      <div class="header-main">
        <div class="eyebrow">MaintAInable</div>
        <h1 class="title">
          {name}
          <span class={`title-word tone-${healthTone(s.health)}`}>{healthWord(s.health)}</span>
        </h1>
        <dl class="facts">
          <Fact label="Files" value={compact(s.files)} />
          <Fact label="Functions" value={compact(s.functions)} />
          <Fact label="Lines" value={compact(s.sloc)} />
          <Fact label="Hot" value={String(s.hot)} tone={s.hot ? "hot" : undefined} />
          <Fact label="Critical" value={String(s.critical)} tone={s.critical ? "critical" : undefined} />
        </dl>
        <Trend history={history} />
        <p class="subtle">
          {report.git.available
            ? `History: last ${report.git.windowDays} days, ${report.git.commitsScanned} commits${report.git.shallow ? " (shallow clone)" : ""}.`
            : report.git.note ?? "No git history, so risk uses complexity only."}{" "}
          Analyzed {relativeTime(report.generatedAt)}.
        </p>
      </div>
      <div class="header-actions">
        {status.kind === "running" ? (
          <span class="running" role="status">
            <span class="spinner" aria-hidden="true" />
            {status.message ?? "Analyzing"}
          </span>
        ) : (
          <Button kind="primary" onClick={() => vscode.postMessage({ type: "analyze" })}>
            Analyze again
          </Button>
        )}
        <Button kind="ghost" onClick={() => vscode.postMessage({ type: "export" })} title="Save the report as a page you can open in any browser or print to PDF, or as JSON">
          Export
        </Button>
      </div>
    </header>
  );
}

/** Health over time, from snapshots this computer kept after each analysis. */
export function Trend({ history }: { history: Snapshot[] }) {
  if (history.length < 2) {
    return <p class="trend trend-empty subtle">Health history starts with this analysis. Each new run adds a point here.</p>;
  }
  const w = 180;
  const h = 36;
  const pad = 3;
  const values = history.map((p) => p.health);
  const lo = Math.max(0, Math.min(...values) - 5);
  const hi = Math.min(100, Math.max(...values) + 5);
  const x = (i: number) => pad + (i * (w - 2 * pad)) / (history.length - 1);
  const y = (v: number) => h - pad - ((v - lo) / Math.max(1, hi - lo)) * (h - 2 * pad);
  const points = history.map((p, i) => `${x(i).toFixed(1)},${y(p.health).toFixed(1)}`).join(" ");
  const week = healthChange(history, 7);
  const last = history.length - 1;
  const word = !week || week.change === 0 ? "steady" : week.change > 0 ? "up" : "down";
  return (
    <div class="trend">
      <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`Health over the last ${history.length} analyses, from ${values[0]} to ${values[last]}`}>
        <polyline class="trend-line" points={points} fill="none" />
        <circle class="trend-dot" cx={x(last)} cy={y(values[last])} r="2.6" />
      </svg>
      <span class={`trend-text trend-${word}`}>
        {week && week.change !== 0 ? `${week.change > 0 ? "Up" : "Down"} ${Math.abs(week.change)}` : "Steady"}
        <span class="subtle"> since {week ? shortDate(week.since) : "the first run"}</span>
      </span>
    </div>
  );
}

function shortDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso.slice(0, 10) : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function Fact({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div class={`fact ${tone ? `fact-${tone}` : ""}`}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
