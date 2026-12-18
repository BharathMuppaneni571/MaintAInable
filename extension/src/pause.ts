// Pause and resume: a developer can switch MaintAInable off for one file,
// for an hour, or until they resume it, from the command palette or the
// status bar. While paused nothing is analyzed, highlighted or listed.

import * as vscode from "vscode";
import { type PauseState, isPaused, pauseDescription, pausedEverywhere, tidy } from "./pausing.ts";

const UNTIL_KEY = "maintainable.pauseUntil";
const FILES_KEY = "maintainable.pausedFiles";
const HOUR_MS = 60 * 60 * 1000;

export class Pause implements vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  private readonly context: vscode.ExtensionContext;
  private readonly subs: vscode.Disposable[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(context: vscode.ExtensionContext) {
    this.context = context;
    this.subs.push(
      vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration("maintainable.paused") && this.update()),
    );
    this.schedule();
    this.publish();
  }

  get state(): PauseState {
    const until = this.context.globalState.get<number>(UNTIL_KEY);
    return tidy({
      setting: vscode.workspace.getConfiguration("maintainable").get<boolean>("paused", false),
      until: typeof until === "number" ? until : undefined,
      files: this.context.workspaceState.get<string[]>(FILES_KEY, []),
    }, Date.now());
  }

  /** Paused for this file, or everywhere when no file is given. */
  isPaused(file?: string): boolean {
    return isPaused(this.state, Date.now(), file);
  }

  get everywhere(): boolean {
    return pausedEverywhere(this.state, Date.now());
  }

  /** What the status bar says while something is paused. */
  get description(): string | undefined {
    return pauseDescription(this.state, Date.now(), (ms) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }));
  }

  /** Ask how long to pause for. Resolves with the choice, for tests. */
  async pick(): Promise<string | undefined> {
    const file = activeFile();
    const items: (vscode.QuickPickItem & { value: string })[] = [];
    if (file && !this.isPaused(file)) items.push({ value: "file", label: "$(file) Pause for this file", description: vscode.workspace.asRelativePath?.(file) ?? file });
    items.push(
      { value: "hour", label: "$(clock) Pause for 1 hour", description: "Everything comes back on its own." },
      { value: "resume", label: "$(debug-pause) Pause until I resume", description: "Run MaintAInable: Resume, or click the status bar." },
    );
    const picked = await vscode.window.showQuickPick(items, { title: "Pause MaintAInable", placeHolder: "No analysis, highlights or problems while paused. Nothing is lost." });
    if (!picked) return undefined;
    if (picked.value === "file" && file) await this.pauseFile(file);
    if (picked.value === "hour") await this.pauseFor(HOUR_MS);
    if (picked.value === "resume") await this.pauseUntilResumed();
    return picked.value;
  }

  async pauseFile(file: string): Promise<void> {
    const files = this.state.files;
    if (!files.includes(file)) await this.context.workspaceState.update(FILES_KEY, [...files, file]);
    this.update();
  }

  async pauseFor(ms: number): Promise<void> {
    await this.context.globalState.update(UNTIL_KEY, Date.now() + ms);
    this.schedule();
    this.update();
  }

  async pauseUntilResumed(): Promise<void> {
    await vscode.workspace.getConfiguration("maintainable").update("paused", true, vscode.ConfigurationTarget.Global);
    this.update();
  }

  /** Resume everything: the setting, a timed pause and every paused file. */
  async resume(): Promise<void> {
    const config = vscode.workspace.getConfiguration("maintainable");
    if (config.get<boolean>("paused", false)) {
      // The setting may be on for the user, the workspace or both; clear whichever is set.
      const where = config.inspect?.<boolean>("paused");
      if (!where || where.globalValue !== undefined) await config.update("paused", undefined, vscode.ConfigurationTarget.Global);
      if (where?.workspaceValue !== undefined) await config.update("paused", undefined, vscode.ConfigurationTarget.Workspace);
    }
    await this.context.globalState.update(UNTIL_KEY, undefined);
    await this.context.workspaceState.update(FILES_KEY, []);
    this.schedule();
    this.update();
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const until = this.state.until;
    if (until === undefined) return;
    // Timers over ~24 days overflow; an hour never does.
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.context.globalState.update(UNTIL_KEY, undefined).then(() => this.update());
    }, Math.max(0, until - Date.now()));
  }

  private publish(): void {
    void vscode.commands.executeCommand("setContext", "maintainable.paused", this.everywhere);
  }

  private update(): void {
    this.publish();
    this.changed.fire();
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.changed.dispose();
    for (const s of this.subs) s.dispose();
  }
}

function activeFile(): string | undefined {
  const doc = vscode.window.activeTextEditor?.document;
  return doc?.uri.scheme === "file" ? doc.uri.fsPath : undefined;
}
