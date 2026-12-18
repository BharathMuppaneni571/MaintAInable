// Whether MaintAInable is paused, worked out from what's stored. Kept apart
// from VS Code so the rules can be tested on their own.

export interface PauseState {
  /** The `maintainable.paused` setting: paused until resumed. */
  setting: boolean;
  /** Epoch ms that a timed pause ends at, if one is running. */
  until?: number;
  /** Files paused one by one, as absolute paths. */
  files: readonly string[];
}

export const NOT_PAUSED: PauseState = { setting: false, files: [] };

/** True when nothing should run anywhere. */
export function pausedEverywhere(s: PauseState, now: number): boolean {
  return s.setting || (s.until !== undefined && s.until > now);
}

/** True when nothing should show for this file (or anywhere, when no file is given). */
export function isPaused(s: PauseState, now: number, file?: string): boolean {
  if (pausedEverywhere(s, now)) return true;
  return file !== undefined && s.files.some((f) => samePath(f, file));
}

/** Words for the status bar tooltip, or undefined when nothing is paused. */
export function pauseDescription(s: PauseState, now: number, clock: (ms: number) => string): string | undefined {
  if (s.setting) return "Paused until you resume it.";
  if (s.until !== undefined && s.until > now) return `Paused until ${clock(s.until)}.`;
  if (s.files.length) return `Paused for ${s.files.length === 1 ? "1 file" : `${s.files.length} files`}.`;
  return undefined;
}

/** Drop a timed pause that has run out, so it isn't stored forever. */
export function tidy(s: PauseState, now: number): PauseState {
  return s.until !== undefined && s.until <= now ? { ...s, until: undefined } : s;
}

function samePath(a: string, b: string): boolean {
  // Windows paths differ in case only by accident of how they were typed.
  return /^[a-zA-Z]:[\\/]/.test(a) ? a.toLowerCase() === b.toLowerCase() : a === b;
}
