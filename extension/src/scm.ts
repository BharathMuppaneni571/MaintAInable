// The commit check in the Source Control side bar: verdicts for the
// functions in staged files, so problems show before the commit, not after.
// Staged files come from `git diff --cached`, run on this computer.

import * as cp from "node:child_process";
import * as vscode from "vscode";
import { verdictIcon } from "./colors.ts";
import { type CommitCheck, commitCheck, commitCheckTitle, parseStaged } from "./commitCheck.ts";
import type { ChangedFunction } from "./report.ts";
import type { RevealArgs } from "./tree.ts";
import type { Store } from "./store.ts";

type Node = { kind: "title"; text: string; icon: string } | { kind: "fn"; change: ChangedFunction };

function staged(root: string): Promise<string[]> {
  return new Promise((resolve) => {
    cp.execFile("git", ["diff", "--cached", "--name-only", "-z", "--relative"], { cwd: root, windowsHide: true }, (err, out) => resolve(err ? [] : parseStaged(out)));
  });
}

export class CommitCheckView implements vscode.TreeDataProvider<Node>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly store: Store;
  private readonly view: vscode.TreeView<Node>;
  private readonly subs: vscode.Disposable[] = [];
  private check: CommitCheck | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(store: Store) {
    this.store = store;
    this.view = vscode.window.createTreeView("maintainable.commitCheck", { treeDataProvider: this });
    const index = vscode.workspace.createFileSystemWatcher("**/.git/index");
    this.subs.push(
      this.view,
      index,
      store.onDidChange(() => this.refreshSoon()),
      index.onDidChange(() => this.refreshSoon()),
      index.onDidCreate(() => this.refreshSoon()),
    );
    this.refreshSoon();
  }

  private refreshSoon(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.refresh(), 250);
  }

  async refresh(): Promise<void> {
    const root = this.store.root;
    this.check = root && !this.store.isPaused() ? commitCheck(this.store.report, await staged(root)) : undefined;
    const bad = (this.check?.refactor.length ?? 0) + (this.check?.review.length ?? 0);
    this.view.badge = bad ? { value: bad, tooltip: commitCheckTitle(this.check) } : undefined;
    this.changed.fire();
  }

  getChildren(node?: Node): Node[] {
    if (node) return [];
    if (this.store.isPaused()) return [{ kind: "title", text: "MaintAInable is paused", icon: "debug-pause" }];
    const c = this.check;
    const title: Node = { kind: "title", text: commitCheckTitle(c), icon: c && (c.refactor.length || c.review.length) ? "warning" : "pass" };
    return [title, ...(c ? [...c.refactor, ...c.review].map((change): Node => ({ kind: "fn", change })) : [])];
  }

  getTreeItem(node: Node): vscode.TreeItem {
    if (node.kind === "title") {
      const item = new vscode.TreeItem(node.text);
      item.iconPath = new vscode.ThemeIcon(node.icon);
      item.tooltip = "Verdicts for the functions in staged files, from the last analysis. Save to update them.";
      return item;
    }
    const c = node.change;
    const item = new vscode.TreeItem(c.qualifiedName);
    item.description = `${c.path}:${c.range.startLine + 1}`;
    item.tooltip = new vscode.MarkdownString(`**${c.verdict === "refactor" ? "Refactor" : "Review"}**\n\n${c.reasons.map((r) => `- ${r}`).join("\n")}`);
    item.iconPath = verdictIcon(c.verdict);
    item.command = { command: "maintainable.reveal", title: "Go to Function", arguments: [{ path: c.path, range: c.range } satisfies RevealArgs] };
    return item;
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.changed.dispose();
    for (const s of this.subs) s.dispose();
  }
}
