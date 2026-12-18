// Activates the bundled extension against a fake `vscode` module and the real
// analyzer, then checks what each view shows. Needs `npm run build` and a
// release build of the analyzer (`cargo build --release` at the repo root).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import Module, { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const here = import.meta.dirname;
const extDir = resolve(here, "..");
const repo = resolve(extDir, "..");
const bundle = join(extDir, "dist", "extension.js");
const binary = join(repo, "target", "release", process.platform === "win32" ? "maintainable.exe" : "maintainable");
const ready = existsSync(bundle) && existsSync(binary);

const require = createRequire(import.meta.url);
const fake = require("./fakes/vscode.cjs");
// Use the fresh release build, not a copy left in extension/bin by an older package run.
fake.__state.config.binaryPath = binary;
const resolveFilename = (Module as unknown as { _resolveFilename: (r: string, ...a: unknown[]) => string })._resolveFilename;
(Module as unknown as { _resolveFilename: (r: string, ...a: unknown[]) => string })._resolveFilename = function (request: string, ...rest: unknown[]) {
  return request === "vscode" ? require.resolve("./fakes/vscode.cjs") : resolveFilename.call(this, request, ...rest);
};

async function until(check: () => boolean, ms = 60_000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}

test("activates, analyzes the repo and fills every view", { skip: !ready && "build the extension and the release analyzer first" }, async () => {
  const s = fake.__state;
  s.workspaceRoot = repo;
  const storage = mkdtempSync(join(tmpdir(), "maintainable-host-"));
  const context = {
    subscriptions: [] as { dispose(): void }[],
    extensionPath: extDir,
    extensionUri: fake.Uri.file(extDir),
    globalStorageUri: fake.Uri.file(storage),
    globalState: new fake.Memento(),
    workspaceState: new fake.Memento(),
  };
  const ext = require(bundle);
  ext.activate(context);

  const manifest = JSON.parse(readFileSync(join(extDir, "package.json"), "utf8"));
  for (const c of manifest.contributes.commands) assert.ok(s.commands.has(c.command), `registers ${c.command}`);

  await until(() => s.context["maintainable.hasReport"] === true || s.messages.length > 0);
  assert.deepEqual(s.messages, []);
  assert.equal(s.context["maintainable.running"], false);
  // Each analysis adds a point to the health history kept in the extension's storage.
  const historyDir = join(storage, "history");
  const snapshots = JSON.parse(readFileSync(join(historyDir, readdirSync(historyDir)[0]), "utf8"));
  assert.equal(snapshots.length, 1);
  assert.equal(typeof snapshots[0].health, "number");

  const status = s.statusItems[0];
  assert.match(status.text, /^\$\(pulse\) Health \d+/);
  assert.equal(status.command, "maintainable.statusMenu");

  const tree = s.treeProviders.get("maintainable.overview");
  const sections = tree.getChildren().map((n: unknown) => tree.getTreeItem(n).label);
  assert.ok(sections.some((l: string) => l.startsWith("Riskiest functions")), sections.join(", "));
  assert.ok(sections.some((l: string) => l.startsWith("Project")), sections.join(", "));
  assert.ok(sections.some((l: string) => l.startsWith("Other checks")), sections.join(", "));
  // Next up sits on top: the one thing worth fixing first, with its fix button.
  // It only shows when something qualifies, which depends on this repo's state.
  const items = tree.getChildren().map((n: unknown) => tree.getTreeItem(n));
  const at = items.findIndex((i: { contextValue?: string }) => i.contextValue === "nextUp");
  assert.ok(at <= 0, "Next up is first when shown");
  if (at === 0) {
    assert.match(items[0].label, /^Next up: /);
    assert.equal(items[0].command.command, "maintainable.reveal");
  }

  // The commit check in Source Control reads the staged files from git.
  const commit = s.treeProviders.get("maintainable.commitCheck");
  await commit.refresh();
  const headline = commit.getTreeItem(commit.getChildren()[0]).label;
  assert.match(headline, /staged|Staged/, headline);

  // The weekly recap is a local Markdown page.
  const recap = await s.commands.get("maintainable.weeklyRecap")();
  assert.match(recap, /^# MaintAInable weekly recap: /);
  assert.equal(s.untitled.at(-1).language, "markdown");

  // CodeLens and hover on the file with the riskiest function.
  const hotspots = tree.getChildren().find((n: { id?: string }) => n.id === "hotspots");
  const riskiest = tree.getTreeItem(tree.getChildren(hotspots)[0]);
  const file = join(repo, ...riskiest.command.arguments[0].path.split("/"));
  const text = readFileSync(file, "utf8").split("\n");
  const doc = {
    uri: fake.Uri.file(file),
    lineCount: text.length,
    isDirty: false,
    lineAt: (l: number) => ({ range: new fake.Range(l, 0, l, text[l].length) }),
  };
  // Unchanged code only gets a lens when critical, and whether this repo has
  // critical code depends on its state, so the hover falls back to the riskiest function.
  const lenses = s.codeLens[0].provideCodeLenses(doc);
  if (lenses.length) assert.match(lenses[0].command.title, /\$\((flame|error|warning|pass)\)/);
  const line = lenses[0]?.range.start.line ?? riskiest.command.arguments[0].range.startLine;
  const hover = s.hovers[0].provideHover(doc, new fake.Position(line, 0));
  assert.match(hover.contents.value, /\*\*Risk \d+\*\* of 100/);
  // The card: a bar per measure against its limit, then what to do about it.
  assert.match(hover.contents.value, /\| \$\((pass|warning|error)\) Cognitive \| `[▰▱]{10}( ▲)?` \| \d+ \| 25 \|/);
  assert.match(hover.contents.value, /Fix with AI\]\(command:maintainable\.fixWithAi/);
  assert.match(hover.contents.value, /Ignore\]\(command:maintainable\.ignoreFunction/);
  // Ignore adds the comment above the function, at its indent.
  const [hoverRel, hoverId] = JSON.parse(decodeURIComponent(/command:maintainable\.ignoreFunction\?([^ )]+)/.exec(hover.contents.value)![1]));
  assert.equal(await s.commands.get("maintainable.ignoreFunction")(hoverRel, hoverId), line);
  const [ignoreEdit] = s.edits.at(-1).inserts;
  assert.equal(ignoreEdit.position.line, line);
  assert.match(ignoreEdit.text, /^\s*\/\/ maintainable-ignore: explain why\n$/);

  // Scan: every flagged function is in the Problems panel with what's wrong
  // and the lines that add to it. Mirrors test/smoke.js, which runs in VS Code.
  const result = await s.commands.get("maintainable.scan")();
  assert.equal(result.failed, false);
  assert.ok(result.files > 0);
  type Diag = { source: string; severity: number; message: string; range: { start: { line: number } }; relatedInformation: unknown[] };
  const mine = [...s.diagnostics].flatMap(([p, ds]: [string, Diag[]]) =>
    ds.filter((d) => d.source === "MaintAInable" && d.severity !== fake.DiagnosticSeverity.Hint).map((d) => ({ p, d })));
  assert.equal(result.warnings, mine.length);
  const walk = mine.find(({ d }) => d.message.startsWith("Walker.walk:"));
  assert.ok(walk, `no problem for Walker.walk in ${mine.length}`);
  assert.ok(walk.p.endsWith("extract.rs"));
  const extract = readFileSync(walk.p, "utf8").split("\n");
  assert.match(extract[walk.d.range.start.line], /fn walk\(/);
  assert.ok(walk.d.relatedInformation.length > 0, "lists where the complexity comes from");
  const hints = s.diagnostics.get(walk.p).filter((d: { severity: number }) => d.severity === fake.DiagnosticSeverity.Hint);
  assert.ok(hints.length > 0, "marks the lines that add the most");

  // Quick fixes: copy a fix prompt, open the dashboard, ignore the function.
  const extractDoc = { uri: fake.Uri.file(walk.p), languageId: "rust", lineCount: extract.length, lineAt: (n: number) => ({ text: extract[n] }) };
  const actions = s.codeActions[0].provideCodeActions(extractDoc, walk.d.range, { diagnostics: [walk.d] });
  assert.deepEqual(actions.map((a: { title: string }) => a.title), [
    "Fix with AI (opens your AI chat)",
    "Copy a fix prompt for your AI assistant",
    "Explain this function in plain words",
    "Show why in the MaintAInable dashboard",
    "Ignore this function (add a maintainable-ignore comment)",
  ]);
  const [ins] = actions[4].edit.inserts;
  assert.equal(ins.position.line, walk.d.range.start.line);
  assert.equal(ins.text, `${extract[walk.d.range.start.line].match(/^\s*/)![0]}// maintainable-ignore: explain why\n`);
  await s.commands.get(actions[1].command.command)(...actions[1].command.arguments);
  assert.match(s.clipboard, /^Refactor `Walker.walk` in crates\/maintainable-core\/src\/extract.rs \(lines \d+ to \d+\)/);
  assert.match(s.clipboard, /Where the complexity comes from:\n- line \d+: \+\d/);

  // Right-click "Check Maintainability": the function under the cursor opens in the dashboard.
  const walkLine = walk.d.range.start.line;
  fake.window.activeTextEditor = {
    document: { uri: fake.Uri.file(walk.p), isDirty: false },
    selection: { active: new fake.Position(walkLine + 3, 0), start: new fake.Position(walkLine + 3, 0) },
  };
  const checked = await s.commands.get("maintainable.checkFunction")();
  assert.match(checked, /extract\.rs#Walker\.walk#/);
  const panel = s.panels.at(-1);
  assert.equal(panel.viewType, "maintainable.dashboard");
  panel.receive({ type: "ready" });
  assert.deepEqual(panel.webview.posted.at(-1), { type: "focus", id: checked });
  // The drawer asks for this function's history: read from local git, one point per commit that changed it.
  panel.receive({ type: "history", id: checked });
  const historyReply = await waitFor(() => panel.webview.posted.find((m: { type: string; id?: string }) => m.type === "history" && m.id === checked));
  assert.equal(historyReply.error, undefined);
  assert.ok(Array.isArray(historyReply.points) && historyReply.points.length >= 1);
  assert.match(historyReply.points[0].commit, /^[0-9a-f]{7}$/);
  assert.equal(typeof historyReply.points[0].cognitive, "number");
  // Outside any function, it says so instead.
  fake.window.activeTextEditor.selection = { active: new fake.Position(0, 0), start: new fake.Position(0, 0) };
  assert.equal(await s.commands.get("maintainable.checkFunction")(), undefined);
  assert.match(s.messages.at(-1)[1], /put the cursor inside a function/);

  // Fix with AI: into the editor's chat when there is one, else the clipboard.
  const [walkRel, walkId] = actions[0].command.arguments;
  s.clipboard = "";
  assert.equal(await s.commands.get("maintainable.fixWithAi")(walkRel, walkId), "clipboard");
  assert.match(s.clipboard, /^Refactor `Walker.walk`/);
  s.chat = true;
  assert.equal(await s.commands.get("maintainable.fixWithAi")(walkRel, walkId), "chat");
  const asked = s.executed.filter(([id]: [string]) => id === "workbench.action.chat.open").at(-1);
  assert.match(asked[1].query, /^Refactor `Walker.walk`/);
  s.chat = false;

  // Explain: plain words from the numbers, opened beside the editor.
  const explained = await s.commands.get("maintainable.explainFunction")(walkRel, walkId);
  assert.match(explained, /^# Walker\.walk\n/);
  assert.match(explained, /lines of code and takes \d+ parameters?\./);
  assert.match(explained, /Nothing was sent anywhere/);
  assert.equal(s.untitled.at(-1).language, "markdown");

  // The status bar menu: this file's worst problems first, then the dashboard and Pause.
  let menu: { label: string; kind?: number }[] = [];
  s.pick = (items: { label: string; kind?: number }[]) => { menu = items; return undefined; };
  assert.equal(await s.commands.get("maintainable.statusMenu")(), undefined);
  s.pick = undefined;
  const labels = menu.map((i) => i.label);
  assert.equal(labels[0], "In this file");
  // Which functions come first depends on what is changed in this repo right now, so only the shape is checked.
  assert.match(labels[1], /^\$\((error|warning)\) \S/, labels.join(", "));
  assert.ok(labels.includes("$(graph) Open Dashboard"));
  assert.ok(labels.includes("$(debug-pause) Pause…"));

  // Focus mode keeps the flagged function's lines bright and dims the rest.
  const dimmed: unknown[][] = [];
  const extractLines = readFileSync(walk.p, "utf8").split("\n");
  fake.window.activeTextEditor.document = {
    uri: fake.Uri.file(walk.p),
    isDirty: false,
    lineCount: extractLines.length,
    lineAt: (l: number) => ({ range: new fake.Range(l, 0, l, extractLines[l].length) }),
  };
  fake.window.activeTextEditor.setDecorations = (_t: unknown, ranges: unknown[]) => dimmed.push(ranges);
  fake.window.visibleTextEditors = [fake.window.activeTextEditor];
  const kept = await s.commands.get("maintainable.toggleFocus")();
  assert.ok(kept > 1, "keeps the problem lines bright");
  assert.equal(s.context["maintainable.focus"], true);
  assert.ok(dimmed.some((r) => r.length > 0), "dims the other lines");
  await s.commands.get("maintainable.toggleFocus")();
  assert.equal(s.context["maintainable.focus"], false);
  fake.window.visibleTextEditors = [];

  // Pause for one file: its problems go, every other file's stay.
  type Pickable = { value: string };
  const before = s.diagnostics.size;
  s.pick = (items: Pickable[]) => items.find((i) => i.value === "file");
  assert.equal(await s.commands.get("maintainable.pause")(), "file");
  assert.equal(s.diagnostics.has(walk.p), false, "the paused file has no problems listed");
  assert.equal(s.diagnostics.size, before - 1);
  assert.match(status.text, /paused/, "the status bar says the file in view is paused");
  assert.equal(s.context["maintainable.paused"], false, "the rest isn't paused");
  fake.window.activeTextEditor = undefined;

  // Pause until resumed: nothing is listed, CodeLens and hovers go quiet, the sidebar says so.
  s.pick = (items: Pickable[]) => items.find((i) => i.value === "resume");
  assert.equal(await s.commands.get("maintainable.pause")(), "resume");
  assert.equal(s.config.paused, true);
  assert.equal(s.context["maintainable.paused"], true);
  assert.equal(s.diagnostics.size, 0);
  assert.equal(status.text, "$(debug-pause) MaintAInable paused");
  assert.equal(status.command, "maintainable.resume");
  assert.deepEqual(s.codeLens[0].provideCodeLenses(doc), []);
  assert.equal(s.hovers[0].provideHover(doc, new fake.Position(line, 0)), undefined);
  const pausedTree = tree.getChildren();
  assert.equal(pausedTree.length, 1);
  assert.equal(tree.getTreeItem(pausedTree[0]).command.command, "maintainable.resume");
  // Asking for an analysis while paused offers to resume instead.
  await s.commands.get("maintainable.analyze")();
  assert.deepEqual(s.messages.at(-1), ["info", "MaintAInable is paused."]);

  // Resume: the setting and the paused file are cleared, and the project is analyzed again.
  await s.commands.get("maintainable.resume")();
  assert.equal("paused" in s.config, false);
  assert.equal(s.context["maintainable.paused"], false);
  await until(() => s.diagnostics.has(walk.p));
  assert.match(status.text, /^\$\(pulse\) Health \d+/);
  s.pick = undefined;

  for (const d of context.subscriptions) d.dispose();
});

test("adds and removes the pre-commit check", { skip: !ready && "build the extension and the release analyzer first" }, async () => {
  const s = fake.__state;
  const dir = mkdtempSync(join(tmpdir(), "maintainable-hook-"));
  execFileSync("git", ["init", "-q", dir]);
  s.workspaceRoot = dir;
  const context = {
    subscriptions: [] as { dispose(): void }[],
    extensionPath: extDir,
    extensionUri: fake.Uri.file(extDir),
    globalStorageUri: fake.Uri.file(mkdtempSync(join(tmpdir(), "maintainable-host-"))),
    globalState: new fake.Memento(),
    workspaceState: new fake.Memento(),
  };
  require(bundle).activate(context);
  s.pick = (items: { strict: boolean }[]) => items.find((i) => i.strict);
  const added = await s.commands.get("maintainable.installHook")();
  assert.match(added, /Installed the pre-commit check/);
  const hook = readFileSync(join(dir, ".git", "hooks", "pre-commit"), "utf8");
  assert.match(hook, /check --strict/);
  const removed = await s.commands.get("maintainable.removeHook")();
  assert.match(removed, /Removed the pre-commit check/);
  assert.equal(existsSync(join(dir, ".git", "hooks", "pre-commit")), false);
  s.pick = undefined;
  for (const d of context.subscriptions) d.dispose();
});

test("the bug hunt plays once per file, and edits or tab switches never replay it", { skip: !ready && "build the extension and the release analyzer first" }, async () => {
  const s = fake.__state;
  s.workspaceRoot = repo;
  s.diagnostics.clear();
  const context = {
    subscriptions: [] as { dispose(): void }[],
    extensionPath: extDir,
    extensionUri: fake.Uri.file(extDir),
    globalStorageUri: fake.Uri.file(mkdtempSync(join(tmpdir(), "maintainable-host-"))),
    globalState: new fake.Memento(),
    workspaceState: new fake.Memento(),
  };
  require(bundle).activate(context);
  await until(() => [...s.diagnostics.values()].some((ds: { severity: number }[]) => ds.some((d) => d.severity === fake.DiagnosticSeverity.Warning)));
  const [file] = [...s.diagnostics].find(([, ds]: [string, { severity: number }[]]) => ds.some((d) => d.severity === fake.DiagnosticSeverity.Warning))!;
  const lines = readFileSync(file, "utf8").split("\n");
  const doc = {
    uri: fake.Uri.file(file),
    lineCount: lines.length,
    isDirty: false,
    lineAt: (l: number) => ({ text: lines[l], range: new fake.Range(l, 0, l, lines[l].length) }),
  };
  type Deco = { opts: { isWholeLine?: boolean; backgroundColor?: { id?: string } } };
  const editor = () => {
    const ed = {
      document: doc,
      visibleRanges: [new fake.Range(0, 0, lines.length - 1, 0)],
      selection: { active: new fake.Position(0, 0) },
      options: { tabSize: 4 },
      creature: 0,
      tints: new Map<Deco, unknown[]>(),
      setDecorations(t: Deco, list: { renderOptions?: { before?: unknown } }[]) {
        if (list.some((o) => o.renderOptions?.before)) ed.creature++;
        const id = t.opts.backgroundColor?.id;
        if (t.opts.isWholeLine && typeof id === "string" && id.startsWith("maintainable.")) ed.tints.set(t, list);
      },
      shown: () => [...ed.tints.values()].reduce((n: number, l) => n + l.length, 0),
    };
    return ed;
  };
  const show = (ed: ReturnType<typeof editor>) => {
    fake.window.visibleTextEditors = [ed];
    s.events.visibleEditors.fire([ed]);
  };

  // First time the file is on screen: the creature hunts, then every line is settled.
  const first = editor();
  show(first);
  assert.ok(first.creature > 0, "the hunt starts");
  await until(() => first.shown() > 0 && first.creature > 0, 10_000);
  const settled = first.shown();
  await new Promise((r) => setTimeout(r, 4000));
  assert.ok(first.shown() >= settled);

  // Switching away and back: the lines are there at once, with no second hunt.
  fake.window.visibleTextEditors = [];
  s.events.visibleEditors.fire([]);
  const again = editor();
  show(again);
  assert.equal(again.creature, 0, "no second hunt on a tab switch");
  assert.equal(again.shown(), first.shown());

  // Typing hides them; undoing back to the saved text shows them again, still with no hunt.
  doc.isDirty = true;
  s.events.textDocument.fire({ document: doc, contentChanges: [{}] });
  assert.equal(again.shown(), 0);
  doc.isDirty = false;
  s.events.textDocument.fire({ document: doc, contentChanges: [{}] });
  assert.equal(again.shown(), first.shown());

  // A new analysis after a save updates the lines in place, again with no hunt.
  await s.commands.get("maintainable.analyze")();
  assert.equal(again.creature, 0, "no hunt after a save");
  assert.ok(again.shown() > 0);

  fake.window.visibleTextEditors = [];
  for (const d of context.subscriptions) d.dispose();
});

/** Polls until `get` returns something, for replies the host sends after a CLI run. */
async function waitFor<T>(get: () => T | undefined, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = get();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 50));
  }
}
