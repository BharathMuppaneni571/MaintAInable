// A small stand-in for the `vscode` module, enough to activate the bundled
// extension in plain Node and see what it registers and shows.
const path = require("node:path");
const fs = require("node:fs");

class EventEmitter {
  constructor() { this.listeners = []; }
  get event() { return (fn) => { this.listeners.push(fn); return { dispose: () => (this.listeners = this.listeners.filter((l) => l !== fn)) }; }; }
  fire(v) { for (const l of [...this.listeners]) l(v); }
  dispose() { this.listeners = []; }
}
const noopEvent = () => ({ dispose() {} });
class Position { constructor(line, character) { this.line = line; this.character = character; } }
class Range {
  constructor(a, b, c, d) {
    if (a instanceof Position) { this.start = a; this.end = b; } else { this.start = new Position(a, b); this.end = new Position(c, d); }
  }
}
class Uri {
  constructor(scheme, fsPath) { this.scheme = scheme; this.fsPath = fsPath; this.path = fsPath; }
  static file(p) { return new Uri("file", p); }
  static parse(s) { return new Uri(s.split(":")[0], s); }
  static joinPath(u, ...parts) { return new Uri(u.scheme, path.join(u.fsPath, ...parts)); }
  toString() { return `${this.scheme}://${this.fsPath}`; }
}
class Disposable {
  constructor(fn) { this.fn = fn; }
  static from(...ds) { return new Disposable(() => ds.forEach((d) => d.dispose())); }
  dispose() { this.fn?.(); }
}
/** A Memento like ExtensionContext.globalState, kept in memory. */
class Memento {
  constructor() { this.values = new Map(); }
  get(k, d) { return this.values.has(k) ? this.values.get(k) : d; }
  async update(k, v) { if (v === undefined) this.values.delete(k); else this.values.set(k, v); }
  keys() { return [...this.values.keys()]; }
}
class CancellationTokenSource {
  constructor() { const e = new EventEmitter(); this._e = e; this.token = { isCancellationRequested: false, onCancellationRequested: e.event }; }
  cancel() { this.token.isCancellationRequested = true; this._e.fire(); }
  dispose() {}
}

const state = {
  panels: [],
  commands: new Map(),
  executed: [],
  context: {},
  treeProviders: new Map(),
  treeViews: new Map(),
  codeLens: [],
  hovers: [],
  statusItems: [],
  messages: [],
  config: {},
  workspaceRoot: undefined,
  diagnostics: new Map(),
  codeActions: [],
  clipboard: "",
  untitled: [],
  chat: false,
  pick: undefined,
  log: [],
  edits: [],
  /** Events a test can fire, like VS Code would. */
  events: {
    visibleEditors: new EventEmitter(),
    textDocument: new EventEmitter(),
    diagnostics: new EventEmitter(),
  },
};
class Diagnostic { constructor(range, message, severity) { this.range = range; this.message = message; this.severity = severity; } }
class CodeAction { constructor(title, kind) { this.title = title; this.kind = kind; } }
class WorkspaceEdit { inserts = []; insert(uri, position, text) { this.inserts.push({ uri, position, text }); } }

