// Installs a packaged .vsix the way VS Code would (unzips its extension/
// folder), then activates it against the fake `vscode` module with no
// binaryPath set, so only the analyzer inside the package can answer.
// Run it with the network cut off to show nothing is downloaded:
//
//   MAINTAINABLE_VSIX=maintainable-linux-x64-0.0.2.vsix unshare -rn npm run test:vsix
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import Module, { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const vsix = process.env.MAINTAINABLE_VSIX && resolve(process.env.MAINTAINABLE_VSIX);
const require = createRequire(import.meta.url);

test("a packaged extension analyzes a project with only what it ships", { skip: !vsix && "set MAINTAINABLE_VSIX to a packaged .vsix" }, async () => {
  const unpacked = mkdtempSync(join(tmpdir(), "maintainable-vsix-"));
  // GitHub's Windows runners have no unzip. Windows' own tar reads zips; call it
  // by full path, since under Git Bash plain `tar` is GNU tar, which can't.
  if (process.platform === "win32") execFileSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"), ["-xf", vsix!, "-C", unpacked]);
  else execFileSync("unzip", ["-q", vsix!, "-d", unpacked]);
  const extDir = join(unpacked, "extension");
  const manifest = JSON.parse(readFileSync(join(extDir, "package.json"), "utf8"));
  const target = `${process.platform}-${process.arch}`;
  const exe = process.platform === "win32" ? "maintainable.exe" : "maintainable";
  const shipped = join(extDir, "bin", target, exe);
  assert.ok(existsSync(shipped), `the package has an analyzer for ${target}`);
  assert.ok(process.platform === "win32" || (statSync(shipped).mode & 0o111) !== 0, "the analyzer is executable");

  const fake = require("./fakes/vscode.cjs");
  fake.__state.config.binaryPath = "";
  const resolveFilename = (Module as unknown as { _resolveFilename: (r: string, ...a: unknown[]) => string })._resolveFilename;
  (Module as unknown as { _resolveFilename: (r: string, ...a: unknown[]) => string })._resolveFilename = function (request: string, ...rest: unknown[]) {
    return request === "vscode" ? require.resolve("./fakes/vscode.cjs") : resolveFilename.call(this, request, ...rest);
  };

  const project = process.env.MAINTAINABLE_PROJECT ?? makeProject();
  const s = fake.__state;
  s.workspaceRoot = project;
  const storage = mkdtempSync(join(tmpdir(), "maintainable-storage-"));
  const ext = require(join(extDir, manifest.main));
  ext.activate({ subscriptions: [], extensionPath: extDir, extensionUri: fake.Uri.file(extDir), globalStorageUri: fake.Uri.file(storage), globalState: new fake.Memento(), workspaceState: new fake.Memento() });

  const start = Date.now();
  while (s.context["maintainable.hasReport"] !== true && s.messages.length === 0) {
    if (Date.now() - start > 60_000) throw new Error(`timed out: ${JSON.stringify({ context: s.context, messages: s.messages, status: s.statusItems.map((i: { text: string; tooltip: unknown }) => [i.text, JSON.stringify(i.tooltip)]), workspaceRoot: s.workspaceRoot })}`);
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.deepEqual(s.messages, []);
  assert.match(s.statusItems[0].text, /Health \d+/);
  const scan = await s.commands.get("maintainable.scan")();
  assert.equal(scan.failed, false);
  const messages = [...s.diagnostics.values()].flat().map((d: { message: string }) => d.message);
  assert.ok(messages.some((m: string) => /breakpoint/i.test(m)), "the dead-code check ran from the packaged analyzer");
  assert.ok(messages.some((m: string) => /drops the error/.test(m)), "the swallowed-error check ran from the packaged analyzer");
});

/**
 * A small git project outside the repository, so no development build can be
 * found by accident: one commit, then an edit, so changes and the extra checks
 * run too. Set MAINTAINABLE_PROJECT to use one made beforehand instead.
 */
function makeProject(): string {
  const project = mkdtempSync(join(tmpdir(), "maintainable-project-"));
  cpSync(resolve(import.meta.dirname, "..", "..", "fixtures", "metrics"), join(project, "metrics"), { recursive: true });
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: project });
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "start");
  writeFileSync(
    join(project, "metrics", "added.ts"),
    "export function added(a: boolean, b: boolean) {\n  if (a) {\n    if (b) return 1;\n  }\n  debugger;\n  try { JSON.parse(\"\"); } catch (e) {}\n  return 0;\n}\n",
  );
  return project;
}
