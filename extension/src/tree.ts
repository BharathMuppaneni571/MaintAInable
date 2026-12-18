// The sidebar: what changed first, then the riskiest code, then project facts.

import * as vscode from "vscode";
import { bandIcon, verdictIcon } from "./colors.ts";
import { type NextUp, type ReportIndex, metricLine, nextUp, plural, sparkline, verdictLabel } from "./model.ts";
import { type Snapshot, healthChange } from "./history.ts";
import { type CheckInfo, enabledChecks, issueCounts, visibleIssues } from "./checks.ts";
import type { ChangedFunction, FileReport, FunctionReport, Issue, Range, Report } from "./report.ts";
import type { Store } from "./store.ts";

type Node =
  | { kind: "section"; id: "changes" | "hotspots" | "checks" | "project"; label: string; description?: string }
  | { kind: "checkGroup"; info: CheckInfo; warnings: number; notes: number; issues: Issue[] }
  | { kind: "issue"; issue: Issue }
  | { kind: "change"; change: ChangedFunction }
  | { kind: "passGroup"; items: ChangedFunction[] }
  | { kind: "hotspot"; id: string }
  | { kind: "fact"; label: string; description?: string; icon: string; tooltip?: string }
  | { kind: "skippedGroup" }
  | { kind: "skipped"; path: string; reason: string }
  | { kind: "paused"; description: string }
  | { kind: "nextUp"; next: NextUp };

export interface RevealArgs {
  path: string;
  range: Range;
  /** Select the whole range instead of putting the cursor at its start. */
  select?: boolean;
}

function reveal(path: string, range: Range): vscode.Command {
  return { command: "maintainable.reveal", title: "Go to Function", arguments: [{ path, range } satisfies RevealArgs] };
}

