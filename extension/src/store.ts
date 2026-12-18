// The latest report for the workspace, and who to tell when it changes.

import * as vscode from "vscode";
import { ReportIndex } from "./model.ts";
import { type Delta, mergeDeltas, movement } from "./movement.ts";
import type { Snapshot } from "./history.ts";
import type { Report } from "./report.ts";

export type RunState = { kind: "idle" } | { kind: "running"; message?: string } | { kind: "error"; message: string };

export class Store implements vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  index: ReportIndex | undefined;
  state: RunState = { kind: "idle" };
  /** Root folder the report describes. */
  root: string | undefined;
  /** How functions moved since this session's first report, newest move per function. */
  deltas = new Map<string, Delta>();
  /** Health over time for this project, oldest first. */
  history: Snapshot[] = [];

  get report(): Report | undefined {
    return this.index?.report;
  }

  setReport(root: string, report: Report): void {
    const next = new ReportIndex(report);
    if (this.index && this.root === root) this.deltas = mergeDeltas(this.deltas, movement(this.index, next), next);
    else this.deltas = new Map();
    this.root = root;
    this.index = next;
    this.state = { kind: "idle" };
    void vscode.commands.executeCommand("setContext", "maintainable.hasReport", true);
    void vscode.commands.executeCommand("setContext", "maintainable.running", false);
    this.changed.fire();
  }

  setState(state: RunState): void {
    this.state = state;
    void vscode.commands.executeCommand("setContext", "maintainable.running", state.kind === "running");
    this.changed.fire();
  }

  dispose(): void {
    this.changed.dispose();
  }
}
