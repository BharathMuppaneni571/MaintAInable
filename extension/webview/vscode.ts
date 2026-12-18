import type { FromWebview } from "../src/messages.ts";

interface VsCodeApi {
  postMessage(message: FromWebview): void;
  getState<T>(): T | undefined;
  setState<T>(state: T): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

export const vscode: VsCodeApi = acquireVsCodeApi();

/** Merges `patch` into the page's saved state, keeping what other parts saved. */
export function saveState(patch: Record<string, unknown>): void {
  vscode.setState({ ...(vscode.getState<Record<string, unknown>>() ?? {}), ...patch });
}

/** Reads one value from the page's saved state. */
export function savedValue<T>(key: string): T | undefined {
  return vscode.getState<Record<string, T>>()?.[key];
}

/** True when the user asked for less motion, in the OS or in VS Code's own setting. */
export function reducedMotion(): boolean {
  if (typeof document !== "undefined" && document.body?.classList.contains("vscode-reduce-motion")) return true;
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}
