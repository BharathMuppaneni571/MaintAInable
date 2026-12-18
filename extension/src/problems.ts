// The Problems panel and the underlines in the editor: what's wrong with a
// function, and where. Each finding underlines the function's first line;
// the lines that add the most complexity get a faint hint of their own, and
// a quick fix opens the details or copies a fix prompt for an AI assistant.

import * as path from "node:path";
import * as vscode from "vscode";
import { CHECKS, checkInfo, enabledChecks, ignoreComment, visibleIssues } from "./checks.ts";
import { type Finding, type ProblemsMode, findingFor, findings, fixPrompt } from "./findings.ts";
import { relativePath } from "./model.ts";
import type { Issue } from "./report.ts";
import type { Store } from "./store.ts";

export const SOURCE = "MaintAInable";
const DOCS = vscode.Uri.parse("https://github.com/BharathMuppaneni571/MaintAInable#how-the-verdict-works");
const CHECK_DOCS = vscode.Uri.parse("https://github.com/BharathMuppaneni571/MaintAInable/tree/main/extension#other-checks");

const SEVERITY: Record<Finding["kind"], vscode.DiagnosticSeverity> = {
  refactor: vscode.DiagnosticSeverity.Warning,
  complexity: vscode.DiagnosticSeverity.Warning,
  review: vscode.DiagnosticSeverity.Information,
};

export class Problems implements vscode.Disposable {
  private readonly collection = vscode.languages.createDiagnosticCollection("maintainable");
  private readonly store: Store;
  private readonly subscriptions: vscode.Disposable[] = [];
  /** Findings by relative path, for quick fixes. */
  private current = new Map<string, Finding[]>();
  /** Issues from the other checks, by relative path. */
  private issues = new Map<string, Issue[]>();

  constructor(store: Store) {
    this.store = store;
    this.subscriptions.push(
      store.onDidChange(() => this.refresh()),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("maintainable.maxCognitive") || e.affectsConfiguration("maintainable.problems") || e.affectsConfiguration("maintainable.checks")) this.refresh();
      }),
    );
  }

  /** Warnings and notes listed in the Problems panel; hints don't count. */
  get count(): number {
    let n = 0;
    for (const list of this.current.values()) n += list.length;
    for (const list of this.issues.values()) n += list.length;
    return n;
  }

  /** Issues from the other checks on one line of a file. */
  issuesAt(rel: string, line: number): Issue[] {
    return (this.issues.get(rel) ?? []).filter((i) => i.line === line);
  }

  /** Every issue that is switched on, by file. */
  get allIssues(): ReadonlyMap<string, Issue[]> {
    return this.issues;
  }

  /** The finding for the function that `line` belongs to, if it has one. */
  findingAt(rel: string, line: number): Finding | undefined {
    const list = this.current.get(rel) ?? [];
    return list.filter((f) => line >= f.line && line <= f.endLine).sort((a, b) => b.line - a.line)[0];
  }

  refresh(): void {
    const index = this.store.index;
    const root = this.store.root;
    this.collection.clear();
    this.current = new Map();
    this.issues = new Map();
    if (!index || !root) return;
    const config = vscode.workspace.getConfiguration("maintainable");
    const mode = config.get<ProblemsMode>("problems", "all");
    if (this.store.isPaused()) return;
    this.current = findings(index, config.get("maxCognitive", 15), mode);
    if (mode !== "off") this.issues = visibleIssues(index, enabledChecks((key) => config.get<boolean>(`checks.${key}`)));
    // Files paused one by one stay out of the panel, the highlights and the counts.
    const paused = (rel: string) => this.store.isPaused(path.join(root, ...rel.split("/")));
    for (const rel of [...this.current.keys()]) if (paused(rel)) this.current.delete(rel);
    for (const rel of [...this.issues.keys()]) if (paused(rel)) this.issues.delete(rel);
    const entries: [vscode.Uri, vscode.Diagnostic[]][] = [];
    for (const rel of new Set([...this.current.keys(), ...this.issues.keys()])) {
      const uri = vscode.Uri.file(path.join(root, ...rel.split("/")));
      entries.push([uri, [...(this.current.get(rel) ?? []).flatMap((f) => diagnostics(root, uri, f)), ...(this.issues.get(rel) ?? []).map(issueDiagnostic)]]);
    }
    this.collection.set(entries);
  }

  /** Every finding in one file, top to bottom. */
  inFile(rel: string): Finding[] {
    return this.current.get(rel) ?? [];
  }

  byId(rel: string, id: string): Finding | undefined {
    return this.current.get(rel)?.find((f) => f.id === id);
  }

  dispose(): void {
    this.collection.dispose();
    for (const d of this.subscriptions) d.dispose();
  }
}

