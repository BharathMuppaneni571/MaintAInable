// Messages between the extension and the dashboard webview.

import type { Snapshot } from "./history.ts";
import type { HistoryPoint, Range, Report } from "./report.ts";

export type RunStatus = { kind: "idle" } | { kind: "running"; message?: string } | { kind: "error"; message: string };

export type ToWebview =
  | { type: "report"; report: Report | undefined; status: RunStatus; history?: Snapshot[]; sample?: boolean }
  | { type: "history"; id: string; points?: HistoryPoint[]; error?: string }
  | { type: "status"; status: RunStatus }
  | { type: "focus"; id: string };

export type FromWebview =
  | { type: "ready" }
  | { type: "open"; path: string; range: Range; select?: boolean }
  | { type: "analyze" }
  | { type: "export" }
  | { type: "copyPrompt"; path: string; id: string }
  | { type: "history"; id: string }
  | { type: "sample" }
  | { type: "tour" };
