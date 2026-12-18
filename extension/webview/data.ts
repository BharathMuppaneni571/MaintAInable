// Pure helpers for the dashboard. No DOM, so they run in Node tests.

import { PRESET_LIMITS } from "../src/limits.ts";
import type { Band, ChangedFunction, FileReport, FunctionReport, Report } from "../src/report.ts";

export const CAPS = { cognitive: 30, cyclomatic: 20, nesting: 6, sloc: 100, params: 8 } as const;
const BALANCED = PRESET_LIMITS.balanced;
/** Where each metric starts to need review and refactoring, matching the analyzer's balanced verdict rules. */
export const LIMITS = {
  cognitive: [BALANCED.cognitive.review, BALANCED.cognitive.refactor],
  cyclomatic: [10, 20],
  nesting: [BALANCED.nesting.review, BALANCED.nesting.refactor],
  sloc: [BALANCED.sloc.review, BALANCED.sloc.refactor],
  params: [BALANCED.params.review, BALANCED.params.refactor],
} as const;

export type MetricKey = keyof typeof CAPS;

// One rule for bands, shared with the extension host.
export { bandOf } from "../src/model.ts";

export function healthTone(health: number): "good" | "fair" | "poor" {
  return health >= 70 ? "good" : health >= 40 ? "fair" : "poor";
}

export function healthWord(health: number): string {
  return health >= 85 ? "Healthy" : health >= 70 ? "Mostly healthy" : health >= 40 ? "Needs attention" : "Hard to maintain";
}

export function metricLevel(key: MetricKey, value: number): "ok" | "review" | "refactor" {
  const [review, refactor] = LIMITS[key];
  return value > refactor ? "refactor" : value >= review ? "review" : "ok";
}

export interface Row {
  id: string;
  path: string;
  name: string;
  qualifiedName: string;
  line: number;
  risk: number;
  band: Band;
  cognitive: number;
  nesting: number;
  sloc: number;
  churn: number;
  fn: FunctionReport;
}

export function functionRows(report: Report): Row[] {
  const rows: Row[] = [];
  for (const file of report.files) {
    for (const fn of file.functions) {
      if (fn.qualifiedName === "(top level)") continue;
      rows.push({
        id: fn.id,
        path: file.path,
        name: fn.name,
        qualifiedName: fn.qualifiedName,
        line: fn.range.startLine,
        risk: fn.risk,
        band: fn.band,
        cognitive: fn.metrics.cognitive,
        nesting: fn.metrics.nesting,
        sloc: fn.metrics.sloc,
        churn: fn.churn?.commits ?? 0,
        fn,
      });
    }
  }
  return rows;
}

export type SortKey = "risk" | "cognitive" | "nesting" | "sloc" | "churn" | "name";

export function sortRows(rows: Row[], key: SortKey, desc: boolean): Row[] {
  const dir = desc ? -1 : 1;
  return [...rows].sort((a, b) => {
    const d = key === "name" ? a.qualifiedName.localeCompare(b.qualifiedName) : a[key] - b[key];
    return d !== 0 ? d * dir : b.risk - a.risk || a.id.localeCompare(b.id);
  });
}

export function filterRows(rows: Row[], query: string, bands: ReadonlySet<Band>): Row[] {
  const q = query.trim().toLowerCase();
  return rows.filter((r) => bands.has(r.band) && (!q || r.qualifiedName.toLowerCase().includes(q) || r.path.toLowerCase().includes(q)));
}

/** A folder tree of files for the treemap. Leaves are files sized by lines of code. */
export interface TreeNode {
  name: string;
  path: string;
  file?: FileReport;
  children?: TreeNode[];
}

export function fileTree(files: FileReport[], under = ""): TreeNode {
  const root: TreeNode = { name: under.split("/").pop() || "project", path: under, children: [] };
  const prefix = under ? under + "/" : "";
  for (const file of files) {
    if (prefix && !file.path.startsWith(prefix)) continue;
    const parts = file.path.slice(prefix.length).split("/");
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const p = prefix + parts.slice(0, i + 1).join("/");
      let next = node.children!.find((c) => c.path === p && c.children);
      if (!next) {
        next = { name: parts[i], path: p, children: [] };
        node.children!.push(next);
      }
      node = next;
    }
    node.children!.push({ name: parts[parts.length - 1], path: file.path, file });
  }
  return collapse(root, true);
}

/** Merge folders that hold a single folder, like `src/main/java`, so the map isn't nested boxes in boxes. */
function collapse(node: TreeNode, isRoot: boolean): TreeNode {
  if (!node.children) return node;
  let n = node;
  while (!isRoot && n.children && n.children.length === 1 && n.children[0].children) {
    const only = n.children[0];
    n = { name: `${n.name}/${only.name}`, path: only.path, children: only.children };
  }
  return { ...n, children: n.children!.map((c) => collapse(c, false)) };
}

export function breadcrumbs(path: string): { name: string; path: string }[] {
  const crumbs = [{ name: "project", path: "" }];
  if (!path) return crumbs;
  const parts = path.split("/");
  parts.forEach((p, i) => crumbs.push({ name: p, path: parts.slice(0, i + 1).join("/") }));
  return crumbs;
}

export function verdictOrder(c: ChangedFunction): number {
  return c.verdict === "refactor" ? 0 : c.verdict === "review" ? 1 : 2;
}

export function relativeTime(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return new Date(iso).toLocaleDateString();
}

export function compact(n: number): string {
  return n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}
