// Commands that act on one function or on the repository: Fix with AI,
// Explain, and the optional pre-commit check.

import * as vscode from "vscode";
import { AnalyzerError, runAnalyzer } from "./analyzer.ts";
import { explainMarkdown } from "./explain.ts";
import { findingFor, fixPrompt } from "./findings.ts";
import { relativePath } from "./model.ts";
import { type Delta, deltaText, improved } from "./movement.ts";
import type { Problems } from "./problems.ts";
import type { Store } from "./store.ts";

/** The function a command is about: the one it was given, else the one under the cursor. */
export function targetFunction(store: Store, rel?: unknown, id?: unknown): { rel: string; id: string } | undefined {
  if (typeof rel === "string" && typeof id === "string") return { rel, id };
  const editor = vscode.window.activeTextEditor;
  if (!editor || !store.root || editor.document.uri.scheme !== "file") return undefined;
  const path = relativePath(store.root, editor.document.uri.fsPath);
  const fn = path === undefined ? undefined : store.index?.functionAt(path, editor.selection.active.line);
  return fn && path !== undefined ? { rel: path, id: fn.id } : undefined;
}

/**
 * Hand a flagged function to the editor's own AI chat, with the reasons it
 * was flagged. Falls back to the clipboard when there is no chat. After the
 * next save, says how the numbers moved. Resolves with where the prompt went.
 */
export class FixWithAi implements vscode.Disposable {
  private readonly store: Store;
  private readonly problems: Problems;
  /** Functions waiting for their re-check, with the move seen when the fix started. */
  private readonly pending = new Map<string, Delta | undefined>();
  private readonly sub: vscode.Disposable;

  constructor(store: Store, problems: Problems) {
    this.store = store;
    this.problems = problems;
    this.sub = store.onDidChange(() => this.recheck());
  }

  async run(rel?: unknown, id?: unknown): Promise<"chat" | "clipboard" | undefined> {
    const target = targetFunction(this.store, rel, id);
    const index = this.store.index;
    if (!target || !index) {
      void vscode.window.showInformationMessage("MaintAInable: put the cursor inside a function, then try Fix with AI again.");
      return undefined;
    }
    const max = vscode.workspace.getConfiguration("maintainable").get("maxCognitive", 15);
    const f = this.problems.byId(target.rel, target.id) ?? findingFor(index, target.rel, target.id, max);
    if (!f) return undefined;
    const prompt = fixPrompt(target.rel, f);
    this.pending.set(target.id, this.store.deltas.get(target.id));
    try {
      await vscode.commands.executeCommand("workbench.action.chat.open", { query: prompt });
      void vscode.window.showInformationMessage(`MaintAInable: asked your AI chat to fix ${f.qualifiedName}. Save the file after the edit and I'll re-check it.`);
      return "chat";
    } catch {
      await vscode.env.clipboard.writeText(prompt);
      void vscode.window.showInformationMessage(`MaintAInable: no AI chat here, so the fix prompt for ${f.qualifiedName} is on your clipboard. Save after the edit and I'll re-check it.`);
      return "clipboard";
    }
  }

  private recheck(): void {
    for (const [id, seen] of this.pending) {
      const now = this.store.deltas.get(id);
      if (!now || now === seen) continue;
      this.pending.delete(id);
      const text = deltaText(now);
      const message = improved(now) ? `MaintAInable: ${now.qualifiedName} is better after the fix: ${text}.` : `MaintAInable: ${now.qualifiedName} after the fix: ${text}.`;
      void vscode.window.showInformationMessage(message, "Open Dashboard").then((b) => b && vscode.commands.executeCommand("maintainable.openDashboard", id));
    }
  }

  dispose(): void {
    this.sub.dispose();
  }
}

/** Open a plain-language explanation of a function beside the editor. Resolves with the Markdown, for tests. */
export async function explainFunction(store: Store, rel?: unknown, id?: unknown): Promise<string | undefined> {
  const target = targetFunction(store, rel, id);
  const entry = target && store.index?.functions.get(target.id);
  if (!target || !entry) {
    void vscode.window.showInformationMessage("MaintAInable: put the cursor inside a function, then ask for an explanation.");
    return undefined;
  }
  const markdown = explainMarkdown(target.rel, entry.fn, store.index?.changeFor(target.rel, target.id));
  const doc = await vscode.workspace.openTextDocument({ content: markdown, language: "markdown" });
  try {
    await vscode.commands.executeCommand("markdown.showPreviewToSide", doc.uri);
  } catch {
    await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preview: true });
  }
  return markdown;
}

/** Install or remove the pre-commit check in the current repository. Resolves with the analyzer's message. */
export async function preCommitHook(context: vscode.ExtensionContext, store: Store, action: "install" | "uninstall"): Promise<string | undefined> {
  const root = store.root ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!root) {
    void vscode.window.showInformationMessage("MaintAInable: open a folder in a git repository first.");
    return undefined;
  }
  let strict = false;
  if (action === "install") {
    const pick = await vscode.window.showQuickPick(
      [
        { label: "Block new Refactor code", description: "Recommended", strict: false },
        { label: "Block new Refactor and Review code", description: "Strict", strict: true },
      ],
      { placeHolder: "What should stop a commit? You can always skip with git commit --no-verify." },
    );
    if (!pick) return undefined;
    strict = pick.strict;
  }
  const args = ["hook", action, root];
  if (strict) args.push("--strict");
  try {
    const out = (await runAnalyzer(context, args, root)).trim().replace(/\n+/g, " ");
    void vscode.window.showInformationMessage(`MaintAInable: ${out}`);
    return out;
  } catch (e) {
    const message = e instanceof AnalyzerError ? e.message : (e as Error).message;
    void vscode.window.showErrorMessage(`MaintAInable: ${message}`);
    return undefined;
  }
}
