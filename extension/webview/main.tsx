import { render } from "preact";
import { useEffect, useMemo, useState } from "preact/hooks";
import type { ToWebview, RunStatus } from "../src/messages.ts";
import type { Band, Report } from "../src/report.ts";
import { Changes } from "./components/Changes.tsx";
import { Checks } from "./components/Checks.tsx";
import { Insights } from "./components/Insights.tsx";
import { Drawer, type Selection } from "./components/Drawer.tsx";
import { Header } from "./components/Header.tsx";
import { BandBar } from "./components/BandBar.tsx";
import { FunctionTable } from "./components/FunctionTable.tsx";
import { Treemap } from "./components/Treemap.tsx";
import { Worst } from "./components/Worst.tsx";
import { Empty, Loading, ErrorState } from "./components/States.tsx";
import { onTablistKey } from "./components/common.tsx";
import { saveState, vscode } from "./vscode.ts";
import "./styles.css";
import type { Snapshot } from "../src/history.ts";

type Tab = "map" | "functions" | "worst";
interface Saved {
  tab: Tab;
  zoom: string;
}

const ALL_BANDS: Band[] = ["cool", "warm", "hot", "critical"];

/** Clicking the only shown band shows them all again; clicking one while all show isolates it. */
function nextBands(prev: ReadonlySet<Band>, band: Band): Set<Band> {
  if (prev.has(band) && prev.size === 1) return new Set(ALL_BANDS);
  if (prev.size === ALL_BANDS.length) return new Set([band]);
  const next = new Set(prev);
  if (next.has(band)) next.delete(band);
  else next.add(band);
  return next.size ? next : new Set(ALL_BANDS);
}

/** Listens for the extension host and tells it the page is ready. */
function useHost(onFocus: (s: Selection) => void) {
  const [report, setReport] = useState<Report | undefined>();
  const [history, setHistory] = useState<Snapshot[]>([]);
  const [status, setStatus] = useState<RunStatus>({ kind: "idle" });
  const [received, setReceived] = useState(false);
  const [sample, setSample] = useState(false);

  useEffect(() => {
    const onMessage = (e: MessageEvent<ToWebview>) => {
      const m = e.data;
      if (m.type === "report") {
        setReport(m.report);
        setHistory(m.history ?? []);
        setSample(m.sample === true);
        setReceived(true);
      }
      if (m.type === "report" || m.type === "status") setStatus(m.status);
      if (m.type === "focus") onFocus({ kind: "function", id: m.id });
    };
    window.addEventListener("message", onMessage);
    vscode.postMessage({ type: "ready" });
    return () => window.removeEventListener("message", onMessage);
  }, []);

  return { report, history, status, received, sample };
}

function App() {
  const saved = vscode.getState<Saved>();
  const [tab, setTab] = useState<Tab>(saved?.tab ?? "map");
  const [zoom, setZoom] = useState(saved?.zoom ?? "");
  const [selection, setSelection] = useState<Selection | undefined>();
  const [bands, setBands] = useState<Set<Band>>(new Set(ALL_BANDS));
  const { report, history, status, received, sample } = useHost(setSelection);

  useEffect(() => saveState({ tab, zoom }), [tab, zoom]);

  // A zoom into a folder that no longer exists falls back to the whole project.
  useEffect(() => {
    if (report && zoom && !report.files.some((f) => f.path.startsWith(zoom + "/"))) setZoom("");
  }, [report, zoom]);

  const toggleBand = useMemo(() => (band: Band) => setBands((prev) => nextBands(prev, band)), []);

  if (!report) return <NoReport received={received} status={status} />;

  return (
    <div class="page">
      <Header report={report} status={status} history={history} sample={sample} />
      {report.changes && <Changes changes={report.changes} coupling={report.coupling} onSelect={setSelection} />}
      {report.issues && <Checks issues={report.issues} />}
      {report.insights && <Insights insights={report.insights} onSelect={setSelection} />}
      <section class="panel explore" aria-label="Explore">
        <ExploreHead tab={tab} onTab={setTab} />
        <BandBar report={report} selected={bands} onToggle={toggleBand} />
        {tab === "map" && <Treemap report={report} zoom={zoom} onZoom={setZoom} bands={bands} onSelect={setSelection} selected={selection} />}
        {tab === "functions" && <FunctionTable report={report} bands={bands} onSelect={setSelection} selected={selection} />}
        {tab === "worst" && <Worst report={report} onSelect={setSelection} selected={selection} />}
      </section>
      <Drawer report={report} sample={sample} selection={selection} onClose={() => setSelection(undefined)} onSelect={setSelection} />
    </div>
  );
}

function NoReport({ received, status }: { received: boolean; status: RunStatus }) {
  if (!received) return <Loading message="Loading" />;
  if (status.kind === "running") return <Loading message={status.message ?? "Analyzing your project"} />;
  if (status.kind === "error") return <ErrorState message={status.message} />;
  return <Empty />;
}

const HINTS: Record<Tab, string> = {
  map: "Box size is lines of code. Color is risk.",
  functions: "Click a column to sort.",
  worst: "Start here. Each one shows why it scores high.",
};

const TABS: { id: Tab; label: string }[] = [
  { id: "map", label: "Heatmap" },
  { id: "functions", label: "List" },
  { id: "worst", label: "Worst 10" },
];

/** Tabs follow the ARIA pattern: one tab stop, Left and Right (or Home and End) move between them. */
function ExploreHead({ tab, onTab }: { tab: Tab; onTab: (t: Tab) => void }) {
  return (
    <div class="explore-head">
      <div class="tabs" role="tablist" aria-label="Views" onKeyDown={onTablistKey}>
        {TABS.map((t) => (
          <button key={t.id} id={`tab-${t.id}`} role="tab" aria-selected={tab === t.id} tabIndex={tab === t.id ? 0 : -1} class="tab" onClick={() => onTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      <p class="hint">{HINTS[tab]}</p>
    </div>
  );
}

render(<App />, document.getElementById("app")!);
