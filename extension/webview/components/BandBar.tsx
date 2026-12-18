import type { Band, Report } from "../../src/report.ts";

const BANDS: { band: Band; label: string; range: string }[] = [
  { band: "cool", label: "Cool", range: "0–29" },
  { band: "warm", label: "Warm", range: "30–59" },
  { band: "hot", label: "Hot", range: "60–79" },
  { band: "critical", label: "Critical", range: "80–100" },
];

/** How functions spread across risk bands. Each segment also filters the map and table. */
export function BandBar({ report, selected, onToggle }: { report: Report; selected: ReadonlySet<Band>; onToggle: (b: Band) => void }) {
  const counts = report.summary.bands;
  const total = BANDS.reduce((n, b) => n + counts[b.band], 0) || 1;
  const filtering = selected.size < BANDS.length;
  return (
    <section class="bandbar" aria-label="Functions by risk">
      <div class="bandbar-track">
        {BANDS.map(({ band }) =>
          counts[band] ? (
            <span
              key={band}
              class={`bandbar-seg seg-${band} ${filtering && !selected.has(band) ? "dim" : ""}`}
              style={{ flexGrow: counts[band] / total }}
            />
          ) : null,
        )}
      </div>
      <div class="bandbar-legend">
        {BANDS.map(({ band, label, range }) => (
          <button
            key={band}
            class={`legend ${filtering && !selected.has(band) ? "dim" : ""}`}
            aria-pressed={filtering && selected.has(band)}
            onClick={() => onToggle(band)}
            title={`Risk ${range}. Click to show only these.`}
          >
            <span class={`dot dot-${band}`} />
            <span class="legend-label">{label}</span>
            <span class="legend-count">{counts[band]}</span>
            <span class="legend-pct">{Math.round((100 * counts[band]) / total)}%</span>
          </button>
        ))}
      </div>
    </section>
  );
}
