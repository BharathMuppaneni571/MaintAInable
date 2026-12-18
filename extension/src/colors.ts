import * as vscode from "vscode";
import type { Band, Verdict } from "./report.ts";

export const bandColor: Record<Band, string> = {
  cool: "charts.blue",
  warm: "charts.yellow",
  hot: "charts.orange",
  critical: "charts.red",
};

export function bandIcon(band: Band, id = "circle-filled"): vscode.ThemeIcon {
  return new vscode.ThemeIcon(id, new vscode.ThemeColor(bandColor[band]));
}

export function verdictIcon(v: Verdict): vscode.ThemeIcon {
  if (v === "refactor") return new vscode.ThemeIcon("error", new vscode.ThemeColor("charts.red"));
  if (v === "review") return new vscode.ThemeIcon("warning", new vscode.ThemeColor("charts.yellow"));
  return new vscode.ThemeIcon("pass", new vscode.ThemeColor("charts.green"));
}

/** Codicon for CodeLens titles. */
export function verdictCodicon(v: Verdict): string {
  return v === "refactor" ? "$(error)" : v === "review" ? "$(warning)" : "$(pass)";
}
