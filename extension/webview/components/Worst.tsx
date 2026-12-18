import { useMemo } from "preact/hooks";
import type { Report } from "../../src/report.ts";
import { functionRows, sortRows } from "../data.ts";
import { Location, RiskBadge } from "./common.tsx";
import type { Selection } from "./Drawer.tsx";

const COUNT = 10;

/** The ten riskiest functions, with why, as a short to-do list. */
export function Worst({ report, onSelect, selected }: { report: Report; onSelect: (s: Selection) => void; selected?: Selection }) {
  const rows = useMemo(() => sortRows(functionRows(report).filter((r) => !r.fn.ignored), "risk", true).slice(0, COUNT), [report]);
  const selectedId = selected?.kind === "function" ? selected.id : undefined;
  if (rows.length === 0) return <p class="subtle worst-empty">No functions found yet.</p>;
  return (
    <ol class="worst">
      {rows.map((r, i) => (
        <li key={r.id}>
          <button class={`worst-row ${selectedId === r.id ? "selected" : ""}`} onClick={() => onSelect({ kind: "function", id: r.id })}>
            <span class="worst-rank">{i + 1}</span>
            <RiskBadge risk={r.risk} band={r.band} />
            <span class="worst-main">
              <span class="worst-top">
                <span class="fn-name">{r.qualifiedName}</span>
                <Location path={r.path} line={r.line} />
              </span>
              <span class="worst-why subtle">{r.fn.reasons.slice(0, 2).join(" · ") || "Mostly from how often it changes."}</span>
            </span>
            <span class="worst-stats subtle">
              {r.cognitive} cognitive · {r.sloc} lines{r.churn ? ` · ${r.churn} commits` : ""}
            </span>
          </button>
        </li>
      ))}
    </ol>
  );
}
