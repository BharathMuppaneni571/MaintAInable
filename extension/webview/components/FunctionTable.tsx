import { useMemo, useState } from "preact/hooks";
import type { Band, Report } from "../../src/report.ts";
import { filterRows, functionRows, sortRows, type Row, type SortKey } from "../data.ts";
import { Location, RiskBadge } from "./common.tsx";
import type { Selection } from "./Drawer.tsx";

const COLUMNS: { key: SortKey; label: string; numeric: boolean; title?: string }[] = [
  { key: "risk", label: "Risk", numeric: true },
  { key: "name", label: "Function", numeric: false },
  { key: "cognitive", label: "Cognitive", numeric: true, title: "How hard the code is to follow" },
  { key: "nesting", label: "Nesting", numeric: true, title: "Deepest level of nested blocks" },
  { key: "sloc", label: "Lines", numeric: true, title: "Lines of code, without blanks and comments" },
  { key: "churn", label: "Commits", numeric: true, title: "Commits that touched it recently" },
];

const PAGE = 100;

export function FunctionTable({ report, bands, onSelect, selected }: { report: Report; bands: ReadonlySet<Band>; onSelect: (s: Selection) => void; selected?: Selection }) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>({ key: "risk", desc: true });
  const [shown, setShown] = useState(PAGE);
  const all = useMemo(() => functionRows(report), [report]);
  const rows = useMemo(() => sortRows(filterRows(all, query, bands), sort.key, sort.desc), [all, query, bands, sort]);
  const selectedId = selected?.kind === "function" ? selected.id : undefined;

  const onQuery = (e: Event) => {
    setQuery((e.target as HTMLInputElement).value);
    setShown(PAGE);
  };
  const onSort = (key: SortKey) => setSort((s) => (s.key === key ? { key, desc: !s.desc } : { key, desc: key !== "name" }));

  return (
    <div class="table-wrap">
      <div class="table-tools">
        <input
          class="search"
          type="search"
          placeholder="Filter by function or file"
          value={query}
          onInput={onQuery}
          aria-label="Filter functions"
        />
        <span class="subtle">
          {rows.length === all.length ? `${all.length} functions` : `${rows.length} of ${all.length} functions`}
        </span>
      </div>
      <table class="table">
        <HeadRow sort={sort} onSort={onSort} />
        <tbody>
          {rows.slice(0, shown).map((r) => (
            <FunctionRow key={r.id} row={r} selected={selectedId === r.id} onSelect={onSelect} />
          ))}
        </tbody>
      </table>
      {rows.length === 0 && <p class="table-empty">No functions match.</p>}
      {rows.length > shown && (
        <button class="link more" onClick={() => setShown(shown + PAGE)}>
          Show {Math.min(PAGE, rows.length - shown)} more
        </button>
      )}
    </div>
  );
}

type Sort = { key: SortKey; desc: boolean };

function HeadRow({ sort, onSort }: { sort: Sort; onSort: (key: SortKey) => void }) {
  const dir = (key: SortKey) => (sort.key !== key ? undefined : sort.desc ? "desc" : "asc");
  return (
    <thead>
      <tr>
        {COLUMNS.map((c) => (
          <th
            key={c.key}
            class={c.numeric ? "num" : ""}
            aria-sort={dir(c.key) === "desc" ? "descending" : dir(c.key) === "asc" ? "ascending" : "none"}
            title={c.title}
          >
            <button class="th-button" onClick={() => onSort(c.key)}>
              {c.label}
              <span class={`sort ${dir(c.key) ?? ""}`} aria-hidden="true" />
            </button>
          </th>
        ))}
      </tr>
    </thead>
  );
}

function FunctionRow({ row: r, selected, onSelect }: { row: Row; selected: boolean; onSelect: (s: Selection) => void }) {
  const choose = () => onSelect({ kind: "function", id: r.id });
  return (
    <tr
      class={selected ? "selected" : ""}
      tabIndex={0}
      onClick={choose}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        choose();
      }}
    >
      <td class="num">
        <RiskBadge risk={r.risk} band={r.band} />
      </td>
      <td class="fn-cell">
        <span class="fn-name">{r.qualifiedName}</span>
        <Location path={r.path} line={r.line} />
      </td>
      <td class="num">{r.cognitive}</td>
      <td class="num">{r.nesting}</td>
      <td class="num">{r.sloc}</td>
      <td class="num">{r.churn || <span class="muted">–</span>}</td>
    </tr>
  );
}
