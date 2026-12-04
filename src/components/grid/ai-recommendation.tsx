import {
  buildDeterministicGridInterpretation,
  type GridInterpretationEvidence,
} from "@/services/grid-interpretation";

interface MixEntry {
  label: string;
  pct: number;
  color: string;
}

export function AIRecommendationPanel({
  mix,
  interpretationEvidence,
}: {
  mix?: MixEntry[];
  interpretationEvidence?: GridInterpretationEvidence;
}) {
  const defaults: MixEntry[] = [
    { label: "Solar", pct: 32, color: "oklch(0.85 0.21 145)" },
    { label: "Wind", pct: 24, color: "oklch(0.82 0.14 200)" },
    { label: "Battery", pct: 14, color: "oklch(0.72 0.18 245)" },
    { label: "Gas", pct: 18, color: "oklch(0.82 0.17 75)" },
    { label: "Coal", pct: 12, color: "oklch(0.55 0.04 260)" },
  ];
  const data = mix ?? defaults;
  const interpretation = interpretationEvidence
    ? buildDeterministicGridInterpretation(interpretationEvidence)
    : undefined;

  return (
    <div className="panel panel-glow p-5">
      <div className="flex items-center justify-between mb-4">
        <div>
          <div className="hud-label">Illustrative model response mix</div>
          <div className="text-base font-display">Modelled energy mix for this scenario</div>
        </div>
        <span className="text-[10px] font-mono px-2 py-1 rounded border border-[oklch(0.85_0.21_145/0.4)] text-[oklch(0.85_0.21_145)]">
          ILLUSTRATIVE · NOT CALIBRATED
        </span>
      </div>

      {/* Stacked bar */}
      <div className="flex h-3 rounded-full overflow-hidden mb-3 border border-[oklch(0.72_0.18_245/0.2)]">
        {data.map((d) => (
          <div
            key={d.label}
            style={{ width: `${d.pct}%`, background: d.color }}
            className="h-full"
          />
        ))}
      </div>
      <div className="grid grid-cols-5 gap-2 mb-5">
        {data.map((d) => (
          <div key={d.label} className="text-[10px] font-mono">
            <div className="flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full" style={{ background: d.color }} />
              <span className="text-muted-foreground">{d.label.toUpperCase()}</span>
            </div>
            <div className="text-sm font-display tabular-nums mt-0.5">{d.pct}%</div>
          </div>
        ))}
      </div>

      <p className="mt-3 text-xs text-muted-foreground">
        Scenario mix illustration only; cost, emissions and reliability outcomes are not calculated
        here. No dispatch command is issued or validated.
      </p>
      {interpretation && (
        <section
          className="mt-5 border-t border-border/60 pt-4"
          aria-label="Evidence-grounded scenario interpretation"
        >
          <div className="hud-label mb-2">Evidence-grounded scenario interpretation</div>
          <p className="mb-3 text-xs text-muted-foreground">
            Deterministic interpretation · no external AI request
          </p>
          <div className="whitespace-pre-wrap text-sm leading-relaxed text-foreground/90">
            {interpretation.content}
          </div>
          <p className="mt-3 text-xs text-muted-foreground">
            Sources: {interpretation.sources.join("; ")}
          </p>
        </section>
      )}
    </div>
  );
}
