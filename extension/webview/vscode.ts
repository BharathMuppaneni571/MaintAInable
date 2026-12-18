import type { FromWebview } from "../src/messages.ts";

interface VsCodeApi {
  postMessage(message: FromWebview): void;
  getState<T>(): T | undefined;
  setState<T>(state: T): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

export const vscode: VsCodeApi = acquireVsCodeApi();