const vscode = {
  __state: state,
  EventEmitter, Position, Range, Uri, CancellationTokenSource, Disposable, Memento, Diagnostic, CodeAction, WorkspaceEdit,
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
  DiagnosticRelatedInformation: class { constructor(location, message) { this.location = location; this.message = message; } },
  Location: class { constructor(uri, pos) { this.uri = uri; this.range = pos; } },
  CodeActionKind: { QuickFix: "quickfix" },
  env: { clipboard: { async writeText(t) { state.clipboard = t; } } },
  CancellationError: class CancellationError extends Error {},
  ThemeColor: class { constructor(id) { this.id = id; } },
  ThemeIcon: class { constructor(id, color) { this.id = id; this.color = color; } },
  TreeItem: class { constructor(label, state) { this.label = label; this.collapsibleState = state; } },
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  MarkdownString: class { constructor(v = "") { this.value = v; } appendMarkdown(s) { this.value += s; return this; } appendText(s) { this.value += s; return this; } },
  CodeLens: class { constructor(range, command) { this.range = range; this.command = command; } },
  Hover: class { constructor(contents, range) { this.contents = contents; this.range = range; } },
  StatusBarAlignment: { Left: 1, Right: 2 },
  QuickPickItemKind: { Separator: -1, Default: 0 },
  ProgressLocation: { SourceControl: 1, Window: 10, Notification: 15 },
  ConfigurationTarget: { Global: 1, Workspace: 2 },
  ViewColumn: { Active: -1, One: 1 },
  OverviewRulerLane: { Left: 1 },
  DecorationRangeBehavior: { ClosedClosed: 1 },
  ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
  TextEditorRevealType: { InCenterIfOutsideViewport: 2 },
  commands: {
    registerCommand(id, fn) { state.commands.set(id, fn); return { dispose() { state.commands.delete(id); } }; },
    async executeCommand(id, ...args) {
      state.executed.push([id, ...args]);
      if (id === "setContext") { state.context[args[0]] = args[1]; return; }
      // Like VS Code without an AI chat installed, unless a test says there is one.
      if (id === "workbench.action.chat.open" && !state.chat) throw new Error(`command '${id}' not found`);
      const fn = state.commands.get(id);
      return fn ? fn(...args) : undefined;
    },
  },
  window: {
    activeColorTheme: { kind: 2 },
    activeTextEditor: undefined,
    visibleTextEditors: [],
    createStatusBarItem() { const item = { text: "", show() { this.visible = true; }, dispose() {} }; state.statusItems.push(item); return item; },
    createTextEditorDecorationType(opts) { return { opts, dispose() {} }; },
    registerTreeDataProvider(id, p) { state.treeProviders.set(id, p); return { dispose() {} }; },
    createTreeView(id, { treeDataProvider }) { const view = { badge: undefined, dispose() {} }; state.treeProviders.set(id, treeDataProvider); state.treeViews.set(id, view); return view; },
    showInformationMessage(m) { state.messages.push(["info", m]); return Promise.resolve(); },
    showWarningMessage(m) { state.messages.push(["warn", m]); return Promise.resolve(); },
    showErrorMessage(m) { state.messages.push(["error", m]); return Promise.resolve(); },
    withProgress(_opts, task) { const s = new CancellationTokenSource(); return task({ report() {} }, s.token); },
    onDidChangeVisibleTextEditors: state.events.visibleEditors.event,
    onDidChangeTextEditorSelection: noopEvent,
    onDidChangeTextEditorVisibleRanges: noopEvent,
    onDidChangeActiveTextEditor: noopEvent,
    showTextDocument: async () => ({ revealRange() {} }),
    createWebviewPanel(viewType, title) {
      const panel = {
        viewType, title, revealed: 0,
        reveal() { this.revealed++; },
        dispose() {},
        onDidDispose() { return { dispose() {} }; },
        webview: {
          html: "",
          cspSource: "vscode-resource:",
          posted: [],
          asWebviewUri: (u) => u,
          onDidReceiveMessage(fn) { panel.receive = fn; return { dispose() {} }; },
          postMessage(m) { this.posted.push(m); return Promise.resolve(true); },
        },
      };
      state.panels.push(panel);
      return panel;
    },
    createOutputChannel() { return { appendLine(l) { state.log.push(l); }, show() {}, dispose() {} }; },
    showSaveDialog: async () => undefined,
    showQuickPick: async (items) => (state.pick ? state.pick(items) : undefined),
  },
  workspace: {
    isTrusted: true,
    get workspaceFolders() { return state.workspaceRoot ? [{ uri: Uri.file(state.workspaceRoot), name: "root", index: 0 }] : undefined; },
    getWorkspaceFolder() { return this.workspaceFolders?.[0]; },
    getConfiguration() {
      return {
        get: (k, d) => (k in state.config ? state.config[k] : d),
        inspect: (k) => ({ key: k, globalValue: state.config[k] }),
        update: async (k, v) => { if (v === undefined) delete state.config[k]; else state.config[k] = v; },
      };
    },
    asRelativePath(p) { return state.workspaceRoot ? path.relative(state.workspaceRoot, p) : p; },
    onDidSaveTextDocument: noopEvent,
    createFileSystemWatcher() { return { onDidChange: noopEvent, onDidCreate: noopEvent, onDidDelete: noopEvent, dispose() {} }; },
    onDidChangeTextDocument: state.events.textDocument.event,
    async openTextDocument(opts) {
      if (opts instanceof Uri) {
        const lines = fs.readFileSync(opts.fsPath, "utf8").split("\n");
        const languageId = { ".rs": "rust", ".py": "python", ".ts": "typescript" }[path.extname(opts.fsPath)] ?? "plaintext";
        return { uri: opts, languageId, lineCount: lines.length, isDirty: false, lineAt: (l) => ({ text: lines[l], range: new Range(l, 0, l, lines[l].length) }) };
      }
      const doc = { uri: Uri.parse(`untitled:${state.untitled.length}`), ...opts };
      state.untitled.push(doc);
      return doc;
    },
    async applyEdit(edit) { state.edits.push(edit); return true; },
    onDidChangeConfiguration: noopEvent,
    onDidChangeWorkspaceFolders: noopEvent,
    fs: { writeFile: async (u, b) => fs.writeFileSync(u.fsPath, b) },
  },
  languages: {
    registerCodeLensProvider(sel, p) { state.codeLens.push(p); return { dispose() {} }; },
    registerHoverProvider(sel, p) { state.hovers.push(p); return { dispose() {} }; },
    registerCodeActionsProvider(sel, p) { state.codeActions.push(p); return { dispose() {} }; },
    onDidChangeDiagnostics: state.events.diagnostics.event,
    getDiagnostics(uri) { return state.diagnostics.get(uri.fsPath) ?? []; },
    createDiagnosticCollection() {
      return {
        clear() { state.diagnostics.clear(); state.events.diagnostics.fire({ uris: [] }); },
        set(entries) { for (const [uri, ds] of entries) state.diagnostics.set(uri.fsPath, ds); state.events.diagnostics.fire({ uris: entries.map(([u]) => u) }); },
        dispose() {},
      };
    },
  },
};
module.exports = vscode;
