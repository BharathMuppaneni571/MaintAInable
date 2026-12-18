// The latest report for the workspace, and who to tell when it changes.

import * as vscode from "vscode";
import { ReportIndex } from "./model.ts";
import { type Delta, mergeDeltas, movement } from "./movement.ts";
import type { Snapshot } from "./history.ts";
import type { Marks } from "./recap.ts";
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
  /** How far health moved since the previous scan of the same folder in this session. */
  healthChange = 0;
  /** Health over time for this project, oldest first. */
  history: Snapshot[] = [];
  /** Each function's risk once a day, for the weekly recap. */
  marks: Marks[] = [];
  /** Answers whether MaintAInable is paused for a file, or everywhere. Never paused until a Pause is attached. */
  private pausedFor: (file?: string) => boolean = () => false;
  private describePause: () => string | undefined = () => undefined;

  /** Let views ask about pausing through the store, and redraw them when it changes. */
  attachPause(pause: { isPaused(file?: string): boolean; readonly description: string | undefined; onDidChange: vscode.Event<void> }): vscode.Disposable {
    this.pausedFor = (file) => pause.isPaused(file);
    this.describePause = () => pause.description;
    return pause.onDidChange(() => this.changed.fire());
  }

  /** What is paused, in words, or undefined. */
  get pauseDescription(): string | undefined {
    return this.describePause();
  }

  /** True when nothing should show for this file, or anywhere when no file is given. */
  isPaused(file?: string): boolean {
    return this.pausedFor(file);
  }

  get report(): Report | undefined {
    return this.index?.report;
  }

  /**
   * Show a new report. A partial report re-scores one file against the old
   * summary, so it says nothing new about health: the last change stands.
   */
  setReport(root: string, report: Report, { partial = false }: { partial?: boolean } = {}): void {
    const next = new ReportIndex(report);
    const prev = this.root === root ? this.index : undefined;
    if (!partial) this.healthChange = prev ? report.summary.health - prev.report.summary.health : 0;
    this.deltas = prev ? mergeDeltas(this.deltas, movement(prev, next), next) : new Map();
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
