// What shows inside the editor: CodeLens above functions, gutter bars,
// hover details, and inline hints for where complexity points come from.

import * as vscode from "vscode";
import { checkInfo } from "./checks.ts";
import { verdictCodicon } from "./colors.ts";
import { hotSpots, incrementText } from "./findings.ts";
import { deltaText } from "./movement.ts";
import { plural, relativePath, verdictLabel } from "./model.ts";
import { MEASURES, levelOf, limitsFor, meter } from "./limits.ts";
import type { Band, ChangedFunction, FunctionReport, Issue, Preset } from "./report.ts";
import type { Store } from "./store.ts";

/** Fixed colors for gutter SVGs, which can't use theme colors. Chosen to read on light and dark themes. */
const GUTTER_COLORS: Record<Exclude<Band, "cool">, string> = {
  warm: "#D9A21B",
  hot: "#F07B24",
  critical: "#E5484D",
};

function gutterSvg(color: string): vscode.Uri {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><rect x="6" y="0" width="3" height="16" fill="${color}"/></svg>`;
  return vscode.Uri.parse(`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`);
}

/** The file's path in the report, or undefined when it isn't in it or MaintAInable is paused for it. */
function relPath(store: Store, doc: vscode.TextDocument): string | undefined {
  if (!store.root || doc.uri.scheme !== "file" || store.isPaused(doc.uri.fsPath)) return undefined;
  return relativePath(store.root, doc.uri.fsPath);
}

function lineRange(doc: vscode.TextDocument, line: number): vscode.Range {
  const l = Math.min(line, doc.lineCount - 1);
  return doc.lineAt(Math.max(0, l)).range;
}

export class Lenses implements vscode.CodeLensProvider {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.changed.event;

  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
    store.onDidChange(() => this.changed.fire());
    vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration("maintainable.showCodeLens") && this.changed.fire());
  }

  provideCodeLenses(doc: vscode.TextDocument): vscode.CodeLens[] {
    if (!vscode.workspace.getConfiguration("maintainable").get("showCodeLens", true)) return [];
    const rel = relPath(this.store, doc);
    const index = this.store.index;
    if (!rel || !index) return [];
    const file = index.files.get(rel);
    const lenses: vscode.CodeLens[] = [];
    const changed = new Set<string>();
    // Lenses only where there's something to do, so passing code stays quiet.
    for (const c of index.changesByPath.get(rel) ?? []) {
      changed.add(c.id);
      if (c.verdict === "pass") continue;
      if (c.ignored) {
        lenses.push(
          new vscode.CodeLens(lineRange(doc, c.range.startLine), {
            title: `$(eye-closed) Ignored: ${c.ignored}`,
            tooltip: `A maintainable-ignore comment keeps this ${verdictLabel(c.verdict).toLowerCase()} out of the counts. Remove the comment to count it again.`,
            command: "maintainable.openDashboard",
            arguments: [c.id],
          }),
        );
        continue;
      }
      const reason = c.reasons[0] ? ` · ${c.reasons[0]}` : "";
      const moved = this.store.deltas.get(c.id);
      lenses.push(
        new vscode.CodeLens(lineRange(doc, c.range.startLine), {
          title: `${verdictCodicon(c.verdict)} ${verdictLabel(c.verdict)}${reason}${moved ? ` · ${deltaText(moved)}` : ""}`,
          tooltip: c.reasons.length ? c.reasons.join("\n") : "Within all the limits for new code",
          command: "maintainable.openDashboard",
          arguments: [c.id],
        }),
      );
    }
    for (const fn of file?.functions ?? []) {
      const moved = this.store.deltas.get(fn.id);
      // Unchanged code gets a lens when it's critical, or when it just got riskier.
      const worse = moved !== undefined && fn.risk > moved.riskBefore;
      if (changed.has(fn.id) || fn.ignored || fn.qualifiedName === "(top level)" || (fn.band !== "critical" && !worse)) continue;
      const was = moved && moved.riskBefore !== fn.risk ? ` (was ${moved.riskBefore})` : "";
      lenses.push(
        new vscode.CodeLens(lineRange(doc, fn.range.startLine), {
          title: `$(flame) Risk ${fn.risk}${was}${fn.reasons[0] ? ` · ${fn.reasons[0]}` : ""}`,
          tooltip: fn.reasons.join("\n"),
          command: "maintainable.openDashboard",
          arguments: [fn.id],
        }),
      );
    }
    return lenses;
  }
}

export class Hovers implements vscode.HoverProvider {
  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  provideHover(doc: vscode.TextDocument, pos: vscode.Position): vscode.Hover | undefined {
    const rel = relPath(this.store, doc);
    const index = this.store.index;
    if (!rel || !index) return undefined;
    // Only on a function's first line, so hovering code inside stays quiet.
    const fn = index.files.get(rel)?.functions.find((f) => f.range.startLine === pos.line && f.qualifiedName !== "(top level)");
    if (!fn) return undefined;
    const moved = this.store.deltas.get(fn.id);
    const issues = (index.issuesByPath.get(rel) ?? []).filter((i) => i.function === fn.id);
    return new vscode.Hover(hoverMarkdown(rel, fn, index.changeFor(rel, fn.id), moved && deltaText(moved), issues, index.report.preset), lineRange(doc, pos.line));
  }
}

/**
 * The hover card on a function's first line: the verdict and why first, then
 * a bar for each measure against the limit, then what to do about it.
 */
export function hoverMarkdown(rel: string, fn: FunctionReport, change: ChangedFunction | undefined, moved?: string, issues: Issue[] = [], preset?: Preset): vscode.MarkdownString {
  const md = new vscode.MarkdownString(undefined, true);
  md.isTrusted = { enabledCommands: ["maintainable.openDashboard", "maintainable.copyFixPrompt", "maintainable.fixWithAi", "maintainable.explainFunction", "maintainable.ignoreFunction"] };
  md.appendMarkdown(verdictPart(fn, change));
  md.appendMarkdown(`**Risk ${fn.risk}** of 100${moved ? ` · since your last edit: ${moved}` : ""}\n\n`);
  md.appendMarkdown(measuresPart(fn, preset));
  md.appendMarkdown(wherePart(fn, issues));
  md.appendMarkdown(`---\n\n${actionsPart(rel, fn, change)}`);
  return md;
}

/** Ignored or not, the verdict, and why, in one line. */
function verdictPart(fn: FunctionReport, change: ChangedFunction | undefined): string {
  let out = fn.ignored ? `$(eye-closed) **Ignored** by a comment: ${escapeMd(fn.ignored)}. It isn't counted in the verdicts.\n\n` : "";
  const reasons = (change ? change.reasons : fn.reasons).map(escapeMd).join(" · ");
  if (change) out += `${verdictCodicon(change.verdict)} **${verdictLabel(change.verdict)}** · ${change.status === "new" ? "new code" : "changed code"}\n\n`;
  if (reasons) out += `${reasons}\n\n`;
  else if (change) out += "Within every limit for new code.\n\n";
  return out;
}

