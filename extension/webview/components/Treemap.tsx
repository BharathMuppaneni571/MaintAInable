import { hierarchy, treemap, treemapSquarify, type HierarchyRectangularNode } from "d3-hierarchy";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { Band, FileReport, Report } from "../../src/report.ts";
import { breadcrumbs, fileTree, type TreeNode } from "../data.ts";
import type { Selection } from "./Drawer.tsx";

interface Props {
  report: Report;
  zoom: string;
  onZoom: (path: string) => void;
  bands: ReadonlySet<Band>;
  onSelect: (s: Selection) => void;
  selected: Selection | undefined;
}

type Rect = HierarchyRectangularNode<TreeNode>;

type TipState = { x: number; y: number; file: FileReport };

export function Treemap({ report, zoom, onZoom, bands, onSelect, selected }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const width = useWidth(box);
  const [tip, setTip] = useState<TipState | undefined>();
  const height = Math.round(Math.min(600, Math.max(340, width * 0.56)));
  const nodes = useMemo(() => layoutNodes(report, zoom, width, height), [report, zoom, width, height]);

  const filtering = bands.size < 4;
  const selectedPath = selected?.kind === "file" ? selected.path : undefined;
  const totalFiles = nodes.filter((n) => n.data.file).length;
  const hover = (e: MouseEvent, file: FileReport) => {
    const r = box.current!.getBoundingClientRect();
    setTip({ x: e.clientX - r.left, y: e.clientY - r.top, file });
  };

  return (
    <div class="treemap-wrap">
      <Crumbs zoom={zoom} onZoom={onZoom} files={totalFiles} />
      <div ref={box} class="treemap" style={{ height }} onMouseLeave={() => setTip(undefined)}>
        {nodes.map((n) =>
          n.data.file ? (
            <Tile
              key={"f:" + n.data.path}
              n={n}
              file={n.data.file}
              dim={filtering && !n.data.file.functions.some((f) => bands.has(f.band))}
              selected={selectedPath === n.data.path}
              onSelect={onSelect}
              onHover={hover}
            />
          ) : (
            <Folder key={"d:" + n.data.path} n={n} onZoom={onZoom} />
          ),
        )}
        {tip && <Tip {...tip} width={width} height={height} />}
      </div>
    </div>
  );
}

/** Tracks the width of an element as it resizes. */
function useWidth(box: { current: HTMLDivElement | null }): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return width;
}

function layoutNodes(report: Report, zoom: string, width: number, height: number): Rect[] {
  if (!width) return [];
  const root = hierarchy(fileTree(report.files, zoom))
    .sum((d) => (d.file ? Math.max(1, d.file.sloc) : 0))
    .sort((a, b) => (b.value ?? 0) - (a.value ?? 0));
  const layout = treemap<TreeNode>()
    .tile(treemapSquarify.ratio(1.25))
    .size([width, height])
    .round(true)
    .paddingInner(2)
    .paddingOuter((n) => (n.depth === 0 ? 0 : 3))
    .paddingTop((n) => (n.depth === 0 ? 0 : n.depth <= 2 ? 20 : 3));
  return (layout(root).descendants().slice(1) as Rect[]).filter((n) => n.x1 - n.x0 >= 1 && n.y1 - n.y0 >= 1);
}

function boxStyle(n: Rect) {
  return { transform: `translate(${n.x0}px, ${n.y0}px)`, width: n.x1 - n.x0, height: n.y1 - n.y0 };
}

function Crumbs({ zoom, onZoom, files }: { zoom: string; onZoom: (path: string) => void; files: number }) {
  const crumbs = breadcrumbs(zoom);
  const last = crumbs.length - 1;
  return (
    <nav class="crumbs" aria-label="Folder">
      {crumbs.map((c, i) =>
        i === last ? (
          <span key={c.path} class="crumb current" aria-current="page">
            {c.name}
          </span>
        ) : (
          <span key={c.path} class="crumb-item">
            <button class="crumb" onClick={() => onZoom(c.path)}>
              {c.name}
            </button>
            <span class="crumb-sep" aria-hidden="true">
              /
            </span>
          </span>
        ),
      )}
      <span class="crumb-meta">{files} files</span>
    </nav>
  );
}

function Folder({ n, onZoom }: { n: Rect; onZoom: (path: string) => void }) {
  if (n.depth > 2) return null;
  return (
    <div class={`folder depth-${n.depth}`} style={boxStyle(n)}>
      {n.x1 - n.x0 > 48 && (
        <button class="folder-label" onClick={() => onZoom(n.data.path)} title={`Zoom into ${n.data.path}`}>
          {n.data.name}
        </button>
      )}
    </div>
  );
}

interface TileProps {
  n: Rect;
  file: FileReport;
  dim: boolean;
  selected: boolean;
  onSelect: (s: Selection) => void;
  onHover: (e: MouseEvent, file: FileReport) => void;
}

function Tile({ n, file, dim, selected, onSelect, onHover }: TileProps) {
  const w = n.x1 - n.x0;
  const h = n.y1 - n.y0;
  const mix = Math.round(16 + 0.6 * file.risk);
  return (
    <button
      class={`tile band-${file.band} ${dim ? "dim" : ""} ${selected ? "selected" : ""}`}
      style={{ ...boxStyle(n), "--mix": `${mix}%` }}
      onClick={() => onSelect({ kind: "file", path: file.path })}
      onMouseMove={(e) => onHover(e, file)}
      aria-label={`${file.path}, risk ${file.risk}, ${file.sloc} lines`}
    >
      {w > 56 && h > 22 && <span class="tile-name">{n.data.name}</span>}
      {w > 40 && h > 40 && <span class="tile-risk">{file.risk}</span>}
    </button>
  );
}

function Tip({ x, y, file, width, height }: { x: number; y: number; file: FileReport; width: number; height: number }) {
  const worst = file.functions.filter((f) => f.qualifiedName !== "(top level)").sort((a, b) => b.risk - a.risk)[0];
  const left = Math.min(x + 14, width - 268);
  const top = y + 120 > height ? y - 104 : y + 16;
  return (
    <div class="tip" style={{ transform: `translate(${Math.max(4, left)}px, ${Math.max(4, top)}px)` }} role="tooltip">
      <div class="tip-path">{file.path}</div>
      <div class="tip-row">
        <span class={`dot dot-${file.band}`} /> Risk <b>{file.risk}</b>
        <span class="tip-sep">·</span>
        {file.sloc} lines
        <span class="tip-sep">·</span>
        {file.functions.length} functions
      </div>
      {file.churn && file.churn.commits > 0 && (
        <div class="tip-row subtle">
          {file.churn.commits} commits, {file.churn.authors} {file.churn.authors === 1 ? "author" : "authors"} recently
        </div>
      )}
      {worst && (
        <div class="tip-row subtle">
          Riskiest: <span class="mono">{worst.qualifiedName}</span> ({worst.risk})
        </div>
      )}
    </div>
  );
}
