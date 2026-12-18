// Optional layers over the editor: a small score chip after each function's
// first line, IntelliJ-style problem lines (a tint and the message after the
// code), and Focus mode, which dims every line that isn't part of a problem.

import * as vscode from "vscode";
import { keptLines } from "./focus.ts";
import { relativePath } from "./model.ts";
import { type Loudness, inlineMessage, loudnessOf } from "./findings.ts";
import { type Problems, SOURCE } from "./problems.ts";
import { FRAME_MS, LIFT_FRAMES, POP_FRAMES, type Pose, motionReduced, phaseAfter, planCrawl } from "./crawl.ts";
import type { Band } from "./report.ts";
import type { Store } from "./store.ts";

export type ChipMode = "all" | "risky" | "off";

const CHIP_COLORS: Record<Band, vscode.ThemeColor | string> = {
  cool: new vscode.ThemeColor("editorCodeLens.foreground"),
  warm: "#D9A21B",
  hot: "#F07B24",
  critical: "#E5484D",
};

/** The file's path in the report, or undefined when it isn't in it or MaintAInable is paused for it. */
function relOf(store: Store, ed: vscode.TextEditor): string | undefined {
  if (!store.root || ed.document.uri.scheme !== "file" || store.isPaused(ed.document.uri.fsPath)) return undefined;
  return relativePath(store.root, ed.document.uri.fsPath);
}

export class ScoreChips implements vscode.Disposable {
  private readonly types: Record<Band, vscode.TextEditorDecorationType>;
  private readonly subs: vscode.Disposable[] = [];
  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
    const make = (band: Band) =>
      vscode.window.createTextEditorDecorationType({
        after: { color: CHIP_COLORS[band], margin: "0 0 0 1.5em", fontStyle: "normal", fontWeight: band === "cool" ? "normal" : "600" },
        rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
      });
    this.types = { cool: make("cool"), warm: make("warm"), hot: make("hot"), critical: make("critical") };
    this.subs.push(
      store.onDidChange(() => this.refreshAll()),
      vscode.window.onDidChangeVisibleTextEditors(() => this.refreshAll()),
      vscode.workspace.onDidChangeTextDocument((e) => {
        // Line numbers shift while typing, so chips hide until the next
        // analysis. Undoing back to the saved text brings them straight back.
        for (const ed of vscode.window.visibleTextEditors) if (ed.document === e.document && e.contentChanges.length) this.refresh(ed);
      }),
      vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration("maintainable.scoreChips") && this.refreshAll()),
    );
  }

  refreshAll(): void {
    for (const ed of vscode.window.visibleTextEditors) this.refresh(ed);
  }

  private clear(ed: vscode.TextEditor): void {
    for (const t of Object.values(this.types)) ed.setDecorations(t, []);
  }

  private refresh(ed: vscode.TextEditor): void {
    const mode = vscode.workspace.getConfiguration("maintainable").get<ChipMode>("scoreChips", "all");
    const rel = relOf(this.store, ed);
    const file = rel === undefined ? undefined : this.store.index?.files.get(rel);
    if (mode === "off" || !file || ed.document.isDirty) return this.clear(ed);
    const byBand: Record<Band, vscode.DecorationOptions[]> = { cool: [], warm: [], hot: [], critical: [] };
    const max = ed.document.lineCount - 1;
    const used = new Set<number>();
    for (const fn of file.functions) {
      const line = fn.range.startLine;
      if (fn.qualifiedName === "(top level)" || line > max || used.has(line)) continue;
      if (mode === "risky" && fn.band === "cool") continue;
      used.add(line);
      const end = ed.document.lineAt(line).range.end;
      byBand[fn.band].push({
        range: new vscode.Range(end, end),
        renderOptions: { after: { contentText: `● ${fn.risk}` } },
        hoverMessage: `MaintAInable risk ${fn.risk} of 100 (${fn.band})`,
      });
    }
    for (const band of ["cool", "warm", "hot", "critical"] as const) ed.setDecorations(this.types[band], byBand[band]);
  }

  dispose(): void {
    for (const t of Object.values(this.types)) t.dispose();
    for (const s of this.subs) s.dispose();
  }
}