/** One bar per measure, filled up to the refactor limit of the preset in use. */
function measuresPart(fn: FunctionReport, preset: Preset | undefined): string {
  const limits = limitsFor(preset);
  const m = fn.metrics;
  const icons = { ok: "$(pass)", review: "$(warning)", refactor: "$(error)" } as const;
  const rows = MEASURES.map(({ key, label }) => {
    const limit = limits[key];
    return `| ${icons[levelOf(m[key], limit)]} ${label} | \`${meter(m[key], limit.refactor)}\` | ${m[key]} | ${limit.refactor} |\n`;
  });
  const name = preset ? `${preset[0].toUpperCase()}${preset.slice(1)}` : "Balanced";
  const churn = fn.churn && fn.churn.commits > 0 ? ` · changed in ${plural(fn.churn.commits, "commit")} recently${fn.churn.estimated ? " (estimated)" : ""}` : "";
  return `| | | | Limit |\n|:--|:--|--:|--:|\n${rows.join("")}\n${name} limits · ${m.cyclomatic} branches${churn}\n\n`;
}

/** Where the complexity comes from, and what the other checks found. */
function wherePart(fn: FunctionReport, issues: Issue[]): string {
  let out = "";
  const spots = hotSpots(fn, 3);
  if (spots.length && fn.metrics.cognitive >= 5) out += `Most of it comes from:\n${spots.map((s) => `- line ${s.line + 1}: ${s.text}\n`).join("")}\n`;
  if (issues.length) {
    const lines = issues.slice(0, 5).map((i) => `- $(${i.severity === "warning" ? "warning" : "info"}) ${checkInfo(i.kind).label}, line ${i.line + 1}: ${escapeMd(i.message)}\n`);
    out += `Other checks found:\n${lines.join("")}\n`;
  }
  return out;
}

/** Fix with AI, Explain and Ignore, then the dashboard. */
function actionsPart(rel: string, fn: FunctionReport, change: ChangedFunction | undefined): string {
  const open = encodeURIComponent(JSON.stringify([fn.id]));
  const target = encodeURIComponent(JSON.stringify([rel, fn.id]));
  const flagged = fn.band !== "cool" || (change !== undefined && change.verdict !== "pass");
  const links = [
    flagged && `[$(sparkle) Fix with AI](command:maintainable.fixWithAi?${target})`,
    `[$(book) Explain](command:maintainable.explainFunction?${target})`,
    flagged && !fn.ignored && `[$(eye-closed) Ignore](command:maintainable.ignoreFunction?${target} "Add a maintainable-ignore comment above the function")`,
    `[$(graph) Dashboard](command:maintainable.openDashboard?${open})`,
    flagged && `[$(copy) Copy fix prompt](command:maintainable.copyFixPrompt?${target})`,
  ];
  return links.filter(Boolean).join(" · ");
}