function diagnostics(root: string, uri: vscode.Uri, f: Finding): vscode.Diagnostic[] {
  const main = new vscode.Diagnostic(new vscode.Range(f.line, f.startChar, f.line, Number.MAX_SAFE_INTEGER), f.message, SEVERITY[f.kind]);
  main.source = SOURCE;
  main.code = { value: f.kind, target: DOCS };
  main.relatedInformation = f.spots.map((s) => new vscode.DiagnosticRelatedInformation(new vscode.Location(uri, new vscode.Position(s.line, 0)), s.text));
  if (f.copyOf) {
    const copy = vscode.Uri.file(path.join(root, ...f.copyOf.path.split("/")));
    main.relatedInformation.unshift(
      new vscode.DiagnosticRelatedInformation(new vscode.Location(copy, new vscode.Position(f.copyOf.line, 0)), `Near-copy of ${f.copyOf.name}`),
    );
  }
  // A faint marker on each line that adds the most, so "where" is visible
  // in the editor too. Hints stay out of the Problems panel.
  const hints = f.spots
    .filter((s) => s.line !== f.line)
    .map((s) => {
      const d = new vscode.Diagnostic(new vscode.Range(s.line, 0, s.line, Number.MAX_SAFE_INTEGER), `${s.text} (adds to ${f.qualifiedName})`, vscode.DiagnosticSeverity.Hint);
      d.source = SOURCE;
      return d;
    });
  return [main, ...hints];
}

function issueDiagnostic(i: Issue): vscode.Diagnostic {
  const info = checkInfo(i.kind);
  const d = new vscode.Diagnostic(
    new vscode.Range(i.line, 0, i.line, Number.MAX_SAFE_INTEGER),
    `${info.label}: ${i.message}`,
    i.severity === "warning" ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Information,
  );
  d.source = SOURCE;
  d.code = { value: i.kind, target: CHECK_DOCS };
  return d;
}

/** Lightbulb actions on MaintAInable problems. */
export class FixActions implements vscode.CodeActionProvider {
  static readonly kinds = [vscode.CodeActionKind.QuickFix];
  private readonly store: Store;
  private readonly problems: Problems;

  constructor(store: Store, problems: Problems) {
    this.store = store;
    this.problems = problems;
  }

