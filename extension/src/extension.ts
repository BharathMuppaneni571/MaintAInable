// Entry point: wires the analyzer, the store and every view together.

import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as vscode from "vscode";
import { FixWithAi, explainFunction, preCommitHook } from "./actions.ts";
import { AnalyzerError, analyzeFile, analyzeProject, runAnalyzer } from "./analyzer.ts";
import { noteBigEdit } from "./agentNote.ts";
import { registerChat } from "./chat.ts";
import { type Marks, addMarks, marksOf, parseMarks, recap } from "./recap.ts";
import { CommitCheckView } from "./scm.ts";
import { Dashboard } from "./dashboard.ts";
import { Decorations, Hovers, Lenses } from "./editor.ts";
import { renderHtmlReport } from "./htmlReport.ts";
import { type Snapshot, addSnapshot, parseSnapshots, snapshotOf } from "./history.ts";
import { nextUp, relativePath } from "./model.ts";
import type { Report } from "./report.ts";
import { StatusItem, statusMenu } from "./status.ts";
import { Store } from "./store.ts";
import { FixActions, Problems, copyFixPrompt, ignoreFunction } from "./problems.ts";
import { OverviewTree, type RevealArgs } from "./tree.ts";
import { Pause } from "./pause.ts";
import { FocusMode, ProblemHighlights, ScoreChips } from "./overlays.ts";

const SUPPORTED = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|py|rs|go|java|cs|php|phtml|rb|rake|kt|kts|swift|c|h|cpp|cc|cxx|c\+\+|hpp|hh|hxx|h\+\+|ipp|inl)$/i;
const SELECTOR: vscode.DocumentSelector = [
  "typescript",
  "typescriptreact",
  "javascript",
  "javascriptreact",
  "python",
  "rust",
  "go",
  "java",
  "csharp",
  "php",
  "ruby",
  "kotlin",
  "swift",
  "c",
  "cpp",
].map((language) => ({
  language,
  scheme: "file",
}));

