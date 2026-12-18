import { useState } from "preact/hooks";
import type { Insights as InsightsData } from "../../src/report.ts";
import { tiles, type Tile } from "../../src/insights.ts";
import type { Selection } from "./Drawer.tsx";

const SHOWN = 5;

/** What happened to code after it was written: rewrites, tests, review time and the rest. */
export function Insights({ insights, onSelect }: { insights: InsightsData; onSelect: (s: Selection) => void }) {
  const list = tiles(insights);
  if (list.length === 0) return null;
  return (
    <section class="panel insights" aria-label="Outcomes">
      <div class="panel-head">
        <div>
          <h2 class="panel-title">Outcomes</h2>
          <p class="subtle">What happened to the code after it was written, from your git history. Worked out on this computer.</p>
        </div>
      </div>
      <ul class="outcomes">
        {list.map((t) => (
          <TileView key={t.id} tile={t} />
        ))}
      </ul>
      <div class="insight-lists">
        {insights.drifted && insights.drifted.length > 0 && (
          <RowList
            title="Copies that drifted"
            rows={insights.drifted.map((d) => ({
              key: d.id,
              name: d.name,
              sub: `twin ${d.twinName} in ${d.twinPath}`,
              value: `${Math.round(d.before * 100)}% → ${Math.round(d.now * 100)}%`,
              select: { kind: "change", id: d.id } as Selection,
            }))}
            onSelect={onSelect}
          />
        )}
        {insights.cost && insights.cost.top.length > 0 && (
          <RowList
            title="Costliest to keep changing"
            rows={insights.cost.top.map((c) => ({ key: c.id, name: c.name, sub: c.path, value: `${c.cognitive} × ${c.commits}`, select: { kind: "function", id: c.id } as Selection }))}
            onSelect={onSelect}
          />
        )}
        {insights.review && insights.review.top.length > 0 && (
          <RowList
            title="Slowest to review (estimate)"
            rows={insights.review.top.map((r) => ({ key: r.id, name: r.name, sub: r.path, value: `${r.minutes} min`, select: { kind: "change", id: r.id } as Selection }))}
            onSelect={onSelect}
          />
        )}
      </div>
    </section>
  );
}

function TileView({ tile }: { tile: Tile }) {
  return (
    <li class={`outcome tone-${tile.tone}`}>
      <span class="outcome-label">
        {tile.label}
        {tile.estimate && <span class="estimate">estimate</span>}
      </span>
      <span class="outcome-value">{tile.value}</span>
      <span class="outcome-detail">{tile.detail}</span>
    </li>
  );
}

interface Row {
  key: string;
  name: string;
  sub: string;
  value: string;
  select: Selection;
}

function RowList({ title, rows, onSelect }: { title: string; rows: Row[]; onSelect: (s: Selection) => void }) {
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? rows : rows.slice(0, SHOWN);
  return (
    <div class="insight-list">
      <h3 class="d-h">{title}</h3>
      <ul class="d-fns">
        {visible.map((r) => (
          <li key={r.key}>
            <button class="row-button" onClick={() => onSelect(r.select)} title={r.sub}>
              <span class="fn-name">{r.name}</span>
              <span class="subtle ellipsis">{r.sub}</span>
              <span class="insight-value">{r.value}</span>
            </button>
          </li>
        ))}
      </ul>
      {rows.length > SHOWN && (
        <button class="link more" onClick={() => setExpanded(!expanded)}>
          {expanded ? "Show fewer" : `Show ${rows.length - SHOWN} more`}
        </button>
      )}
    </div>
  );
}