export type HighlightMode = "full" | "message" | "off";
export type Crawler = "ladybug" | "spider" | "blob" | "mix" | "off";
const CREATURES = ["ladybug", "spider", "blob"] as const;

// Colors for the pop and lift while a found line rises and settles. The
// settled state uses the theme colors, so customizations still win. Only
// options VS Code supports are used: a stronger tint and a thin outline.
const PALETTE: Record<Loudness, { rgb: string; dark: number; light: number }> = {
  refactor: { rgb: "229,72,77", dark: 0.28, light: 0.3 },
  review: { rgb: "217,162,27", dark: 0.22, light: 0.35 },
  note: { rgb: "55,148,255", dark: 0.125, light: 0.16 },
  spot: { rgb: "217,162,27", dark: 0.11, light: 0.16 },
};
const LOUDNESS = ["refactor", "review", "note", "spot"] as const;
/** How long a hunt takes when a file opens, and after scrolling to lines not checked yet. */
const OPEN_MS = 2000;
const SCROLL_MS = 1000;
type Types = Record<Loudness, vscode.TextEditorDecorationType>;
type Texts = Record<Exclude<Loudness, "spot">, vscode.DecorationOptions[]>;

interface RiseTypes {
  pop: Types;
  lift: Types;
}

function makeRiseTypes(light: boolean): RiseTypes {
  const make = (o: vscode.DecorationRenderOptions) => vscode.window.createTextEditorDecorationType(o);
  const bg = (loud: Loudness, scale: number) => {
    const p = PALETTE[loud];
    return `rgba(${p.rgb},${Math.min(1, (light ? p.light : p.dark) * scale).toFixed(3)})`;
  };
  const per = (fn: (loud: Loudness) => vscode.DecorationRenderOptions): Types =>
    ({ refactor: make(fn("refactor")), review: make(fn("review")), note: make(fn("note")), spot: make(fn("spot")) });
  return {
    pop: per((loud) => ({
      isWholeLine: true,
      backgroundColor: bg(loud, 2.4),
      border: `1px solid rgba(${PALETTE[loud].rgb},0.6)`,
      borderRadius: "3px",
    })),
    lift: per((loud) => ({
      isWholeLine: true,
      backgroundColor: bg(loud, 1.6),
      borderRadius: "2px",
    })),
  };
}

/** Mark every line found already, so it shows without a hunt. */
function showAll(state: FileState): void {
  for (const loud of LOUDNESS) for (const r of state.tints[loud]) if (!state.found.has(r.start.line)) state.found.set(r.start.line, -Infinity);
}

/**
 * MaintAInable's own diagnostics on a document, one per line, loudest first:
 * a tint for each line, and the message to write after the code.
 */
function problemLines(doc: vscode.TextDocument): { tints: Record<Loudness, vscode.Range[]>; texts: Texts } {
  const tints: Record<Loudness, vscode.Range[]> = { refactor: [], review: [], note: [], spot: [] };
  const texts: Texts = { refactor: [], review: [], note: [] };
  const used = new Set<number>();
  const max = doc.lineCount - 1;
  const rank = (d: vscode.Diagnostic) => (d.severity === vscode.DiagnosticSeverity.Hint ? 9 : d.severity);
  const ours = vscode.languages.getDiagnostics(doc.uri).filter((d) => d.source === SOURCE).sort((a, b) => rank(a) - rank(b));
  for (const d of ours) {
    const line = d.range.start.line;
    if (line > max || used.has(line)) continue;
    used.add(line);
    const whole = new vscode.Range(line, 0, line, 0);
    if (d.severity === vscode.DiagnosticSeverity.Hint) {
      tints.spot.push(whole);
      continue;
    }
    const code = typeof d.code === "object" ? String(d.code.value) : String(d.code ?? "");
    const loud = loudnessOf(code, d.severity === vscode.DiagnosticSeverity.Warning);
    const end = doc.lineAt(line).range.end;
    tints[loud].push(whole);
    texts[loud].push({ range: new vscode.Range(end, end), renderOptions: { after: { contentText: `■ ${inlineMessage(code, d.message)}` } } });
  }
  return { tints, texts };
}

