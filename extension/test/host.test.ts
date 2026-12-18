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

  const tree = s.treeProviders.get("maintainable.overview");
  const sections = tree.getChildren().map((n: unknown) => tree.getTreeItem(n).label);
  assert.ok(sections.some((l: string) => l.startsWith("Riskiest functions")), sections.join(", "));
  assert.ok(sections.some((l: string) => l.startsWith("Project")), sections.join(", "));
  assert.ok(sections.some((l: string) => l.startsWith("Other checks")), sections.join(", "));

  // CodeLens and hover on the analyzer's own riskiest file.
  const file = join(repo, "crates", "maintainable-core", "src", "analyze.rs");
  const text = readFileSync(file, "utf8").split("\n");
  const doc = {
    uri: fake.Uri.file(file),
    lineCount: text.length,
    isDirty: false,
    lineAt: (l: number) => ({ range: new fake.Range(l, 0, l, text[l].length) }),
  };
  const lenses = s.codeLens[0].provideCodeLenses(doc);
  assert.ok(lenses.length > 0, "shows CodeLens on a risky file");
  assert.match(lenses[0].command.title, /\$\((flame|error|warning|pass)\)/);
  const line = lenses[0].range.start.line;
  const hover = s.hovers[0].provideHover(doc, new fake.Position(line, 0));
  assert.match(hover.contents.value, /\*\*Risk \d+\*\* of 100/);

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
  fake.window.activeTextEditor = undefined;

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
