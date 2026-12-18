// Runs the `maintainable` binary and turns its output into a report.

import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { analyzeArgs, missingBinaryMessage, parseProgress } from "./model.ts";
import { SUPPORTED_SCHEMA, type FileReport, type HistoryPoint, type Report } from "./report.ts";

export class AnalyzerError extends Error {}

const exe = process.platform === "win32" ? "maintainable.exe" : "maintainable";

/** Where the analyzer binary is: the user's setting (trusted workspaces only), the bundled copy, a local build, then PATH. */
export function findBinary(context: vscode.ExtensionContext): string {
  const configured = vscode.workspace.getConfiguration("maintainable").get<string>("binaryPath", "").trim();
  if (configured && vscode.workspace.isTrusted) return configured;
  const candidates = [
    path.join(context.extensionPath, "bin", `${process.platform}-${process.arch}`, exe),
    path.join(context.extensionPath, "bin", exe),
    // Running from the repository during development.
    path.join(context.extensionPath, "..", "target", "release", exe),
    path.join(context.extensionPath, "..", "target", "debug", exe),
  ];
  return candidates.find((c) => fs.existsSync(c)) ?? exe;
}

interface RunOptions {
  binary: string;
  args: string[];
  cwd: string;
  token?: vscode.CancellationToken;
  onStderrLine?: (line: string) => void;
}

function run({ binary, args, cwd, token, onStderrLine }: RunOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    let child: cp.ChildProcess;
    try {
      child = cp.spawn(binary, args, { cwd, windowsHide: true });
    } catch (e) {
      reject(new AnalyzerError(`Couldn't start the analyzer: ${(e as Error).message}`));
      return;
    }
    const out: Buffer[] = [];
    let errText = "";
    let pending = "";
    child.stdout?.on("data", (d: Buffer) => out.push(d));
    child.stderr?.on("data", (d: Buffer) => {
      pending += d.toString("utf8");
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() ?? "";
      for (const line of lines) {
        if (onStderrLine && parseProgress(line)) onStderrLine(line);
        else if (line.trim()) errText += line + "\n";
      }
    });
    const sub = token?.onCancellationRequested(() => child.kill());
    child.on("error", (e: NodeJS.ErrnoException) => {
      sub?.dispose();
      reject(
        new AnalyzerError(
          e.code === "ENOENT" ? missingBinaryMessage(process.platform, process.arch) : `Couldn't start the analyzer: ${e.message}`,
        ),
      );
    });
    child.on("close", (code, signal) => {
      sub?.dispose();
      if (token?.isCancellationRequested) reject(new vscode.CancellationError());
      else if (code === 0) resolve(Buffer.concat(out).toString("utf8"));
      else reject(new AnalyzerError(errText.replace(/^error:\s*/m, "").trim() || `The analyzer stopped (${signal ?? `exit ${code}`}).`));
    });
  });
}

function checkSchema<T extends { schema?: number }>(value: T): T {
  if (value.schema !== undefined && value.schema !== SUPPORTED_SCHEMA) {
    throw new AnalyzerError("This analyzer version doesn't match the extension. Reinstall the extension.");
  }
  return value;
}

export async function analyzeProject(
  context: vscode.ExtensionContext,
  root: string,
  progress: vscode.Progress<{ message?: string; increment?: number }>,
  token: vscode.CancellationToken,
): Promise<Report> {
  const config = vscode.workspace.getConfiguration("maintainable");
  const cacheDir = path.join(context.globalStorageUri.fsPath, "cache", Buffer.from(root).toString("base64url").slice(-48));
  let lastPct = 0;
  const stdout = await run({
    binary: findBinary(context),
    args: analyzeArgs({
      root,
      compareTo: config.get<string>("compareTo", ""),
      historyDays: config.get<number>("historyDays", 90),
      cacheDir,
      preset: config.get<string>("preset", "fromConfig"),
    }),
    cwd: root,
    token,
    onStderrLine: (line) => {
      const p = parseProgress(line);
      if (!p) return;
      if (p.total) {
        const pct = Math.round((100 * (p.done ?? 0)) / p.total);
        progress.report({ message: p.message, increment: Math.max(0, pct - lastPct) * 0.8 });
        lastPct = pct;
      } else {
        progress.report({ message: p.message });
      }
    },
  });
  return checkSchema(JSON.parse(stdout) as Report);
}

/** Run the analyzer with any arguments and return what it printed. */
export function runAnalyzer(context: vscode.ExtensionContext, args: string[], cwd: string): Promise<string> {
  return run({ binary: findBinary(context), args, cwd });
}

/** Score one file against the last project report, so numbers match the dashboard. */
export async function analyzeFile(context: vscode.ExtensionContext, file: string, reportPath: string | undefined): Promise<FileReport> {
  const args = ["file", file, "--json", "-"];
  if (reportPath) args.push("--report", reportPath);
  const stdout = await run({ binary: findBinary(context), args, cwd: path.dirname(file) });
  return JSON.parse(stdout) as FileReport;
}

/** How one function's measures moved across the commits that changed its file, oldest first. */
export async function functionHistory(context: vscode.ExtensionContext, root: string, id: string): Promise<HistoryPoint[]> {
  const out = await runAnalyzer(context, ["history", "--id", id, "--points", "12", root], root);
  return (JSON.parse(out) as { points: HistoryPoint[] }).points;
}