/** What one open file shows: its problem lines, and when each was found. */
interface FileState {
  sig: string;
  tints: Record<Loudness, vscode.Range[]>;
  texts: Texts;
  /** Line to the time it was found; -Infinity for lines shown without a hunt. */
  found: Map<number, number>;
}

/**
 * IntelliJ-style problem lines: a tinted background by severity, and what's
 * wrong written after the code. Reads MaintAInable's own diagnostics, so it
 * shows exactly what the Problems panel lists. Colors are theme-overridable.
 * A little creature hunts for them: each line stays plain until it's found.
 */
export class ProblemHighlights implements vscode.Disposable {
  /** Line tints, and end-of-line text, kept apart so either can be shown alone. */
  private readonly tints: Types;
  private readonly texts: Record<Exclude<Loudness, "spot">, vscode.TextEditorDecorationType>;
  private readonly creature = vscode.window.createTextEditorDecorationType({});
  private readonly subs: vscode.Disposable[] = [];
  private readonly rise = new Map<boolean, RiseTypes>();
  private readonly files = new Map<string, FileState>();
  /** Files whose hunt already played this session. It plays once per file, never again on save, edit or tab switch. */
  private readonly hunted = new Set<string>();
  private readonly hunts = new Map<vscode.TextEditor, ReturnType<typeof setInterval>>();
  private readonly scrollWaits = new Map<vscode.TextEditor, ReturnType<typeof setTimeout>>();
  private readonly media: vscode.Uri;

