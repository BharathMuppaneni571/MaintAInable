import { hierarchy, treemap, treemapSquarify, type HierarchyRectangularNode } from "d3-hierarchy";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { Band, FileReport, Report } from "../../src/report.ts";
import { breadcrumbs, changedPaths, fileTree, type TreeNode } from "../data.ts";
import { reducedMotion } from "../vscode.ts";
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

/** Where the next layout should grow from: the folder that was clicked, or "out" for a step back. */
type ZoomFrom = { x: number; y: number; w: number; h: number } | "out";

const ZOOM_MS = 200;
const EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)";

export function Treemap({ report, zoom, onZoom, bands, onSelect, selected }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const width = useWidth(box);
  const [tip, setTip] = useState<TipState | undefined>();
  const height = Math.round(Math.min(600, Math.max(340, width * 0.56)));
  const nodes = useMemo(() => layoutNodes(report, zoom, width, height), [report, zoom, width, height]);
  const changed = useMemo(() => changedPaths(report), [report]);
  const layer = useRef<HTMLDivElement>(null);
  const zoomFrom = useRef<ZoomFrom | undefined>();

  // A zoom started by a click grows the new layout out of the folder it came
  // from, so the eye can follow where it went. Keyboard zooms and reduced
  // motion switch at once.
  const zoomTo = (path: string, from?: ZoomFrom) => {
    zoomFrom.current = from && !reducedMotion() ? from : undefined;
    onZoom(path);
  };
  useLayoutEffect(() => {
    const from = zoomFrom.current;
    zoomFrom.current = undefined;
    const el = layer.current;
    if (!from || !el || typeof el.animate !== "function" || !width) return;
    const start = from === "out" ? "scale(1.04)" : `translate(${from.x}px, ${from.y}px) scale(${from.w / width}, ${from.h / height})`;
    el.animate(
      [
        { transform: start, opacity: from === "out" ? 0.6 : 1 },
        { transform: "none", opacity: 1 },
      ],
      { duration: ZOOM_MS, easing: EASE_OUT },
    );
  }, [zoom]);

  const filtering = bands.size < 4;
  const selectedPath = selected?.kind === "file" ? selected.path : undefined;
  const totalFiles = nodes.filter((n) => n.data.file).length;
  const hover = (e: MouseEvent, file: FileReport) => {
    const r = box.current!.getBoundingClientRect();
    setTip({ x: e.clientX - r.left, y: e.clientY - r.top, file });
  };

  return (
    <div class="treemap-wrap">
      <Crumbs zoom={zoom} onZoom={(p, e) => zoomTo(p, e.detail !== 0 ? "out" : undefined)} files={totalFiles} />
      <div ref={box} class="treemap" style={{ height }} onMouseLeave={() => setTip(undefined)}>
        <div ref={layer} class="map-layer">
          {nodes.map((n) =>
            n.data.file ? (
              <Tile
                key={"f:" + n.data.path}
                n={n}
                file={n.data.file}
                dim={filtering && !n.data.file.functions.some((f) => bands.has(f.band))}
                changed={changed.has(n.data.path)}
                selected={selectedPath === n.data.path}
                onSelect={onSelect}
                onHover={hover}
              />
            ) : (
              <Folder key={"d:" + n.data.path} n={n} onZoom={(p, e) => zoomTo(p, e.detail !== 0 ? { x: n.x0, y: n.y0, w: n.x1 - n.x0, h: n.y1 - n.y0 } : undefined)} />
            ),
          )}
        </div>
        {tip && <Tip {...tip} width={width} height={height} />}
      </div>
      <Legend changes={changed.size > 0 ? report.changes?.base : undefined} />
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
  return {
    transform: `translate(${n.x0}px, ${n.y0}px)`,
    width: n.x1 - n.x0,
    height: n.y1 - n.y0,
  };
}

/** What the boxes mean, so nobody has to guess. */
function Legend({ changes }: { changes: string | undefined }) {
  return (
    <div class="map-legend">
      <span>
        <span class="swatch" aria-hidden="true" /> Box size: lines of code
      </span>
      <span>
        <span class="swatch swatch-scale" aria-hidden="true" /> Color: risk, from low to critical
      </span>
      {changes !== undefined && (
        <span>
          <span class="swatch swatch-changed" aria-hidden="true" /> Outlined: changed since {changes === "HEAD" || !changes ? "your last commit" : changes}
        </span>
      )}
    </div>
  );
}

type ZoomHandler = (path: string, e: MouseEvent) => void;

function Crumbs({ zoom, onZoom, files }: { zoom: string; onZoom: ZoomHandler; files: number }) {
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
            <button class="crumb" onClick={(e) => onZoom(c.path, e)}>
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

function Folder({ n, onZoom }: { n: Rect; onZoom: ZoomHandler }) {
  if (n.depth > 2) return null;
  return (
    <div class={`folder depth-${n.depth}`} style={boxStyle(n)}>
      {n.x1 - n.x0 > 48 && (
        <button class="folder-label" onClick={(e) => onZoom(n.data.path, e)} title={`Zoom into ${n.data.path}`}>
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
  changed: boolean;
  selected: boolean;
  onSelect: (s: Selection) => void;
  onHover: (e: MouseEvent, file: FileReport) => void;
}

function Tile({ n, file, dim, changed, selected, onSelect, onHover }: TileProps) {
  const w = n.x1 - n.x0;
  const h = n.y1 - n.y0;
  const mix = Math.round(16 + 0.6 * file.risk);
  return (
    <button
      class={`tile band-${file.band} ${dim ? "dim" : ""} ${changed ? "changed" : ""} ${selected ? "selected" : ""}`}
      style={{ ...boxStyle(n), "--mix": `${mix}%` }}
      onClick={() => onSelect({ kind: "file", path: file.path })}
      onMouseMove={(e) => onHover(e, file)}
      aria-label={`${file.path}, risk ${file.risk}, ${file.sloc} lines${changed ? ", changed" : ""}`}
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
    <div
      class="tip"
      style={{
        transform: `translate(${Math.max(4, left)}px, ${Math.max(4, top)}px)`,
      }}
      role="tooltip"
    >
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
