// The bug hunt: a little creature crawls over the visible code, zig-zagging
// from one problem line to the next. Each line stays plain until the creature
// reaches it, sniffs for a moment, and the line pops up in its color.
// Pure, so the path and the timing can be tested without VS Code.

export type Phase = "hidden" | "pop" | "lift" | "settled";

/** Milliseconds per frame. */
export const FRAME_MS = 30;
/** Frames a found line stays popped up, then lifting back down. */
export const POP_FRAMES = 5;
export const LIFT_FRAMES = 6;
/** Frames the creature stops on a problem line, sniffing. */
export const SNIFF_FRAMES = 7;

/** A point on the editor: `y` in lines (fractional), `x` in character widths. */
export interface Point {
  y: number;
  x: number;
}

/** Where the creature is on one frame. */
export interface Pose {
  line: number;
  /** How far down into `line` it is: 0, 0.25, 0.5 or 0.75. */
  frac: number;
  x: number;
  /** Which way it faces, in degrees clockwise from up, in steps of 15. */
  deg: number;
}

export interface Plan {
  poses: Pose[];
  /** Frame on which the creature reaches each target line. */
  arrivals: Map<number, number>;
}

/** Where a line is, `elapsed` frames after it was found; never found means hidden. */
export function phaseAfter(elapsed: number | undefined): Phase {
  if (elapsed === undefined || elapsed < 0) return "hidden";
  if (elapsed < POP_FRAMES) return "pop";
  if (elapsed < POP_FRAMES + LIFT_FRAMES) return "lift";
  return "settled";
}

/**
 * Whether to skip motion. VS Code's `workbench.reduceMotion` is "on", "off"
 * or "auto" (follow the operating system). Extensions can't read the OS
 * setting, so "auto" counts as reduced when the editor is set up for a
 * screen reader, the closest signal that is available.
 */
export function motionReduced(reduceMotion: unknown, accessibilitySupport: unknown): boolean {
  if (reduceMotion === "on") return true;
  if (reduceMotion === "off") return false;
  return accessibilitySupport === "on";
}

// A line is about twice as tall as a character is wide; this keeps headings and speeds even.
const LINE_ASPECT = 2;

function pose(y: number, x: number, deg: number): Pose {
  const quarter = Math.round(y * 4) / 4;
  const line = Math.floor(quarter);
  return { line, frac: quarter - line, x: Math.max(0, Math.round(x * 2) / 2), deg: (((Math.round(deg / 15) * 15) % 360) + 360) % 360 };
}

function heading(a: Point, b: Point, fallback: number): number {
  const dy = (b.y - a.y) * LINE_ASPECT;
  const dx = b.x - a.x;
  return dy === 0 && dx === 0 ? fallback : (Math.atan2(dy, dx) * 180) / Math.PI + 90;
}

/**
 * The creature's path over lines `from`..`to`: in from the top, to each
 * target in turn with a zig-zag between, a sniff on each, then off the bottom.
 * Moving takes about `ms`, plus the sniffs.
 */
export function planCrawl(from: number, to: number, targets: Point[], ms: number): Plan {
  const stops = [...targets].sort((a, b) => a.y - b.y);
  const last = stops.length ? stops[stops.length - 1].x : 8;
  const pts: Point[] = [{ y: from - 1.5, x: 2 }, ...stops, { y: to + 1.5, x: last + 20 }];
  const dist = (a: Point, b: Point) => Math.hypot((b.y - a.y) * LINE_ASPECT, b.x - a.x);
  const lengths = pts.slice(1).map((b, i) => dist(pts[i], b));
  const total = lengths.reduce((s, l) => s + l, 0) || 1;
  const moving = Math.max(Math.round(ms / FRAME_MS), 3 * lengths.length);
  const poses: Pose[] = [];
  const arrivals = new Map<number, number>();
  let deg = 180;
  let prev = pts[0];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const n = Math.max(3, Math.round((moving * lengths[i - 1]) / total));
    // Zig-zag sideways on long runs, back to the straight line at each end.
    const sway = Math.min(5, Math.abs(b.y - a.y) / 3) * (i % 2 ? 1 : -1);
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      const p = { y: a.y + (b.y - a.y) * t, x: a.x + (b.x - a.x) * t + Math.sin(t * Math.PI * 2) * sway };
      deg = heading(prev, p, deg);
      poses.push(pose(p.y, p.x, deg));
      prev = p;
    }
    if (i < pts.length - 1) {
      arrivals.set(Math.round(b.y), poses.length);
      for (let s = 0; s < SNIFF_FRAMES; s++) poses.push(pose(b.y, b.x, deg + (s % 2 ? 15 : -15)));
    }
  }
  return { poses, arrivals };
}