  constructor(extensionUri: vscode.Uri) {
    this.media = vscode.Uri.joinPath(extensionUri, "media", "crawlers");
    const color = (id: string) => new vscode.ThemeColor(`maintainable.${id}`);
    const tint = (loud: Loudness) => vscode.window.createTextEditorDecorationType({ isWholeLine: true, backgroundColor: color(`${loud}Background`) });
    const text = (loud: Loudness) =>
      vscode.window.createTextEditorDecorationType({
        after: { color: color(`${loud}Foreground`), margin: "0 0 0 2em", fontStyle: "italic" },
        rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
      });
    this.tints = { refactor: tint("refactor"), review: tint("review"), note: tint("note"), spot: tint("spot") };
    this.texts = { refactor: text("refactor"), review: text("review"), note: text("note") };
    this.subs.push(
      vscode.languages.onDidChangeDiagnostics(() => this.refreshAll()),
      vscode.window.onDidChangeVisibleTextEditors((eds) => {
        // An editor that left the screen stops its hunt. Its file keeps what
        // was found, so coming back to the tab shows the lines at once.
        for (const ed of [...this.hunts.keys()]) if (!eds.includes(ed)) this.stopHunt(ed);
        this.refreshAll();
      }),
      vscode.window.onDidChangeTextEditorVisibleRanges((e) => this.scrolled(e.textEditor)),
      vscode.workspace.onDidChangeTextDocument((e) => {
        // Line numbers shift while typing, so the lines hide until the next
        // analysis. Undoing back to the saved text shows them again at once.
        if (!e.contentChanges.length) return;
        for (const ed of vscode.window.visibleTextEditors) if (ed.document === e.document) this.refresh(ed);
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("maintainable.highlightProblems") || e.affectsConfiguration("maintainable.crawler")) {
          // A new creature or mode is worth one more look.
          this.files.clear();
          this.hunted.clear();
          this.refreshAll();
        }
      }),
    );
    this.refreshAll();
  }

  refreshAll(): void {
    for (const ed of vscode.window.visibleTextEditors) this.refresh(ed);
  }

  private get mode(): HighlightMode {
    return vscode.workspace.getConfiguration("maintainable").get<HighlightMode>("highlightProblems", "full");
  }

  /** The creature to send, or undefined when lines should simply appear. */
  private pickCreature(): (typeof CREATURES)[number] | undefined {
    const choice = vscode.workspace.getConfiguration("maintainable").get<Crawler>("crawler", "ladybug");
    if (choice === "off" || this.mode !== "full") return undefined;
    if (motionReduced(vscode.workspace.getConfiguration("workbench").get("reduceMotion"), vscode.workspace.getConfiguration("editor").get("accessibilitySupport"))) return undefined;
    return choice === "mix" ? CREATURES[Math.floor(Math.random() * CREATURES.length)] : choice;
  }

  private riseTypes(): RiseTypes {
    const kind = vscode.window.activeColorTheme.kind;
    const light = kind === vscode.ColorThemeKind.Light || kind === vscode.ColorThemeKind.HighContrastLight;
    let made = this.rise.get(light);
    if (!made) this.rise.set(light, (made = makeRiseTypes(light)));
    return made;
  }

  /** Hide the lines without forgetting them, so they come back as they were. */
  private clear(ed: vscode.TextEditor): void {
    this.stopHunt(ed);
    for (const t of [...Object.values(this.tints), ...Object.values(this.texts)]) ed.setDecorations(t, []);
  }

  private stopHunt(ed: vscode.TextEditor): void {
    const timer = this.hunts.get(ed);
    if (timer === undefined) return;
    clearInterval(timer);
    this.hunts.delete(ed);
    ed.setDecorations(this.creature, []);
    for (const types of this.rise.values()) for (const t of [...Object.values(types.pop), ...Object.values(types.lift)]) ed.setDecorations(t, []);
  }

  /** The visible lines, or around the cursor while a tab that just opened hasn't reported them. */
  private span(ed: vscode.TextEditor): { from: number; to: number } {
    const last = ed.document.lineCount - 1;
    const vis = ed.visibleRanges;
    const from = vis.length ? vis[0].start.line : 0;
    const to = vis.length ? vis[vis.length - 1].end.line : 0;
    if (to - from < 5) {
      const at = ed.selection.active.line;
      return { from: Math.max(0, at - 25), to: Math.min(last, at + 25) };
    }
    return { from, to: Math.min(to, last) };
  }

  private refresh(ed: vscode.TextEditor): void {
    const mode = this.mode;
    const key = ed.document.uri.toString();
    if (mode === "off" || ed.document.isDirty) return this.hide(ed);
    const { tints, texts } = problemLines(ed.document);
    const sig = JSON.stringify([mode, tints, texts]);
    if (this.files.get(key)?.sig === sig) return this.render(ed);
    this.stopHunt(ed);
    const state: FileState = { sig, tints, texts, found: new Map() };
    this.files.set(key, state);
    // The hunt plays the first time a file shows problems this session.
    // After a save or a new analysis the lines simply update in place.
    const huntNow = !this.hunted.has(key) && this.pickCreature() !== undefined && LOUDNESS.some((l) => tints[l].length);
    if (!huntNow) showAll(state);
    this.render(ed);
    if (!huntNow) return;
    this.hunted.add(key);
    this.hunt(ed, OPEN_MS);
  }

  /** Hide the lines while the text is being edited. An edit during the hunt ends it. */
  private hide(ed: vscode.TextEditor): void {
    const state = this.files.get(ed.document.uri.toString());
    // Whatever the hunt hadn't reached yet shows plainly when the lines come back.
    if (state && this.hunts.has(ed)) showAll(state);
    this.clear(ed);
  }

  /** After scrolling settles, hunt the lines that came into view and haven't been checked. */
  private scrolled(ed: vscode.TextEditor): void {
    clearTimeout(this.scrollWaits.get(ed));
    this.scrollWaits.set(ed, setTimeout(() => {
      this.scrollWaits.delete(ed);
      if (!this.hunts.has(ed)) this.hunt(ed, SCROLL_MS);
    }, 250));
  }

  private hunt(ed: vscode.TextEditor, ms: number): void {
    const state = this.files.get(ed.document.uri.toString());
    const kind = this.pickCreature();
    if (!state || !kind || this.hunts.has(ed)) return;
    const { from, to } = this.span(ed);
    const inView = (line: number) => line >= from && line <= to;
    const unfound = (loud: Loudness) => state.tints[loud].map((r) => r.start.line).filter((l) => inView(l) && !state.found.has(l));
    const targets = (["refactor", "review", "note"] as const).flatMap(unfound);
    const spots = unfound("spot");
    // Scrolled onto nothing new: no need to send the creature.
    if (!targets.length && (ms !== OPEN_MS || !spots.length)) {
      for (const l of spots) state.found.set(l, -Infinity);
      return this.render(ed);
    }
    const tabSize = typeof ed.options.tabSize === "number" ? ed.options.tabSize : 4;
    const indent = (line: number) => {
      const lead = /^\s*/.exec(ed.document.lineAt(line).text)![0];
      return [...lead].reduce((w, c) => w + (c === "\t" ? tabSize : 1), 0);
    };
    const plan = planCrawl(from, to, targets.map((l) => ({ y: l, x: indent(l) + 1 })), ms);
    const icon = vscode.Uri.joinPath(this.media, `${kind}.svg`);
    const last = ed.document.lineCount - 1;
    const arrivals = new Map<number, number[]>();
    for (const [line, at] of plan.arrivals) arrivals.set(at, [...(arrivals.get(at) ?? []), line]);
    let frame = 0;
    const tick = () => {
      const now = Date.now();
      const p = plan.poses[frame];
      if (p) {
        for (const line of arrivals.get(frame) ?? []) state.found.set(line, now);
        // Lines that add complexity are found as the creature passes over them.
        for (const l of spots) if (l <= p.line && !state.found.has(l)) state.found.set(l, now);
        const onScreen = p.line >= Math.max(0, from - 1) && p.line <= Math.min(last, to + 1);
        ed.setDecorations(this.creature, onScreen ? [this.creatureAt(p, icon)] : []);
      } else {
        ed.setDecorations(this.creature, []);
        for (const l of [...targets, ...spots]) if (!state.found.has(l)) state.found.set(l, now);
      }
      this.render(ed);
      frame++;
      const rising = [...state.found.values()].some((t) => now - t < (POP_FRAMES + LIFT_FRAMES) * FRAME_MS);
      if (!p && !rising) {
        this.stopHunt(ed);
        this.render(ed);
        // Scrolled during the hunt: check what came into view.
        this.scrolled(ed);
      }
    };
    this.hunts.set(ed, setInterval(tick, FRAME_MS));
    tick();
  }

  private creatureAt(p: Pose, icon: vscode.Uri): vscode.DecorationOptions {
    // Drawn on top of the line, out of the text flow, so the code never moves.
    const dy = (p.frac * 1.4 - 0.25).toFixed(2);
    return {
      range: new vscode.Range(p.line, 0, p.line, 0),
      renderOptions: {
        before: {
          contentIconPath: icon,
          width: "1.5em",
          height: "1.5em",
          margin: `0 0 0 ${p.x}ch`,
          textDecoration: `none; position: absolute; z-index: 20; pointer-events: none; transform: translateY(${dy}em) rotate(${p.deg}deg)`,
        },
      },
    };
  }

  /** Draw each problem line as it is now: hidden, rising after it was found, or settled. */
  private render(ed: vscode.TextEditor): void {
    const state = this.files.get(ed.document.uri.toString());
    if (!state) return;
    const mode = this.mode;
    const now = Date.now();
    const phase = (r: vscode.Range) => {
      const t = state.found.get(r.start.line);
      return phaseAfter(t === undefined ? undefined : t === -Infinity ? Infinity : Math.floor((now - t) / FRAME_MS));
    };
    const rise = this.riseTypes();
    for (const loud of LOUDNESS) {
      const lines = state.tints[loud];
      ed.setDecorations(this.tints[loud], mode === "full" ? lines.filter((r) => phase(r) === "settled") : []);
      if (!this.hunts.has(ed)) continue;
      ed.setDecorations(rise.pop[loud], lines.filter((r) => phase(r) === "pop"));
      ed.setDecorations(rise.lift[loud], lines.filter((r) => phase(r) === "lift"));
    }
    // The message appears as its line lifts back down; "message" mode shows it at once.
    for (const loud of ["refactor", "review", "note"] as const) {
      ed.setDecorations(this.texts[loud], mode === "message" ? state.texts[loud] : state.texts[loud].filter((o) => ["lift", "settled"].includes(phase(o.range))));
    }
  }

  dispose(): void {
    for (const timer of this.hunts.values()) clearInterval(timer);
    for (const timer of this.scrollWaits.values()) clearTimeout(timer);
    for (const types of this.rise.values()) for (const t of [...Object.values(types.pop), ...Object.values(types.lift)]) t.dispose();
    for (const t of [...Object.values(this.tints), ...Object.values(this.texts), this.creature]) t.dispose();
    for (const s of this.subs) s.dispose();
  }
}

