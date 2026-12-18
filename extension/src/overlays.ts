// Two optional layers over the editor: a small score chip after each
// function's first line, and Focus mode, which dims every line that isn't
// part of a problem.

import * as vscode from "vscode";
import { keptLines } from "./focus.ts";
import { relativePath } from "./model.ts";
import type { Problems } from "./problems.ts";
import type { Band } from "./report.ts";
import type { Store } from "./store.ts";

export type ChipMode = "all" | "risky" | "off";

const CHIP_COLORS: Record<Band, vscode.ThemeColor | string> = {
  cool: new vscode.ThemeColor("editorCodeLens.foreground"),
  warm: "#D9A21B",
  hot: "#F07B24",
  critical: "#E5484D",
};

function relOf(store: Store, ed: vscode.TextEditor): string | undefined {
  if (!store.root || ed.document.uri.scheme !== "file") return undefined;
  return relativePath(store.root, ed.document.uri.fsPath);
}

export class ScoreChips implements vscode.Disposable {
  private readonly types: Record<Band, vscode.TextEditorDecorationType>;
  private readonly subs: vscode.Disposable[] = [];
  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
    const make = (band: Band) =>
      vscode.window.createTextEditorDecorationType({
        after: { color: CHIP_COLORS[band], margin: "0 0 0 1.5em", fontStyle: "normal", fontWeight: band === "cool" ? "normal" : "600" },
        rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
      });
    this.types = { cool: make("cool"), warm: make("warm"), hot: make("hot"), critical: make("critical") };
    this.subs.push(
      store.onDidChange(() => this.refreshAll()),
      vscode.window.onDidChangeVisibleTextEditors(() => this.refreshAll()),
      vscode.workspace.onDidChangeTextDocument((e) => {
        // Line numbers shift while typing; hide chips until the next analysis.
        for (const ed of vscode.window.visibleTextEditors) if (ed.document === e.document) this.clear(ed);
      }),
      vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration("maintainable.scoreChips") && this.refreshAll()),
    );
  }

  refreshAll(): void {
    for (const ed of vscode.window.visibleTextEditors) this.refresh(ed);
  }

  private clear(ed: vscode.TextEditor): void {
    for (const t of Object.values(this.types)) ed.setDecorations(t, []);
  }

  private refresh(ed: vscode.TextEditor): void {
    const mode = vscode.workspace.getConfiguration("maintainable").get<ChipMode>("scoreChips", "all");
    const rel = relOf(this.store, ed);
    const file = rel === undefined ? undefined : this.store.index?.files.get(rel);
    if (mode === "off" || !file || ed.document.isDirty) return this.clear(ed);
    const byBand: Record<Band, vscode.DecorationOptions[]> = { cool: [], warm: [], hot: [], critical: [] };
    const max = ed.document.lineCount - 1;
    const used = new Set<number>();
    for (const fn of file.functions) {
      const line = fn.range.startLine;
      if (fn.qualifiedName === "(top level)" || line > max || used.has(line)) continue;
      if (mode === "risky" && fn.band === "cool") continue;
      used.add(line);
      const end = ed.document.lineAt(line).range.end;
      byBand[fn.band].push({
        range: new vscode.Range(end, end),
        renderOptions: { after: { contentText: `● ${fn.risk}` } },
        hoverMessage: `MaintAInable risk ${fn.risk} of 100 (${fn.band})`,
      });
    }
    for (const band of ["cool", "warm", "hot", "critical"] as const) ed.setDecorations(this.types[band], byBand[band]);
  }

  dispose(): void {
    for (const t of Object.values(this.types)) t.dispose();
    for (const s of this.subs) s.dispose();
  }
}

/** Dims every line that isn't a flagged function's first line or a line adding to its complexity. */
export class FocusMode implements vscode.Disposable {
  private readonly dim = vscode.window.createTextEditorDecorationType({ opacity: "0.35", isWholeLine: true });
  private readonly subs: vscode.Disposable[] = [];
  private readonly store: Store;
  private readonly problems: Problems;
  on = false;

  constructor(store: Store, problems: Problems) {
    this.store = store;
    this.problems = problems;
    this.subs.push(
      store.onDidChange(() => this.refreshAll()),
      vscode.window.onDidChangeVisibleTextEditors(() => this.refreshAll()),
    );
  }

  /** Turn focus on or off. Resolves with how many lines stay bright in the active editor. */
  toggle(): number {
    this.on = !this.on;
    void vscode.commands.executeCommand("setContext", "maintainable.focus", this.on);
    const kept = this.refreshAll();
    if (this.on && kept === 0) void vscode.window.showInformationMessage("MaintAInable: nothing to focus on in this file. Every function is within the limits.");
    return kept;
  }

  private refreshAll(): number {
    let activeKept = 0;
    for (const ed of vscode.window.visibleTextEditors) {
      const kept = this.refresh(ed);
      if (ed === vscode.window.activeTextEditor) activeKept = kept;
    }
    return activeKept;
  }

  private refresh(ed: vscode.TextEditor): number {
    const rel = relOf(this.store, ed);
    if (!this.on || rel === undefined) {
      ed.setDecorations(this.dim, []);
      return 0;
    }
    const keep = keptLines(this.problems.inFile(rel));
    if (keep.size === 0) {
      ed.setDecorations(this.dim, []);
      return 0;
    }
    const ranges: vscode.Range[] = [];
    let start = -1;
    const last = ed.document.lineCount;
    for (let line = 0; line <= last; line++) {
      const dimmed = line < last && !keep.has(line);
      if (dimmed && start < 0) start = line;
      if (!dimmed && start >= 0) {
        ranges.push(new vscode.Range(start, 0, line - 1, 0));
        start = -1;
      }
    }
    ed.setDecorations(this.dim, ranges);
    return keep.size;
  }

  dispose(): void {
    this.dim.dispose();
    for (const s of this.subs) s.dispose();
  }
}
