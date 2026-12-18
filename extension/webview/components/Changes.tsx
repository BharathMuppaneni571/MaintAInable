import { useEffect, useState } from "preact/hooks";
import type { ChangedFunction, Changes as ChangesData, Coupling, Metrics } from "../../src/report.ts";
import { missingPartners } from "../../src/coupling.ts";
import { verdictOrder } from "../data.ts";
import { saveState, savedValue } from "../vscode.ts";
import { Location, VerdictGlyph, VerdictPill } from "./common.tsx";
import type { Selection } from "./Drawer.tsx";

export function Changes({ changes, coupling, onSelect }: { changes: ChangesData; coupling?: Coupling[]; onSelect: (s: Selection) => void }) {
  const [showPass, setShowPass] = useState(false);
  const s = changes.summary;
  const sorted = [...changes.functions].sort((a, b) => verdictOrder(a) - verdictOrder(b));
  const flagged = sorted.filter((c) => c.verdict !== "pass");
  const passed = sorted.filter((c) => c.verdict === "pass");
  const base = changes.base === "HEAD" ? "your last commit" : changes.base;
  const missing = missingPartners(
    coupling,
    changes.functions.map((c) => c.path),
  );

  return (
    <section class="panel changes" aria-label="Changes">
      <div class="panel-head">
        <div>
          <h2 class="panel-title">Changes since {base}</h2>
          <p class="subtle">
            {changes.functions.length === 0
              ? "No new or changed functions yet. Edit and save a file to get a verdict."
              : `${changes.functions.length} new or changed ${changes.functions.length === 1 ? "function" : "functions"} in ${s.files} ${s.files === 1 ? "file" : "files"}.`}
          </p>
        </div>
        <div class="verdict-counts">
          <Count verdict="refactor" n={s.refactor} label="Refactor" />
          <Count verdict="review" n={s.review} label="Review" />
          <Count verdict="pass" n={s.pass} label="Pass" />
        </div>
      </div>
      {flagged.length > 0 && (
        <ul class="change-list">
          {flagged.map((c) => (
            <ChangeCard key={c.id} change={c} onSelect={onSelect} />
          ))}
        </ul>
      )}
      {flagged.length === 0 && passed.length > 0 && <CleanPass ids={passed.map((c) => c.id)} />}
      {passed.length > 0 && (
        <div class="pass-group">
          <button class="link" aria-expanded={showPass} onClick={() => setShowPass(!showPass)}>
            <span class={`chev ${showPass ? "open" : ""}`} aria-hidden="true" />
            {passed.length} {passed.length === 1 ? "function passes" : "functions pass"}
          </button>
          {showPass && (
            <ul class="pass-list">
              {passed.map((c) => (
                <li key={c.id}>
                  <button class="row-button" onClick={() => onSelect({ kind: "change", id: c.id })}>
                    <VerdictGlyph verdict="pass" />
                    <span class="fn-name">{c.qualifiedName}</span>
                    <Location path={c.path} line={c.range.startLine} />
                    <span class="tag">{c.status}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {missing.length > 0 && (
        <div class="partners-note">
          <p class="subtle">Not in this change, but these usually change along with files that are:</p>
          <ul class="pass-list">
            {missing.map((m) => (
              <li key={m.path}>
                <button class="row-button" onClick={() => onSelect({ kind: "file", path: m.path })} title={`${m.shared} commits changed both`}>
                  <span class="fn-name">{m.path.split("/").pop()}</span>
                  <span class="subtle">
                    with {m.with.split("/").pop()}, {m.shared} times
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function Count({ verdict, n, label }: { verdict: "refactor" | "review" | "pass"; n: number; label: string }) {
  return (
    <div class={`count count-${verdict} ${n === 0 ? "zero" : ""}`}>
      <span class="count-n">{n}</span>
      <span class="count-label">{label}</span>
    </div>
  );
}

function ChangeCard({ change, onSelect }: { change: ChangedFunction; onSelect: (s: Selection) => void }) {
  return (
    <li>
      <button class={`change-card card-${change.verdict}`} onClick={() => onSelect({ kind: "change", id: change.id })}>
        <div class="change-top">
          <VerdictPill verdict={change.verdict} />
          <span class="fn-name">{change.qualifiedName}</span>
          <span class="tag">{change.status}</span>
        </div>
        <Location path={change.path} line={change.range.startLine} />
        <ul class="reasons">
          {change.reasons.slice(0, 3).map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
        <Deltas now={change.metrics} before={change.before} />
      </button>
    </li>
  );
}

const SHOWN: { key: keyof Metrics; label: string }[] = [
  { key: "cognitive", label: "cognitive" },
  { key: "nesting", label: "nesting" },
  { key: "sloc", label: "lines" },
  { key: "params", label: "params" },
];

export function Deltas({ now, before }: { now: Metrics; before?: Metrics }) {
  return (
    <div class="deltas">
      {SHOWN.map(({ key, label }) => {
        const d = before ? now[key] - before[key] : 0;
        return (
          <span key={key} class="delta">
            <span class="delta-label">{label}</span>
            {before && d !== 0 && <span class="delta-before">{before[key]}→</span>}
            <span class="delta-now">{now[key]}</span>
            {d !== 0 && <span class={`delta-diff ${d > 0 ? "up" : "down"}`}>{d > 0 ? `+${d}` : d}</span>}
          </span>
        );
      })}
    </div>
  );
}

/**
 * Every changed function passes: a quiet check mark that draws itself the
 * first time this set of changes passes, and stays still after that.
 */
function CleanPass({ ids }: { ids: string[] }) {
  const key = [...ids].sort().join("\n");
  const [draw] = useState(() => savedValue<string>("cleanPass") !== key);
  useEffect(() => saveState({ cleanPass: key }), [key]);
  return (
    <p class="clean-pass" role="status">
      <svg class={`clean-mark ${draw ? "draw" : ""}`} width="20" height="20" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M3 8.5l3.2 3.2L13 4.8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
      {ids.length === 1 ? "The changed function passes." : `All ${ids.length} changed functions pass.`}
    </p>
  );
}