/** Dims every line that isn't a flagged function's first line or a line adding to its complexity. */
export class FocusMode implements vscode.Disposable {
  private readonly dim = vscode.window.createTextEditorDecorationType({ opacity: "0.35", isWholeLine: true });
  private readonly subs: vscode.Disposable[] = [];
  private readonly store: Store;
  private readonly problems: Problems;
  on = false;

  constructor(store: Store, problems: Problems) {
    this.store = store;
    this.problems = problems;
    this.subs.push(
      store.onDidChange(() => this.refreshAll()),
      vscode.window.onDidChangeVisibleTextEditors(() => this.refreshAll()),
    );
  }

  /** Turn focus on or off. Resolves with how many lines stay bright in the active editor. */
  toggle(): number {
    this.on = !this.on;
    void vscode.commands.executeCommand("setContext", "maintainable.focus", this.on);
    const kept = this.refreshAll();
    if (this.on && kept === 0) void vscode.window.showInformationMessage("MaintAInable: nothing to focus on in this file. Every function is within the limits.");
    return kept;
  }

  private refreshAll(): number {
    let activeKept = 0;
    for (const ed of vscode.window.visibleTextEditors) {
      const kept = this.refresh(ed);
      if (ed === vscode.window.activeTextEditor) activeKept = kept;
    }
    return activeKept;
  }

  private refresh(ed: vscode.TextEditor): number {
    const rel = relOf(this.store, ed);
    if (!this.on || rel === undefined) {
      ed.setDecorations(this.dim, []);
      return 0;
    }
    const keep = keptLines(this.problems.inFile(rel));
    if (keep.size === 0) {
      ed.setDecorations(this.dim, []);
      return 0;
    }
    const ranges: vscode.Range[] = [];
    let start = -1;
    const last = ed.document.lineCount;
    for (let line = 0; line <= last; line++) {
      const dimmed = line < last && !keep.has(line);
      if (dimmed && start < 0) start = line;
      if (!dimmed && start >= 0) {
        ranges.push(new vscode.Range(start, 0, line - 1, 0));
        start = -1;
      }
    }
    ed.setDecorations(this.dim, ranges);
    return keep.size;
  }

  dispose(): void {
    this.dim.dispose();
    for (const s of this.subs) s.dispose();
  }
}