export function activate(context: vscode.ExtensionContext): void {
  const store = new Store();
  const pause = new Pause(context);
  const log = vscode.window.createOutputChannel("MaintAInable");
  const runner = new Runner(context, store, log);
  const problems = new Problems(store);
  const dashboard = new Dashboard(context, store);
  const decorations = new Decorations(store);
  const tree = new OverviewTree(store);
  const fixer = new FixWithAi(store, problems);
  const focus = new FocusMode(store, problems);

  context.subscriptions.push(
    store,
    pause,
    ...wirePause(store, pause, runner),
    log,
    runner,
    problems,
    dashboard,
    decorations,
    fixer,
    focus,
    new ScoreChips(store),
    new ProblemHighlights(context.extensionUri),
    new StatusItem(store),
    new CommitCheckView(store),
    ...[registerChat(context, store)].filter((d): d is vscode.Disposable => d !== undefined),
    vscode.window.registerTreeDataProvider("maintainable.overview", tree),
    vscode.languages.registerCodeLensProvider(SELECTOR, new Lenses(store)),
    vscode.languages.registerHoverProvider(SELECTOR, new Hovers(store)),
    vscode.languages.registerCodeActionsProvider(SELECTOR, new FixActions(store, problems), { providedCodeActionKinds: FixActions.kinds }),

    vscode.commands.registerCommand("maintainable.analyze", () => runner.analyze({ visible: true })),
    vscode.commands.registerCommand("maintainable.scan", () => scan(runner, store, problems)),
    vscode.commands.registerCommand("maintainable.cancel", () => runner.cancel()),
    vscode.commands.registerCommand("maintainable.showLog", () => log.show()),
    vscode.commands.registerCommand("maintainable.copyFixPrompt", (rel: string, id: string) => copyFixPrompt(store, problems, rel, id)),
    vscode.commands.registerCommand("maintainable.openDashboard", (focusId?: unknown) => {
      dashboard.show(typeof focusId === "string" ? focusId : undefined);
      if (!store.report && store.state.kind !== "running") void runner.analyze({ visible: false });
    }),
    vscode.commands.registerCommand("maintainable.analyzeFile", () => runner.analyzeActiveFile()),
    vscode.commands.registerCommand("maintainable.checkFunction", () => checkFunction(runner, store, dashboard)),
    vscode.commands.registerCommand("maintainable.fixWithAi", (rel?: unknown, id?: unknown) => fixer.run(rel, id)),
    vscode.commands.registerCommand("maintainable.explainFunction", (rel?: unknown, id?: unknown) => explainFunction(store, rel, id)),
    vscode.commands.registerCommand("maintainable.toggleFocus", () => focus.toggle()),
    vscode.commands.registerCommand("maintainable.installHook", () => preCommitHook(context, store, "install")),
    vscode.commands.registerCommand("maintainable.removeHook", () => preCommitHook(context, store, "uninstall")),
    vscode.commands.registerCommand("maintainable.toggleGutter", () => {
      const config = vscode.workspace.getConfiguration("maintainable");
      void config.update("gutter", !config.get("gutter", true), vscode.ConfigurationTarget.Global);
    }),
    vscode.commands.registerCommand("maintainable.exportReport", () => exportReport(store)),
    vscode.commands.registerCommand("maintainable.setCheck", (setting: unknown, on: unknown) => setCheck(setting, on)),
    vscode.commands.registerCommand("maintainable.choosePreset", () => choosePreset(store)),
    vscode.commands.registerCommand("maintainable.reveal", (args: RevealArgs) => reveal(store, args)),
    vscode.commands.registerCommand("maintainable.statusMenu", () => statusMenu(store, problems)),
    vscode.commands.registerCommand("maintainable.fixNextUp", () => {
      const next = store.index && nextUp(store.index);
      return next && vscode.commands.executeCommand("maintainable.fixWithAi", next.path, next.id);
    }),
    vscode.commands.registerCommand("maintainable.ignoreFunction", (rel?: unknown, id?: unknown) => ignoreFunction(store, rel, id)),
    vscode.commands.registerCommand("maintainable.pause", () => pause.pick()),
    vscode.commands.registerCommand("maintainable.weeklyRecap", () => weeklyRecap(runner, store)),
    vscode.commands.registerCommand("maintainable.saveBadge", () => saveBadge(context, store)),
    vscode.commands.registerCommand("maintainable.resume", async () => {
      await pause.resume();
      void vscode.window.showInformationMessage("MaintAInable resumed.");
    }),

    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (!vscode.workspace.getConfiguration("maintainable").get("analyzeOnSave", true)) return;
      if (doc.uri.scheme !== "file" || !SUPPORTED.test(doc.uri.fsPath)) return;
      if (!store.root || relativePath(store.root, doc.uri.fsPath) === undefined) return;
      if (store.isPaused(doc.uri.fsPath)) return;
      runner.analyzeSoon();
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("maintainable.compareTo") || e.affectsConfiguration("maintainable.historyDays") || e.affectsConfiguration("maintainable.preset")) runner.analyzeSoon();
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => runner.analyzeSoon()),
  );

  // A first, quiet run so the sidebar and status bar have something to show.
  if (workspaceRoot()) void runner.analyze({ visible: false });
}

export function deactivate(): void {}

/** Views ask the store about pausing; coming back from a pause catches up on what changed meanwhile. */
function wirePause(store: Store, pause: Pause, runner: Runner): vscode.Disposable[] {
  let wasPaused = pause.everywhere;
  return [
    store.attachPause(pause),
    pause.onDidChange(() => {
      if (wasPaused && !pause.everywhere) runner.analyzeSoon();
      wasPaused = pause.everywhere;
    }),
  ];
}

/** Scan the workspace and say what was found. Resolves with the counts, for tests and other extensions. */
async function scan(runner: Runner, store: Store, problems: Problems): Promise<{ failed: boolean; files: number; warnings: number }> {
  if (!workspaceRoot()) {
    void vscode.window.showWarningMessage("MaintAInable: open a folder first, then scan.");
    return { failed: true, files: 0, warnings: 0 };
  }
  await runner.analyze({ visible: true });
  const failed = store.state.kind === "error" || !store.report;
  const result = { failed, files: store.report?.files.length ?? 0, warnings: problems.count };
  // Not awaited: the command is done when the scan is, not when the message is closed.
  if (failed) {
    void vscode.window.showErrorMessage("MaintAInable: the scan failed.", "Show Log").then((b) => b && vscode.commands.executeCommand("maintainable.showLog"));
  } else {
    const found = result.warnings === 0 ? "nothing to fix" : `${result.warnings} ${result.warnings === 1 ? "function" : "functions"} to look at`;
    void vscode.window.showInformationMessage(`MaintAInable: scanned ${result.files} files, ${found}.`, "Show Problems", "Open Dashboard").then((b) => {
      if (b === "Show Problems") void vscode.commands.executeCommand("workbench.actions.view.problems");
      if (b === "Open Dashboard") void vscode.commands.executeCommand("maintainable.openDashboard");
    });
  }
  return result;
}

