// Messages between the extension and the dashboard webview.

import type { Snapshot } from "./history.ts";
import type { Range, Report } from "./report.ts";

export type RunStatus = { kind: "idle" } | { kind: "running"; message?: string } | { kind: "error"; message: string };

export type ToWebview =
  | { type: "report"; report: Report | undefined; status: RunStatus; history?: Snapshot[] }
  | { type: "status"; status: RunStatus }
  | { type: "focus"; id: string };

export type FromWebview =
  | { type: "ready" }
  | { type: "open"; path: string; range: Range }
  | { type: "analyze" }
  | { type: "export" }
  | { type: "copyPrompt"; path: string; id: string };
