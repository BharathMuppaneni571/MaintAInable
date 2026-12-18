import type { Band, Verdict } from "../../src/report.ts";

export function RiskBadge({ risk, band }: { risk: number; band: Band }) {
  return (
    <span class={`risk risk-${band}`} title={`Risk ${risk} of 100`}>
      {risk}
    </span>
  );
}

const VERDICT_LABEL: Record<Verdict, string> = { refactor: "Refactor", review: "Review", pass: "Pass" };

export function VerdictPill({ verdict }: { verdict: Verdict }) {
  return (
    <span class={`pill pill-${verdict}`}>
      <VerdictGlyph verdict={verdict} />
      {VERDICT_LABEL[verdict]}
    </span>
  );
}

export function VerdictGlyph({ verdict }: { verdict: Verdict }) {
  if (verdict === "pass")
    return (
      <svg class="glyph" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    );
  if (verdict === "review")
    return (
      <svg class="glyph" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M8 4v5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
        <circle cx="8" cy="12" r="1.1" fill="currentColor" />
      </svg>
    );
  return (
    <svg class="glyph" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
    </svg>
  );
}

export function Location({ path, line }: { path: string; line: number }) {
  const slash = path.lastIndexOf("/");
  return (
    <span class="loc" title={`${path}:${line + 1}`}>
      {slash >= 0 && <span class="loc-dir">{path.slice(0, slash + 1)}</span>}
      <span class="loc-file">{path.slice(slash + 1)}</span>
      <span class="loc-line">:{line + 1}</span>
    </span>
  );
}

export function Button({ children, onClick, kind = "secondary", title }: { children: preact.ComponentChildren; onClick: () => void; kind?: "primary" | "secondary" | "ghost"; title?: string }) {
  return (
    <button class={`btn btn-${kind}`} onClick={onClick} title={title}>
      {children}
    </button>
  );
}

/**
 * Arrow keys for a tablist, as the ARIA pattern has it: Left and Right move to
 * the next tab and select it, Home and End jump to the ends.
 */
export function onTablistKey(e: KeyboardEvent) {
  const tabs = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>("[role=tab]")];
  const at = tabs.indexOf(document.activeElement as HTMLButtonElement);
  const i = at >= 0 ? at : tabs.findIndex((t) => t.getAttribute("aria-selected") === "true");
  const n = tabs.length;
  const to = e.key === "ArrowRight" ? (i + 1) % n : e.key === "ArrowLeft" ? (i - 1 + n) % n : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : -1;
  if (to < 0 || n === 0) return;
  e.preventDefault();
  tabs[to].focus();
  tabs[to].click();
}
