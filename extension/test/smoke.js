// Runs inside VS Code with this repo open:
//   Code.exe --extensionDevelopmentPath=<repo>/extension --extensionTestsPath=<repo>/extension/test/smoke.js <repo>
const assert = require('assert');
const vscode = require('vscode');

exports.run = async () => {
  const result = await vscode.commands.executeCommand('maintainable.scan');
  const mine = vscode.languages.getDiagnostics()
    .flatMap(([uri, ds]) => ds
      // Hints mark the lines inside a function that add the most; they stay out of the Problems panel.
      .filter((d) => d.source === 'MaintAInable' && d.severity !== vscode.DiagnosticSeverity.Hint)
      .map((d) => ({ uri, d })));
  assert.strictEqual(result.failed, false);
  assert(result.files > 0);
  assert.strictEqual(result.warnings, mine.length);
  const walk = mine.find(({ d }) => d.message.startsWith('Walker.walk:'));
  assert(walk, `no warning for Walker.walk in ${mine.length} diagnostics`);
  assert(walk.uri.path.endsWith('/extract.rs'));
  const text = (await vscode.workspace.openTextDocument(walk.uri)).lineAt(walk.d.range.start.line).text;
  assert(text.includes('fn walk('), text);
  assert(walk.d.relatedInformation.length > 0);
};
