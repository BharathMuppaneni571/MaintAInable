// The dashboard panel. One panel per window; it follows the store.

import * as vscode from "vscode";
import { enabledChecks, withEnabledIssues } from "./checks.ts";
import type { FromWebview, ToWebview } from "./messages.ts";
import type { Store } from "./store.ts";

export class Dashboard implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private ready = false;
  private pendingFocus: string | undefined;
  private readonly context: vscode.ExtensionContext;
  private readonly store: Store;
  private readonly subs: vscode.Disposable[];

  constructor(context: vscode.ExtensionContext, store: Store) {
    this.context = context;
    this.store = store;
    this.subs = [
      store.onDidChange(() => this.postReport()),
      vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration("maintainable.checks") && this.postReport()),
    ];
  }

  show(focusId?: string): void {
    if (this.panel) {
      this.panel.reveal(undefined, false);
      if (focusId) this.focus(focusId);
      return;
    }
    const media = vscode.Uri.joinPath(this.context.extensionUri, "dist");
    const panel = vscode.window.createWebviewPanel("maintainable.dashboard", "MaintAInable", vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [media],
    });
    const logo = (name: string) => vscode.Uri.joinPath(this.context.extensionUri, "media", name);
    panel.iconPath = { light: logo("logo-black.svg"), dark: logo("logo-white.svg") };
    this.panel = panel;
    this.ready = false;
    this.pendingFocus = focusId;
    panel.webview.html = this.html(panel.webview, media);
    panel.webview.onDidReceiveMessage((m: FromWebview) => this.onMessage(m), undefined, this.context.subscriptions);
    panel.onDidDispose(() => {
      this.panel = undefined;
      this.ready = false;
    });
  }

  private focus(id: string): void {
    if (this.ready) this.post({ type: "focus", id });
    else this.pendingFocus = id;
  }

  private onMessage(m: FromWebview): void {
    switch (m.type) {
      case "ready":
        this.ready = true;
        this.postReport();
        if (this.pendingFocus) this.post({ type: "focus", id: this.pendingFocus });
        this.pendingFocus = undefined;
        break;
      case "open":
        void vscode.commands.executeCommand("maintainable.reveal", { path: m.path, range: m.range });
        break;
      case "analyze":
        void vscode.commands.executeCommand("maintainable.analyze");
        break;
      case "export":
        void vscode.commands.executeCommand("maintainable.exportReport");
        break;
      case "copyPrompt":
        void vscode.commands.executeCommand("maintainable.copyFixPrompt", m.path, m.id);
        break;
    }
  }

  private postReport(): void {
    if (!this.ready) return;
    const config = vscode.workspace.getConfiguration("maintainable");
    const enabled = enabledChecks((k) => config.get<boolean>(`checks.${k}`));
    const report = this.store.report && withEnabledIssues(this.store.report, enabled);
    this.post({ type: "report", report, status: this.store.state, history: this.store.history });
  }

  private post(m: ToWebview): void {
    void this.panel?.webview.postMessage(m);
  }

  private html(webview: vscode.Webview, media: vscode.Uri): string {
    const nonce = makeNonce();
    const script = webview.asWebviewUri(vscode.Uri.joinPath(media, "webview.js"));
    const style = webview.asWebviewUri(vscode.Uri.joinPath(media, "webview.css"));
    const csp = [
      "default-src 'none'",
      `style-src ${webview.cspSource}`,
      `script-src 'nonce-${nonce}'`,
      `img-src ${webview.cspSource} data:`,
      `font-src ${webview.cspSource}`,
    ].join("; ");
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${style}">
<title>MaintAInable</title>
</head>
<body>
<div id="app"></div>
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
  }

  dispose(): void {
    for (const s of this.subs) s.dispose();
    this.panel?.dispose();
  }
}

function makeNonce(): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let s = "";
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  for (const b of bytes) s += chars[b % chars.length];
  return s;
}
