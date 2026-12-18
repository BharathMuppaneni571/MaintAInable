// The status bar item: project health and what the latest changes need.

import * as vscode from "vscode";
import { topFindings } from "./findings.ts";
import { relativePath, statusBarText } from "./model.ts";
import type { Problems } from "./problems.ts";
import type { Store } from "./store.ts";

export class StatusItem implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem("maintainable.status", vscode.StatusBarAlignment.Left, 50);
  private readonly store: Store;
  private readonly sub: vscode.Disposable;

  constructor(store: Store) {
    this.store = store;
    this.item.name = "MaintAInable";
    this.item.command = "maintainable.openDashboard";
    this.sub = vscode.Disposable.from(
      store.onDidChange(() => this.render()),
      // A file paused on its own shows as paused only while it's in view.
      vscode.window.onDidChangeActiveTextEditor(() => this.render()),
    );
    this.render();
  }

  private render(): void {
    const { state, report } = this.store;
    this.item.backgroundColor = undefined;
    const paused = this.pausedText();
    if (paused) {
      this.item.text = "$(debug-pause) MaintAInable paused";
      this.item.tooltip = `${paused}\nClick to resume.`;
      this.item.command = "maintainable.resume";
    } else if (state.kind === "running") {
      this.item.text = "$(loading~spin) MaintAInable";
      this.item.tooltip = state.message ?? "Analyzing…";
      this.item.command = "maintainable.cancel";
    } else if (state.kind === "error") {
      this.item.text = "$(warning) MaintAInable";
      this.item.tooltip = `${state.message}\nClick to try again.`;
      this.item.command = "maintainable.analyze";
      this.item.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground");
    } else if (report) {
      const moved = this.store.healthChange;
      this.item.text = `$(pulse) ${statusBarText(report, moved)}`;
      const c = report.changes?.summary;
      const since = moved ? `Health ${moved > 0 ? "rose" : "fell"} by ${Math.abs(moved)} since the last scan.\n` : "";
      this.item.tooltip = c
        ? `${since}Changes since ${report.changes?.base}: ${c.refactor} to refactor, ${c.review} to review, ${c.pass} pass.\nClick for this file's top problems and the dashboard.`
        : `${since}Click for this file's top problems and the dashboard.`;
      this.item.command = "maintainable.statusMenu";
      if (c && c.refactor > 0) this.item.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground");
    } else {
      this.item.text = "$(pulse) MaintAInable";
      this.item.tooltip = "Click to analyze this project.";
      this.item.command = "maintainable.analyze";
    }
    this.item.show();
  }

  /** Words for a pause that covers everything or the file in view, else undefined. */
  private pausedText(): string | undefined {
    if (this.store.isPaused()) return this.store.pauseDescription ?? "Paused.";
    const doc = vscode.window.activeTextEditor?.document;
    if (doc?.uri.scheme === "file" && this.store.isPaused(doc.uri.fsPath)) return "Paused for this file.";
    return undefined;
  }

  dispose(): void {
    this.sub.dispose();
    this.item.dispose();
  }
}

type MenuItem = vscode.QuickPickItem & { run?: () => unknown };

/**
 * What a click on the status bar offers: the open file's top three problems
 * to jump to, then the dashboard, and pausing. Resolves with the picked label, for tests.
 */
export async function statusMenu(store: Store, problems: Problems): Promise<string | undefined> {
  const items: MenuItem[] = [];
  const doc = vscode.window.activeTextEditor?.document;
  const rel = doc?.uri.scheme === "file" && store.root ? relativePath(store.root, doc.uri.fsPath) : undefined;
  if (doc && rel !== undefined) {
    const top = topFindings(problems.inFile(rel));
    items.push({ label: top.length ? "In this file" : "Nothing to fix in this file", kind: vscode.QuickPickItemKind.Separator });
    for (const f of top) {
      const icon = f.kind === "refactor" ? "$(error)" : "$(warning)";
      items.push({
        label: `${icon} ${f.qualifiedName}`,
        description: `line ${f.line + 1}`,
        detail: f.reasons[0],
        run: () => vscode.commands.executeCommand("maintainable.reveal", { path: rel, range: { startLine: f.line, startChar: f.startChar, endLine: f.endLine, endChar: 0 } }),
      });
    }
  }
  items.push({ label: "MaintAInable", kind: vscode.QuickPickItemKind.Separator });
  items.push({ label: "$(graph) Open Dashboard", run: () => vscode.commands.executeCommand("maintainable.openDashboard") });
  if (store.isPaused()) items.push({ label: "$(debug-continue) Resume", run: () => vscode.commands.executeCommand("maintainable.resume") });
  else items.push({ label: "$(debug-pause) Pause…", run: () => vscode.commands.executeCommand("maintainable.pause") });
  const picked = await vscode.window.showQuickPick(items, { title: "MaintAInable", placeHolder: "Jump to a problem, or open the dashboard" });
  await picked?.run?.();
  return picked?.label;
}