/**
 * Re-score the file under the cursor and open the dashboard on the function
 * the cursor is in. Resolves with that function's id, for tests.
 */
async function checkFunction(runner: Runner, store: Store, dashboard: Dashboard): Promise<string | undefined> {
  const editor = vscode.window.activeTextEditor;
  const doc = editor?.document;
  if (!editor || !doc || doc.uri.scheme !== "file" || !SUPPORTED.test(doc.uri.fsPath)) {
    void vscode.window.showInformationMessage("Open a file in one of the supported languages first, such as TypeScript, Python, Java, C# or C++.");
    return undefined;
  }
  // The analyzer reads the file from disk, so unsaved edits aren't seen yet.
  await runner.analyzeActiveFile({ save: false });
  const rel = store.root ? relativePath(store.root, doc.uri.fsPath) : undefined;
  const fn = rel === undefined ? undefined : store.index?.functionAt(rel, editor.selection.active.line);
  if (!fn) {
    void vscode.window.showInformationMessage("MaintAInable: put the cursor inside a function, then check it again.");
    return undefined;
  }
  dashboard.show(fn.id);
  if (doc.isDirty) void vscode.window.showInformationMessage(`MaintAInable: showing ${fn.qualifiedName} as last saved. Save to check your latest edits.`);
  return fn.id;
}

/** The folder to analyze: the active file's workspace folder, else the first one. */
function workspaceRoot(): string | undefined {
  const active = vscode.window.activeTextEditor?.document.uri;
  const folder = (active && vscode.workspace.getWorkspaceFolder(active)) ?? vscode.workspace.workspaceFolders?.[0];
  return folder?.uri.scheme === "file" ? folder.uri.fsPath : undefined;
}

/** Runs one analysis at a time. Saves during a run queue exactly one more run. */
class Runner implements vscode.Disposable {
  private readonly context: vscode.ExtensionContext;
  private readonly store: Store;
  private readonly log: vscode.OutputChannel;
  private source: vscode.CancellationTokenSource | undefined;
  private again = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Callers waiting for the queued run to finish. */
  private waiting: (() => void)[] = [];

  constructor(context: vscode.ExtensionContext, store: Store, log: vscode.OutputChannel) {
    this.context = context;
    this.store = store;
    this.log = log;
  }

