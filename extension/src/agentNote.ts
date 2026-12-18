// After a big edit lands at once, the way an AI agent writes code, say in
// one line how the functions it touched fared. Turned off with
// maintainable.editSummary.

import * as vscode from "vscode";
import { editSummary, editSummaryText } from "./edits.ts";
import type { ReportIndex } from "./model.ts";
import type { Store } from "./store.ts";

export function noteBigEdit(store: Store, prev: ReportIndex | undefined): void {
  const next = store.index;
  if (!next || store.isPaused()) return;
  const config = vscode.workspace.getConfiguration("maintainable");
  if (!config.get("editSummary", true)) return;
  const s = editSummary(prev, next);
  if (!s) return;
  const buttons = s.worst ? ["Show the worst", "Open Dashboard", "Don't show again"] : ["Open Dashboard", "Don't show again"];
  const text = `MaintAInable: ${editSummaryText(s)}`;
  const shown = s.refactor ? vscode.window.showWarningMessage(text, ...buttons) : vscode.window.showInformationMessage(text, ...buttons);
  void shown.then((b) => {
    if (b === "Show the worst" && s.worst) void vscode.commands.executeCommand("maintainable.reveal", { path: s.worst.path, range: s.worst.range });
    if (b === "Open Dashboard") void vscode.commands.executeCommand("maintainable.openDashboard", s.worst?.id);
    if (b === "Don't show again") void config.update("editSummary", false, vscode.ConfigurationTarget.Global);
  });
}