function escapeMd(text: string): string {
  return text.replace(/[\\*_{}[\]()#+!|<>]/g, (c) => `\\${c}`);
}

/** Gutter bars on risky functions and inline hints for the function under the cursor. */
export class Decorations implements vscode.Disposable {
  private readonly gutter: Record<Exclude<Band, "cool">, vscode.TextEditorDecorationType>;
  private readonly hints = vscode.window.createTextEditorDecorationType({
    after: { color: new vscode.ThemeColor("editorCodeLens.foreground"), margin: "0 0 0 2.5em", fontStyle: "normal" },
    rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
  });
  private readonly subs: vscode.Disposable[] = [];

  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
    const make = (band: Exclude<Band, "cool">) =>
      vscode.window.createTextEditorDecorationType({
        gutterIconPath: gutterSvg(GUTTER_COLORS[band]),
        gutterIconSize: "contain",
        overviewRulerColor: GUTTER_COLORS[band] + "B3",
        overviewRulerLane: vscode.OverviewRulerLane.Left,
      });
    this.gutter = { warm: make("warm"), hot: make("hot"), critical: make("critical") };
    this.subs.push(
      store.onDidChange(() => this.refreshAll()),
      vscode.window.onDidChangeVisibleTextEditors(() => this.refreshAll()),
      vscode.window.onDidChangeTextEditorSelection((e) => this.refreshHints(e.textEditor)),
      vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration("maintainable") && this.refreshAll()),
    );
  }

  refreshAll(): void {
    for (const ed of vscode.window.visibleTextEditors) {
      this.refreshGutter(ed);
      this.refreshHints(ed);
    }
  }

  private refreshGutter(ed: vscode.TextEditor): void {
    const enabled = vscode.workspace.getConfiguration("maintainable").get("gutter", true);
    const rel = relPath(this.store, ed.document);
    const file = rel ? this.store.index?.files.get(rel) : undefined;
    const byBand: Record<Exclude<Band, "cool">, vscode.Range[]> = { warm: [], hot: [], critical: [] };
    if (enabled && file) {
      // Innermost function wins on each line: paint larger functions first.
      const owner = new Map<number, Band>();
      const fns = file.functions.filter((f) => f.qualifiedName !== "(top level)");
      fns.sort((a, b) => b.range.endLine - b.range.startLine - (a.range.endLine - a.range.startLine));
      for (const f of fns) for (let l = f.range.startLine; l <= f.range.endLine; l++) owner.set(l, f.band);
      const max = ed.document.lineCount - 1;
      for (const [line, band] of owner) {
        if (band !== "cool" && line <= max) byBand[band].push(new vscode.Range(line, 0, line, 0));
      }
    }
    for (const band of ["warm", "hot", "critical"] as const) ed.setDecorations(this.gutter[band], byBand[band]);
  }

  private refreshHints(ed: vscode.TextEditor): void {
    const enabled = vscode.workspace.getConfiguration("maintainable").get("showInlineHints", true);
    const rel = relPath(this.store, ed.document);
    const index = this.store.index;
    if (!enabled || !rel || !index || ed !== vscode.window.activeTextEditor || ed.document.isDirty) {
      ed.setDecorations(this.hints, []);
      return;
    }
    const fn = index.functionAt(rel, ed.selection.active.line);
    if (!fn || fn.metrics.cognitive === 0) {
      ed.setDecorations(this.hints, []);
      return;
    }
    // Several increments can share a line (e.g. an `if` with `&&`): join them.
    const perLine = new Map<number, string[]>();
    for (const inc of fn.increments) {
      if (inc.line < fn.range.startLine || inc.line > fn.range.endLine) continue; // belongs to a nested function
      const list = perLine.get(inc.line) ?? [];
      list.push(incrementText(inc));
      perLine.set(inc.line, list);
    }
    const max = ed.document.lineCount - 1;
    const options: vscode.DecorationOptions[] = [];
    for (const [line, texts] of perLine) {
      if (line > max) continue;
      const end = ed.document.lineAt(line).range.end;
      options.push({ range: new vscode.Range(end, end), renderOptions: { after: { contentText: texts.join(", ") } } });
    }
    ed.setDecorations(this.hints, options);
  }

  setGutter(enabled: boolean): void {
    void vscode.workspace.getConfiguration("maintainable").update("gutter", enabled, vscode.ConfigurationTarget.Global);
  }

  dispose(): void {
    for (const d of Object.values(this.gutter)) d.dispose();
    this.hints.dispose();
    for (const s of this.subs) s.dispose();
  }
}