export class OverviewTree implements vscode.TreeDataProvider<Node> {
  private readonly changed = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.changed.event;

  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
    store.onDidChange(() => this.changed.fire(undefined));
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("maintainable.checks") || e.affectsConfiguration("maintainable.problems")) this.changed.fire(undefined);
    });
  }

  /** Issues from the other checks that are switched on, in one list. */
  private issues(index: ReportIndex): Issue[] {
    const config = vscode.workspace.getConfiguration("maintainable");
    if (config.get<string>("problems", "all") === "off") return [];
    return [
      ...visibleIssues(
        index,
        enabledChecks((k) => config.get<boolean>(`checks.${k}`)),
      ).values(),
    ].flat();
  }

  getChildren(node?: Node): Node[] {
    const index = this.store.index;
    // While paused the sidebar says so, and one click brings everything back.
    if (!node && this.store.isPaused()) return [{ kind: "paused", description: this.store.pauseDescription ?? "Paused." }];
    if (!index) return [];
    if (!node) {
      const next = nextUp(index);
      return [...(next ? [{ kind: "nextUp", next } as Node] : []), ...rootSections(index.report, this.issues(index))];
    }
    switch (node.kind) {
      case "section":
        if (node.id === "changes") return changeNodes(index.report.changes?.functions ?? []);
        if (node.id === "hotspots") return hotspotNodes(index);
        if (node.id === "checks") return checkGroups(this.issues(index));
        return this.projectFacts();
      case "checkGroup":
        return node.issues.map((issue) => ({ kind: "issue", issue }));
      case "passGroup":
        return node.items.map((change) => ({ kind: "change", change }));
      case "skippedGroup":
        return index.report.skipped.map((s) => ({ kind: "skipped", path: s.path, reason: s.reason }));
      default:
        return [];
    }
  }

  private projectFacts(): Node[] {
    const r = this.store.report!;
    const s = r.summary;
    const facts: Node[] = [
      {
        kind: "fact",
        label: `Health ${s.health}`,
        description: healthTrend(this.store.history),
        icon: "pulse",
        tooltip: "100 minus the average risk of the riskiest fifth of functions, weighted by length. The line shows the last scans, oldest first.",
      },
      { kind: "fact", label: plural(s.functions, "function"), description: `${plural(s.files, "file")} · ${s.sloc.toLocaleString()} lines`, icon: "symbol-method" },
      { kind: "fact", label: `${s.bands.critical} critical · ${s.bands.hot} hot`, description: `${s.bands.warm} warm · ${s.bands.cool} cool`, icon: "flame" },
    ];
    if (r.git.available) {
      facts.push({
        kind: "fact",
        label: `${plural(r.git.commitsScanned, "commit")} in the last ${r.git.windowDays} days`,
        icon: "git-commit",
        description: r.git.note ? "partial" : undefined,
        tooltip: r.git.note,
      });
    } else {
      facts.push({ kind: "fact", label: "No git history", description: "complexity only", icon: "info", tooltip: r.git.note });
    }
    if (r.skipped.length) facts.push({ kind: "skippedGroup" });
    return facts;
  }

  getTreeItem(node: Node): vscode.TreeItem {
    const C = vscode.TreeItemCollapsibleState;
    switch (node.kind) {
      case "section": {
        const item = new vscode.TreeItem(node.label, C.Expanded);
        item.id = `section:${node.id}`;
        item.description = node.description;
        return item;
      }
      case "change":
        return changeItem(node.change);
      case "passGroup": {
        const item = new vscode.TreeItem(`${plural(node.items.length, "function")} pass`, C.Collapsed);
        item.id = "passGroup";
        item.iconPath = verdictIcon("pass");
        return item;
      }
      case "hotspot":
        return hotspotItem(this.store.index!.functions.get(node.id)!);
      case "fact":
        return plainItem(node.label, node.description, node.icon, node.tooltip);
      case "skippedGroup": {
        const item = plainItem(`${plural(this.store.report!.skipped.length, "file")} skipped`, undefined, "eye-closed");
        item.collapsibleState = C.Collapsed;
        return item;
      }
      case "skipped":
        return plainItem(node.path, node.reason, "file");
      case "nextUp":
        return nextUpItem(node.next);
      case "paused": {
        const item = plainItem("MaintAInable is paused", "click to resume", "debug-pause", `${node.description} No analysis, highlights or problems until you resume.`);
        item.id = "paused";
        item.command = { command: "maintainable.resume", title: "Resume" };
        return item;
      }
      case "checkGroup": {
        const parts = [node.warnings && plural(node.warnings, "warning"), node.notes && plural(node.notes, "note")].filter(Boolean);
        const item = plainItem(node.info.label, parts.join(" · "), node.info.icon, node.info.about);
        item.id = `checks:${node.info.kind}`;
        item.collapsibleState = node.warnings ? C.Expanded : C.Collapsed;
        if (node.warnings) item.iconPath = new vscode.ThemeIcon(node.info.icon, new vscode.ThemeColor("list.warningForeground"));
        return item;
      }
      case "issue":
        return issueItem(node.issue);
    }
  }
}

function rootSections(r: Report, issues: Issue[]): Node[] {
  const sections: Node[] = [];
  const c = r.changes;
  if (c) {
    const needs = c.summary.refactor + c.summary.review;
    const description = c.functions.length === 0 ? "none" : needs === 0 ? "all pass" : `${needs} to look at`;
    sections.push({ kind: "section", id: "changes", label: `Changes since ${c.base}`, description });
  }
  sections.push({ kind: "section", id: "hotspots", label: "Riskiest functions" });
  if (r.issues) {
    const warnings = issues.filter((i) => i.severity === "warning").length;
    const description = issues.length === 0 ? "all clear" : warnings ? plural(warnings, "warning") : plural(issues.length, "note");
    sections.push({ kind: "section", id: "checks", label: "Other checks", description });
  }
  sections.push({ kind: "section", id: "project", label: "Project", description: `health ${r.summary.health}` });
  return sections;
}

/** Functions to look at first, then the passing ones folded into one group. */
function changeNodes(fns: ChangedFunction[]): Node[] {
  if (fns.length === 0) return [{ kind: "fact", label: "No new or changed functions", icon: "check" }];
  const out: Node[] = fns.filter((f) => f.verdict !== "pass").map((change) => ({ kind: "change", change }));
  const passing = fns.filter((f) => f.verdict === "pass");
  if (passing.length) out.push({ kind: "passGroup", items: passing });
  return out;
}

function hotspotNodes(index: ReportIndex): Node[] {
  const hot = index.hotspots(15, 30);
  if (hot.length === 0) return [{ kind: "fact", label: "Nothing risky found", icon: "check" }];
  return hot.map((h) => ({ kind: "hotspot", id: h.fn.id }));
}