  provideCodeActions(doc: vscode.TextDocument, _range: vscode.Range, context: vscode.CodeActionContext): vscode.CodeAction[] {
    const all = context.diagnostics.filter((d) => d.source === SOURCE);
    const rel = this.store.root && doc.uri.scheme === "file" ? relativePath(this.store.root, doc.uri.fsPath) : undefined;
    if (!all.length || !rel) return [];
    const checkKinds = new Set<string>(CHECKS.map((c) => c.kind));
    const codeOf = (d: vscode.Diagnostic) => (typeof d.code === "object" ? String(d.code.value) : String(d.code ?? ""));
    const checks = all.filter((d) => checkKinds.has(codeOf(d)));
    const actions = checks.flatMap((d) => this.checkActions(doc, d, codeOf(d)));
    const ours = all.filter((d) => !checkKinds.has(codeOf(d)));
    if (!ours.length) return actions;
    const f = this.problems.findingAt(rel, ours[0].range.start.line);
    if (!f) return [];
    const fix = new vscode.CodeAction("Fix with AI (opens your AI chat)", vscode.CodeActionKind.QuickFix);
    fix.command = { title: fix.title, command: "maintainable.fixWithAi", arguments: [rel, f.id] };
    fix.diagnostics = ours;
    fix.isPreferred = true;
    const copy = new vscode.CodeAction("Copy a fix prompt for your AI assistant", vscode.CodeActionKind.QuickFix);
    copy.command = { title: copy.title, command: "maintainable.copyFixPrompt", arguments: [rel, f.id] };
    copy.diagnostics = ours;
    const explain = new vscode.CodeAction("Explain this function in plain words", vscode.CodeActionKind.QuickFix);
    explain.command = { title: explain.title, command: "maintainable.explainFunction", arguments: [rel, f.id] };
    explain.diagnostics = ours;
    const show = new vscode.CodeAction("Show why in the MaintAInable dashboard", vscode.CodeActionKind.QuickFix);
    show.command = { title: show.title, command: "maintainable.openDashboard", arguments: [f.id] };
    show.diagnostics = ours;
    // The analyzer reads the comment right above a function as "don't count this verdict".
    const ignoreFn = ignoreAction(doc, f.line, "Ignore this function (add a maintainable-ignore comment)", ours);
    return [fix, copy, explain, show, ignoreFn, ...actions];
  }

  /** Ignore one line with a reason, or switch a whole check off. */
  private checkActions(doc: vscode.TextDocument, d: vscode.Diagnostic, kind: string): vscode.CodeAction[] {
    const info = CHECKS.find((c) => c.kind === kind)!;
    const ignore = ignoreAction(doc, d.range.start.line, "Ignore this line (add a maintainable-ignore comment)", [d]);
    const off = new vscode.CodeAction(`Turn off ${info.label} checks for this workspace`, vscode.CodeActionKind.QuickFix);
    off.command = { title: off.title, command: "maintainable.setCheck", arguments: [info.setting, false] };
    off.diagnostics = [d];
    return [ignore, off];
  }
}

/** Inserts a `maintainable-ignore: explain why` comment above `line`, at that line's indent. */
function ignoreAction(doc: vscode.TextDocument, line: number, title: string, diagnostics: vscode.Diagnostic[]): vscode.CodeAction {
  const action = new vscode.CodeAction(title, vscode.CodeActionKind.QuickFix);
  const text = doc.lineAt(Math.min(line, doc.lineCount - 1)).text;
  const indent = text.slice(0, text.length - text.trimStart().length);
  action.edit = new vscode.WorkspaceEdit();
  action.edit.insert(doc.uri, new vscode.Position(line, 0), ignoreComment(doc.languageId, indent, "explain why"));
  action.diagnostics = diagnostics;
  return action;
}

/** Add a maintainable-ignore comment above a function, from the hover card. Resolves with the line, for tests. */
export async function ignoreFunction(store: Store, rel: unknown, id: unknown): Promise<number | undefined> {
  if (typeof rel !== "string" || typeof id !== "string" || !store.root) return undefined;
  const fn = store.index?.functions.get(id)?.fn;
  if (!fn) return undefined;
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(store.root, ...rel.split("/"))));
  const line = Math.min(fn.range.startLine, doc.lineCount - 1);
  const text = doc.lineAt(line).text;
  const edit = new vscode.WorkspaceEdit();
  edit.insert(doc.uri, new vscode.Position(line, 0), ignoreComment(doc.languageId, text.slice(0, text.length - text.trimStart().length), "explain why"));
  await vscode.workspace.applyEdit(edit);
  return line;
}

export async function copyFixPrompt(store: Store, problems: Problems, rel: string, id: string): Promise<void> {
  const max = vscode.workspace.getConfiguration("maintainable").get("maxCognitive", 15);
  const f = problems.byId(rel, id) ?? (store.index && findingFor(store.index, rel, id, max));
  if (!f) return;
  await vscode.env.clipboard.writeText(fixPrompt(rel, f));
  void vscode.window.showInformationMessage(`Copied a fix prompt for ${f.qualifiedName}. Paste it into your AI assistant.`);
}