  analyzeSoon(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.analyze({ visible: false });
    }, 300);
  }

  cancel(): void {
    this.again = false;
    this.source?.cancel();
  }

  async analyze({ visible }: { visible: boolean }): Promise<void> {
    if (this.store.isPaused()) {
      if (visible) offerResume("MaintAInable is paused.");
      return;
    }
    if (this.source) {
      this.again = true;
      return new Promise((resolve) => this.waiting.push(resolve));
    }
    const root = this.store.root ?? workspaceRoot();
    if (!root) {
      if (visible) void vscode.window.showInformationMessage("Open a folder to analyze it with MaintAInable.");
      return;
    }
    await this.run(root, visible);
    if (this.again) {
      this.again = false;
      await this.analyze({ visible: false });
    }
    // Wake callers only once nothing more is queued.
    if (!this.source) for (const resolve of this.waiting.splice(0)) resolve();
  }

  /** One analysis of the project, with progress, ending in a report or an error in the store. */
  private async run(root: string, visible: boolean): Promise<void> {
    const source = new vscode.CancellationTokenSource();
    this.source = source;
    this.store.setState({ kind: "running" });
    try {
      const report = await vscode.window.withProgress(
        {
          location: visible ? vscode.ProgressLocation.Notification : vscode.ProgressLocation.Window,
          title: "MaintAInable",
          cancellable: visible,
        },
        (progress, token) => {
          token.onCancellationRequested(() => source.cancel());
          return analyzeProject(
            this.context,
            root,
            {
              report: (p) => {
                progress.report(p);
                if (p.message) this.store.state = { kind: "running", message: p.message };
              },
            },
            source.token,
          );
        },
      );
      this.store.history = await this.recordHistory(root, report);
      this.store.marks = await this.recordMarks(root, report);
      const prev = this.store.root === root ? this.store.index : undefined;
      this.store.setReport(root, report);
      noteBigEdit(this.store, prev);
      for (const e of report.errors) this.log.appendLine(`${e.path}: ${e.message}`);
      await this.saveLast(report);
    } catch (e) {
      if (e instanceof vscode.CancellationError) {
        this.store.setState({ kind: "idle" });
      } else {
        const message = e instanceof AnalyzerError ? e.message : `Analysis failed: ${(e as Error).message}`;
        this.store.setState({ kind: "error", message });
        this.log.appendLine(`${new Date().toLocaleTimeString()} ${message}`);
        if (visible) void vscode.window.showErrorMessage(message);
      }
    } finally {
      source.dispose();
      this.source = undefined;
    }
  }

  /** Re-score the active file against the last report, without walking the project. */
  async analyzeActiveFile({ save = true }: { save?: boolean } = {}): Promise<void> {
    const doc = vscode.window.activeTextEditor?.document;
    if (!doc || doc.uri.scheme !== "file" || !SUPPORTED.test(doc.uri.fsPath)) {
      void vscode.window.showInformationMessage("Open a file in one of the supported languages first, such as TypeScript, Python, Java, C# or C++.");
      return;
    }
    if (this.store.isPaused(doc.uri.fsPath)) return offerResume("MaintAInable is paused for this file.");
    if (doc.isDirty && save) await doc.save();
    const report = this.store.report;
    if (!report || !this.store.root || relativePath(this.store.root, doc.uri.fsPath) === undefined) {
      await this.analyze({ visible: true });
      return;
    }
    try {
      const file = await analyzeFile(this.context, doc.uri.fsPath, this.lastPath());
      const files = report.files.filter((f) => f.path !== file.path).concat(file);
      this.store.setReport(this.store.root, { ...report, files }, { partial: true });
    } catch (e) {
      void vscode.window.showErrorMessage((e as Error).message);
    }
  }

  /** Add this run to the project's health history on disk, and return the history. */
  private async recordHistory(root: string, report: Report): Promise<Snapshot[]> {
    const dir = path.join(this.context.globalStorageUri.fsPath, "history");
    const file = path.join(dir, `${Buffer.from(root).toString("base64url").slice(-48)}.json`);
    let list: Snapshot[] = [];
    try {
      list = parseSnapshots(await fs.readFile(file, "utf8"));
    } catch {
      // First run for this project.
    }
    list = addSnapshot(list, snapshotOf(report));
    try {
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(file, JSON.stringify(list));
    } catch {
      // History is a nice-to-have; the analysis still stands.
    }
    return list;
  }

  /** Each function's risk once a day, kept on disk for the weekly recap. */
  private async recordMarks(root: string, report: Report): Promise<Marks[]> {
    const dir = path.join(this.context.globalStorageUri.fsPath, "history");
    const file = path.join(dir, `${Buffer.from(root).toString("base64url").slice(-48)}.marks.json`);
    let list: Marks[] = [];
    try {
      list = parseMarks(await fs.readFile(file, "utf8"));
    } catch {
      // First run for this project.
    }
    list = addMarks(list, marksOf(report));
    try {
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(file, JSON.stringify(list));
    } catch {
      // The recap is a nice-to-have; the analysis still stands.
    }
    return list;
  }

  private lastPath(): string {
    return path.join(this.context.globalStorageUri.fsPath, "last-report.json");
  }

  private async saveLast(report: Report): Promise<void> {
    try {
      await fs.mkdir(this.context.globalStorageUri.fsPath, { recursive: true });
      await fs.writeFile(this.lastPath(), JSON.stringify(report));
    } catch {
      // Only used to make single-file runs match; safe to skip.
    }
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.source?.cancel();
  }
}

/** Say that MaintAInable is paused, with a button to resume. */
function offerResume(message: string): void {
  void vscode.window.showInformationMessage(message, "Resume").then((b) => b && vscode.commands.executeCommand("maintainable.resume"));
}