function checkGroups(issues: Issue[]): Node[] {
  if (issues.length === 0) return [{ kind: "fact", label: "Nothing found", description: "security, imports, dead code, comments, tests", icon: "check" }];
  return issueCounts(issues).map(({ info, warnings, notes }) => ({ kind: "checkGroup", info, warnings, notes, issues: issues.filter((i) => i.kind === info.kind) }));
}

function issueItem(i: Issue): vscode.TreeItem {
  const item = new vscode.TreeItem(i.message, vscode.TreeItemCollapsibleState.None);
  item.description = `${i.path}:${i.line + 1}`;
  item.iconPath = new vscode.ThemeIcon(i.severity === "warning" ? "warning" : "info", new vscode.ThemeColor(i.severity === "warning" ? "list.warningForeground" : "descriptionForeground"));
  item.tooltip = new vscode.MarkdownString(`${i.message}\n\n\`${i.path}:${i.line + 1}\``);
  item.command = reveal(i.path, { startLine: i.line, startChar: 0, endLine: i.line, endChar: 0 });
  return item;
}

function changeItem(c: ChangedFunction): vscode.TreeItem {
  const item = new vscode.TreeItem(c.name, vscode.TreeItemCollapsibleState.None);
  item.id = `change:${c.id}`;
  item.iconPath = verdictIcon(c.verdict);
  item.description = c.ignored ? `ignored: ${c.ignored}` : (c.reasons[0] ?? `${c.path}:${c.range.startLine + 1}`);
  const head = `**${verdictLabel(c.verdict)}** · ${c.status === "new" ? "new" : "changed"} · \`${c.path}:${c.range.startLine + 1}\``;
  item.tooltip = new vscode.MarkdownString([head, "", ...c.reasons.map((r) => `- ${r}`), "", metricLine(c.metrics)].join("\n"));
  item.command = reveal(c.path, c.range);
  return item;
}

function hotspotItem({ file, fn }: { file: FileReport; fn: FunctionReport }): vscode.TreeItem {
  const item = new vscode.TreeItem(fn.qualifiedName, vscode.TreeItemCollapsibleState.None);
  item.id = `hot:${fn.id}`;
  item.iconPath = bandIcon(fn.band, "flame");
  item.description = `${fn.risk} · ${file.path}`;
  const head = `**Risk ${fn.risk}** · \`${file.path}:${fn.range.startLine + 1}\``;
  item.tooltip = new vscode.MarkdownString([head, "", ...fn.reasons.map((r) => `- ${r}`), "", metricLine(fn.metrics)].join("\n"));
  item.command = reveal(file.path, fn.range);
  return item;
}

/** "Next up": the one function to fix first, with Fix with AI beside it. */
function nextUpItem(n: NextUp): vscode.TreeItem {
  const item = new vscode.TreeItem(`Next up: ${n.name}`, vscode.TreeItemCollapsibleState.None);
  item.id = "nextUp";
  item.contextValue = "nextUp";
  item.iconPath = n.kind === "risk" ? bandIcon("critical", "flame") : verdictIcon(n.kind);
  item.description = n.why;
  const head = n.kind === "risk" ? "The riskiest code in the project" : `New or changed code that needs a ${n.kind}`;
  item.tooltip = new vscode.MarkdownString(`**${head}**\n\n${n.why}\n\n\`${n.path}:${n.range.startLine + 1}\``);
  item.command = reveal(n.path, n.range);
  return item;
}

/** "out of 100", then a line of the last scans and the change over a week, when there's history. */
function healthTrend(history: readonly Snapshot[]): string {
  const line = sparkline(history.map((h) => h.health));
  if (!line) return "out of 100";
  const week = healthChange(history, 7);
  const moved = week && week.change !== 0 ? ` ${week.change > 0 ? "+" : ""}${week.change}` : "";
  return `${line}${moved}`;
}

function plainItem(label: string, description: string | undefined, icon: string, tooltip?: string): vscode.TreeItem {
  const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
  item.description = description;
  item.iconPath = new vscode.ThemeIcon(icon);
  item.tooltip = tooltip;
  return item;
}
