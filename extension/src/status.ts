// The status bar item: project health and what the latest changes need.

import * as vscode from "vscode";
import { statusBarText } from "./model.ts";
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
        ? `${since}Changes since ${report.changes?.base}: ${c.refactor} to refactor, ${c.review} to review, ${c.pass} pass.\nClick to open the dashboard.`
        : `${since}Click to open the dashboard.`;
      this.item.command = "maintainable.openDashboard";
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