async function reveal(store: Store, args: RevealArgs): Promise<void> {
  if (!store.root || !args?.path) return;
  const uri = vscode.Uri.file(path.join(store.root, ...args.path.split("/")));
  const r = args.range;
  const selection = args.select ? new vscode.Range(r.startLine, 0, r.endLine + 1, 0) : new vscode.Range(r.startLine, r.startChar, r.startLine, r.startChar);
  try {
    const editor = await vscode.window.showTextDocument(uri, { selection, preview: true });
    editor.revealRange(new vscode.Range(r.startLine, 0, r.endLine, 0), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  } catch {
    void vscode.window.showWarningMessage(`Couldn't open ${args.path}. It may have moved since the last analysis.`);
  }
}

/** The last week, as a Markdown page made on this computer. Resolves with its text, for tests. */
async function weeklyRecap(runner: Runner, store: Store): Promise<string | undefined> {
  if (!store.report) await runner.analyze({ visible: true });
  const report = store.report;
  if (!report || !store.root) return undefined;
  const text = recap(report, store.history, store.marks, path.basename(store.root));
  const doc = await vscode.workspace.openTextDocument({ language: "markdown", content: text });
  await vscode.window.showTextDocument(doc, { preview: true });
  void vscode.commands.executeCommand("markdown.showPreview", doc.uri);
  return text;
}

/** A health badge for the README, written by the analyzer with no online service. */
async function saveBadge(context: vscode.ExtensionContext, store: Store): Promise<void> {
  const report = store.report;
  if (!report || !store.root) {
    void vscode.window.showInformationMessage("Analyze the project first, then save a badge.");
    return;
  }
  const target = await vscode.window.showSaveDialog({
    defaultUri: vscode.Uri.file(path.join(store.root, "maintainable-badge.svg")),
    filters: { "SVG image": ["svg"] },
  });
  if (!target) return;
  const tmp = path.join(context.globalStorageUri.fsPath, "badge-report.json");
  try {
    await fs.mkdir(context.globalStorageUri.fsPath, { recursive: true });
    await fs.writeFile(tmp, JSON.stringify(report));
    await runAnalyzer(context, ["badge", "--report", tmp, "--out", target.fsPath, store.root], store.root);
    const rel = path.relative(store.root, target.fsPath).split(path.sep).join("/");
    const markdown = `![maintainability](${rel.startsWith("..") ? path.basename(target.fsPath) : rel})`;
    const b = await vscode.window.showInformationMessage(`Saved a health badge (${report.summary.health}). Add it to your README with: ${markdown}`, "Copy Markdown");
    if (b) await vscode.env.clipboard.writeText(markdown);
  } catch (e) {
    void vscode.window.showErrorMessage(`Couldn't save the badge: ${(e as Error).message}`);
  } finally {
    await fs.rm(tmp, { force: true });
  }
}

async function exportReport(store: Store): Promise<void> {
  const report = store.report;
  if (!report) {
    void vscode.window.showInformationMessage("Analyze the project first, then export.");
    return;
  }
  const target = await vscode.window.showSaveDialog({
    defaultUri: vscode.Uri.file(path.join(store.root ?? "", "maintainable-report.html")),
    filters: { "HTML report (print to PDF from a browser)": ["html"], "JSON data": ["json"] },
    title: "Export the MaintAInable report",
  });
  if (!target) return;
  const html = !target.fsPath.toLowerCase().endsWith(".json");
  const body = html ? renderHtmlReport(report, store.history) : JSON.stringify(report, null, 2) + "\n";
  await vscode.workspace.fs.writeFile(target, Buffer.from(body));
  const name = path.basename(target.fsPath);
  if (!html) {
    void vscode.window.showInformationMessage(`Saved the report to ${name}.`);
    return;
  }
  const choice = await vscode.window.showInformationMessage(`Saved the report to ${name}. It works offline in any browser, and the browser's Print can save it as a PDF.`, "Open in Browser");
  if (choice === "Open in Browser") void vscode.env.openExternal(target);
}

/** Switch one of the other checks on or off for this workspace. */
async function setCheck(setting: unknown, on: unknown): Promise<void> {
  if (typeof setting !== "string" || typeof on !== "boolean") return;
  await vscode.workspace.getConfiguration("maintainable").update(`checks.${setting}`, on, vscode.ConfigurationTarget.Workspace);
  if (!on) void vscode.window.showInformationMessage(`Turned that check off for this workspace. Turn it back on in Settings under MaintAInable.`);
}

const PRESETS = [
  { value: "relaxed", label: "Relaxed", detail: "For prototypes and scripts: only clearly tangled code is flagged." },
  { value: "balanced", label: "Balanced", detail: "The default: cognitive complexity over 25 needs a refactor, over 15 a review." },
  { value: "strict", label: "Strict", detail: "For libraries and shared code: smaller functions, fewer parameters, less nesting." },
  { value: "fromConfig", label: "Use .maintainable.toml", detail: "Whatever the project's own config file says (Balanced if it says nothing)." },
];

/** Pick how strict the verdicts are. The analysis reruns on its own. */
async function choosePreset(store: Store): Promise<void> {
  const config = vscode.workspace.getConfiguration("maintainable");
  const current = config.get<string>("preset", "fromConfig");
  const pick = await vscode.window.showQuickPick(
    PRESETS.map((p) => ({ ...p, description: p.value === current ? "current" : p.value === store.report?.preset ? "in use" : undefined })),
    { title: "How strict should MaintAInable be?", placeHolder: "Folder rules in .maintainable.toml still apply on top." },
  );
  if (pick) await config.update("preset", pick.value, vscode.ConfigurationTarget.Workspace);
}
