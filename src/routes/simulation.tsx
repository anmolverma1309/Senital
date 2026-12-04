import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { IndiaMap } from "@/components/grid/india-map";
import { AIRecommendationPanel } from "@/components/grid/ai-recommendation";
import { ReasoningChain, type ReasoningStep } from "@/components/grid/reasoning-chain";
import {
  useGridOptimizerResult,
  useMonteCarloResult,
  useNationalGridSnapshot,
} from "@/hooks/use-grid-backend";
import { STATES } from "@/lib/grid-data";
import { CrisisDecisionCenter } from "@/components/grid/crisis-decision-center";
import {
  aggregateCrisisDecisionBase,
  applyGuidedScenario,
  calculateCrisisDecisionBalance,
  GUIDED_SCENARIO_CONTROLS,
} from "@/services/crisis-decision-balance";

type Knob = {
  id: string;
  label: string;
  unit: string;
  hint: string;
};

const KNOBS: Knob[] = [
  { id: "heat", label: "Heatwave Severity", unit: "°C above norm", hint: "Drives AC demand" },
  { id: "surge", label: "Demand Surge", unit: "%", hint: "Industrial + residential" },
  { id: "wind", label: "Wind Failure", unit: "%", hint: "Generation derating" },
  { id: "solar", label: "Solar Failure", unit: "%", hint: "Cloud / dust event" },
  { id: "batt", label: "Battery Capacity", unit: "% online", hint: "BESS availability" },
  { id: "gas", label: "Gas Plant Outage", unit: "GW offline", hint: "Forced outage" },
  { id: "tx", label: "Transmission Failure", unit: "corridors", hint: "Inter-state trips" },
];

const DEFAULTS: Record<string, number> = {
  heat: 2,
  surge: 8,
  wind: 10,
  solar: 8,
  batt: 92,
  gas: 1.5,
  tx: 0,
};

const RANGES: Record<string, [number, number, number]> = {
  heat: [0, 12, 1],
  surge: [0, 60, 1],
  wind: [0, 100, 5],
  solar: [0, 100, 5],
  batt: [0, 100, 5],
  gas: [0, 12, 0.5],
  tx: [0, 8, 1],
};

export const Route = createFileRoute("/simulation")({
  head: () => ({
    meta: [
      { title: "Crisis Simulation Lab · Grid Sentinel AI" },
      {
        name: "description",
        content:
          "Explore illustrative national grid stress scenarios using deterministic slider-based estimates; not for operational dispatch.",
      },
      { property: "og:title", content: "Crisis Simulation Lab" },
      { property: "og:description", content: "Predict. Simulate. Optimize. Prevent." },
    ],
  }),
  component: Simulation,
});

function Simulation() {
  const [k, setK] = useState(DEFAULTS);
  const [guidedScenarioActive, setGuidedScenarioActive] = useState(false);
  const snapshotQuery = useNationalGridSnapshot();
  const monteCarloQuery = useMonteCarloResult();
  const optimizerQuery = useGridOptimizerResult();
  const snapshot = snapshotQuery.data;
  const monteCarlo = monteCarloQuery.data;
  const optimizer = optimizerQuery.data;

  const decisionBalance = useMemo(() => {
    if (!snapshot || !Array.isArray(snapshot.states)) return null;
    const base = aggregateCrisisDecisionBase(snapshot.states.map((state) => state?.energy ?? null));
    if (!base) return null;
    return calculateCrisisDecisionBalance(base, {
      demandSurgePct: k.surge,
      solarFailurePct: k.solar,
      windFailurePct: k.wind,
      gasOutageGw: k.gas,
      batteryAvailabilityPct: k.batt,
    });
  }, [k.batt, k.gas, k.solar, k.surge, k.wind, snapshot]);

  const sim = useMemo(() => {
    const baseStates = snapshot
      ? snapshot.states.map((s) => ({
          id: stateId(s.state),
          name: s.state,
          x: stateCoords(s.state)?.x ?? 500,
          y: stateCoords(s.state)?.y ?? 450,
          demand: s.demand.estimatedLoadMw / 1000,
          forecast: s.energy.estimatedDemandMw / 1000,
          renewable: s.energy.netRenewableGenerationMw / 1000,
          battery: Math.round(s.energy.batteryAvailableMwh / 12),
          risk: s.energy.gridStressIndex,
          recommendation:
            optimizer?.recommendedActions.find((a) => a.state === s.state)?.reason ??
            "No optimizer recommendation available",
        }))
      : STATES;
    // Composite stress derived from knobs
    const stress = Math.min(
      100,
      (snapshot?.nationalGridStressIndex ?? 0) * 0.35 +
        k.heat * 4 +
        k.surge * 0.7 +
        k.wind * 0.25 +
        k.solar * 0.3 +
        (100 - k.batt) * 0.3 +
        k.gas * 5 +
        k.tx * 6,
    );
    const states = baseStates.map((s) => {
      // Per-state susceptibility
      const susceptibility = (s.risk / 100) * 0.6 + (s.demand / 30) * 0.4;
      const risk = Math.max(8, Math.min(100, Math.round(stress * (0.55 + 0.9 * susceptibility))));
      return { ...s, risk };
    });
    const affected = states.filter((s) => s.risk >= 70).length;
    const liveGapGw = snapshot
      ? Math.max(0, -snapshot.states.reduce((a, s) => a + s.energy.supplyDemandGapMw, 0) / 1000)
      : 0;
    const deficit = Math.round(
      liveGapGw +
        (k.surge * 0.6 + k.heat * 0.8 + k.solar * 0.05 + k.wind * 0.04 + k.gas * 0.9) * 0.6,
    );
    // Recommended mix adapts to scarcity
    const renewableCut = (k.wind + k.solar) / 2;
    const solarPct = Math.max(8, Math.round(32 - renewableCut * 0.18));
    const windPct = Math.max(6, Math.round(24 - renewableCut * 0.14));
    const battPct = Math.min(28, Math.round(14 + (100 - k.batt) * -0.1 + stress * 0.08));
    const gasPct = Math.min(34, Math.round(18 + stress * 0.12));
    const coalPct = Math.max(4, 100 - solarPct - windPct - battPct - gasPct);

    return {
      stress,
      states,
      affected,
      deficit,
      heuristicStressScore: Math.round(Math.min(92, stress * 0.45)),
      reserveMargin: +Math.max(1.2, 9 - stress * 0.07).toFixed(1),
      mix: [
        { label: "Solar", pct: solarPct, color: "oklch(0.85 0.21 145)" },
        { label: "Wind", pct: windPct, color: "oklch(0.82 0.14 200)" },
        { label: "Battery", pct: battPct, color: "oklch(0.72 0.18 245)" },
        { label: "Gas", pct: gasPct, color: "oklch(0.82 0.17 75)" },
        { label: "Coal", pct: coalPct, color: "oklch(0.55 0.04 260)" },
      ],
    };
  }, [k, optimizer?.recommendedActions, snapshot]);

  // Recompute the illustrative model reasoning whenever scenario controls change.
  const reasoning = useMemo<ReasoningStep[]>(() => {
    const steps: ReasoningStep[] = [];
    if (k.heat > 1 || k.surge > 5) {
      steps.push({
        signal:
          k.heat > 4
            ? "Heatwave drives AC load above forecast"
            : "National demand rising above baseline",
        detail: `+${(k.heat * 1.6 + k.surge * 0.25).toFixed(1)} GW`,
        trend: "up",
      });
    }
    if (k.solar > 5 || k.wind > 5) {
      steps.push({
        signal:
          k.solar > k.wind
            ? "Solar generation degrading (cloud / dust)"
            : "Wind ramp falling below schedule",
        detail: `−${((k.solar + k.wind) * 0.12).toFixed(1)} GW renewable`,
        trend: "down",
      });
    }
    if (k.gas > 0.5 || k.tx > 0) {
      steps.push({
        signal:
          k.tx > 0 ? `Transmission corridors tripping (${k.tx})` : "Forced thermal outage detected",
        detail: k.tx > 0 ? `${k.tx} link${k.tx > 1 ? "s" : ""} offline` : `${k.gas} GW offline`,
        trend: "down",
      });
    }
    steps.push({
      signal: "Operating reserve margin compressing",
      detail: `${sim.reserveMargin}% of demand`,
      trend: sim.reserveMargin < 4 ? "down" : "stable",
    });
    steps.push(
      sim.heuristicStressScore > 25
        ? {
            signal: "High illustrative stress band · operator review",
            detail: `Heuristic stress score ${sim.heuristicStressScore} / 100`,
            trend: "up",
          }
        : sim.heuristicStressScore > 8
          ? {
              signal: "Illustrative stress band · review next scenario step",
              detail: `Heuristic stress score ${sim.heuristicStressScore} / 100`,
              trend: "stable",
            }
          : {
              signal: "Illustrative stress score below watch band",
              detail: `Heuristic stress score ${sim.heuristicStressScore} / 100`,
              trend: "resolved",
            },
    );
    return steps;
    // sim is derived from k, so re-computing on k is sufficient
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [k, sim.reserveMargin, sim.affected, sim.heuristicStressScore]);

  // Hero outcome — establishes hierarchy
  const heroTone =
    sim.heuristicStressScore > 25
      ? { c: "oklch(0.68 0.24 25)", label: "HIGH STRESS" }
    : sim.heuristicStressScore > 8
        ? { c: "oklch(0.82 0.17 75)", label: "WATCH" }
        : { c: "oklch(0.85 0.21 145)", label: "LOW STRESS" };
  const stress = sim.stress;

  return (
    <div className="w-full min-w-0 space-y-5 px-4 py-4 sm:px-6">
      <section className="panel relative min-w-0 overflow-hidden p-4 sm:p-5">
        <div className="absolute top-0 right-0 w-72 h-72 rounded-full bg-[oklch(0.68_0.24_25)]/8 blur-3xl" />
        <div className="hud-label mb-2 flex items-center gap-3">
          <span className="w-1.5 h-1.5 rounded-full bg-[oklch(0.68_0.24_25)] animate-flicker" />
          ILLUSTRATIVE STRESS MODEL · NOT FOR OPERATIONAL DISPATCH
        </div>
        <h1 className="text-2xl font-display font-semibold sm:text-3xl">
          Stress-test the{" "}
          <span className="text-[oklch(0.72_0.18_245)] text-glow-primary">National Grid</span> · in
          a controllable scenario
        </h1>
        <p className="text-muted-foreground mt-2 max-w-3xl">
          Move the controls to update a deterministic heuristic stress estimate. Seeded Monte Carlo
          results provide a separate baseline; this page does not re-run dispatch or power-flow
          scenarios for each slider change.
        </p>
        <p className="mt-2 max-w-3xl text-xs text-muted-foreground">
          Weather-driven model snapshot when available; otherwise the baseline is a synthetic demo
          benchmark. Scenario outputs are estimates, not calibrated probabilities or telemetry.
        </p>
        <p
          className={`mt-2 max-w-3xl text-xs ${snapshotQuery.isError ? "text-amber-200" : "text-muted-foreground"}`}
        >
          {snapshot
            ? `Weather snapshot fetched ${new Date(snapshot.weatherFetchedAt).toLocaleString()}${snapshot.staleWeatherLocationCount ? ` · ${snapshot.staleWeatherLocationCount} locations stale` : " · fresh"}.`
            : snapshotQuery.isError
              ? "Weather snapshot did not load. DEMO MODE · SAMPLE DATA is shown instead; provider details are withheld."
              : "Weather snapshot is loading; synthetic demo values are shown until it arrives."}
        </p>
      </section>

      <CrisisDecisionCenter
        balance={decisionBalance}
        isLoading={snapshotQuery.isLoading}
        isError={snapshotQuery.isError}
        isFetching={snapshotQuery.isFetching}
        hasSnapshot={Boolean(snapshot)}
        guidedScenarioActive={guidedScenarioActive}
        onLoadGuidedScenario={() => {
          setK((current) => applyGuidedScenario(current));
          setGuidedScenarioActive(true);
        }}
        onRetry={() => void snapshotQuery.refetch()}
        snapshotAt={snapshot?.timestamp}
      />

      <section aria-labelledby="advanced-scenario-title" className="space-y-2">
        <h2 id="advanced-scenario-title" className="text-xl font-display font-semibold">
          Advanced scenario analysis
        </h2>
        <p className="text-sm text-muted-foreground">
          The existing stress heuristic, state map, and recommendations remain illustrative model
          outputs, separate from the demand, supply, and battery comparison above.
        </p>
      </section>

      <div className="grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-[minmax(0,360px)_minmax(0,1fr)] xl:gap-5">
        {/* Knobs */}
        <aside className="panel min-w-0 space-y-4 p-4">
          <div className="flex items-center justify-between">
            <div>
              <div className="hud-label">Scenario controls</div>
              <div className="text-sm font-display">Stressor matrix</div>
            </div>
            <button
              onClick={() => {
                setK(DEFAULTS);
                setGuidedScenarioActive(false);
              }}
              className="text-[10px] font-mono px-2 py-1 rounded border border-[oklch(0.72_0.18_245/0.3)] text-[oklch(0.72_0.18_245)] hover:bg-[oklch(0.72_0.18_245/0.08)]"
            >
              RESET
            </button>
          </div>
          {KNOBS.map((knob) => {
            const [min, max, step] = RANGES[knob.id];
            const val = k[knob.id];
            const pct = ((val - min) / (max - min)) * 100;
            return (
              <div key={knob.id}>
                <div className="flex items-baseline justify-between mb-1.5">
                  <div>
                    <div className="text-sm font-medium">{knob.label}</div>
                    <div className="text-[10px] text-muted-foreground font-mono">{knob.hint}</div>
                  </div>
                  <div className="font-mono text-sm text-[oklch(0.72_0.18_245)] tabular-nums">
                    {val}
                    <span className="text-[10px] text-muted-foreground ml-1">{knob.unit}</span>
                  </div>
                </div>
                <div className="relative h-7 flex items-center">
                  <div className="absolute inset-x-0 h-1.5 rounded-full bg-[oklch(0.3_0.03_255/0.6)]" />
                  <div
                    className="absolute h-1.5 rounded-full bg-gradient-to-r from-[oklch(0.72_0.18_245)] to-[oklch(0.82_0.14_200)] shadow-[0_0_12px_oklch(0.72_0.18_245/0.6)]"
                    style={{ width: `${pct}%` }}
                  />
                  <input
                    type="range"
                    min={min}
                    max={max}
                    step={step}
                    value={val}
                    onChange={(e) => {
                      setK((current) => ({ ...current, [knob.id]: +e.target.value }));
                      setGuidedScenarioActive(false);
                    }}
                    className="relative w-full appearance-none bg-transparent cursor-pointer
                      [&::-webkit-slider-thumb]:appearance-none
                      [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:h-4
                      [&::-webkit-slider-thumb]:rounded-full
                      [&::-webkit-slider-thumb]:bg-[oklch(0.85_0.21_145)]
                      [&::-webkit-slider-thumb]:shadow-[0_0_16px_oklch(0.85_0.21_145/0.8)]
                      [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-[#070B14]
                      [&::-moz-range-thumb]:appearance-none [&::-moz-range-thumb]:w-4 [&::-moz-range-thumb]:h-4
                      [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:bg-[oklch(0.85_0.21_145)]
                      [&::-moz-range-thumb]:border-0"
                  />
                </div>
              </div>
            );
          })}
        </aside>

        {/* Sim viz */}
        <div className="min-w-0 space-y-5">
          {/* HERO OUTCOME — singular, dominant, reads first */}
          <div className="panel p-7 md:p-8 relative overflow-hidden">
            <div
              className="absolute -top-32 -right-24 w-[420px] h-[420px] rounded-full blur-[120px] transition-all duration-700"
              style={{ background: `${heroTone.c}22` }}
            />
            <div className="relative grid grid-cols-1 md:grid-cols-[1.1fr_1fr] gap-8 items-center">
              <div>
                <div className="hud-label flex items-center gap-3 mb-3">
                  <span
                    className="w-1.5 h-1.5 rounded-full animate-flicker"
                    style={{ background: heroTone.c, boxShadow: `0 0 10px ${heroTone.c}` }}
                  />
                  PROJECTED OUTCOME · {heroTone.label}
                </div>
                <div className="flex items-baseline gap-4">
                  <div
                    className="font-display font-semibold tabular-nums leading-none transition-colors duration-500"
                    style={{
                      fontSize: "clamp(56px, 8vw, 104px)",
                      color: heroTone.c,
                      textShadow: `0 0 36px ${heroTone.c}55`,
                    }}
                  >
                    {sim.heuristicStressScore}
                    <span className="text-3xl md:text-4xl opacity-70">/100</span>
                  </div>
                  <div className="text-sm text-muted-foreground max-w-[18ch] leading-snug">
                    Heuristic stress score for this simulated 6 h scenario; it is not a calibrated
                    probability or verified grid condition.
                  </div>
                </div>
                <div className="mt-6 flex flex-wrap gap-x-8 gap-y-3 font-mono text-[11px] text-muted-foreground">
                  <span>
                    MODELLED RESERVE ·{" "}
                    <span className="text-foreground tabular-nums">{sim.reserveMargin}%</span>
                  </span>
                  <span>
                    HEURISTIC DEFICIT · <span className="text-foreground tabular-nums">{sim.deficit} GW</span>
                  </span>
                  <span>
                    STRESS-BAND STATES ·{" "}
                    <span className="text-foreground tabular-nums">{sim.affected} states</span>
                  </span>
                </div>
              </div>

              {/* Live reasoning — the trust layer */}
              <ReasoningChain
                title="Why this outcome"
                meta={`ILLUSTRATIVE · ${monteCarlo?.simulations.toLocaleString() ?? "—"} SEEDED BASELINE RUNS`}
                steps={reasoning}
              />
            </div>
          </div>

          {/* Illustrative scenario map */}
          <div className="panel p-4">
            <div className="flex items-center justify-between mb-3">
              <div className="text-base font-display">
                Illustrative impact map · heuristic scenario projection
              </div>
              <span className="font-mono text-[10px] text-[oklch(0.85_0.21_145)]">
                {sim.states.filter((s) => s.risk >= 45).length} STATES WITH ELEVATED MODELLED STRESS
              </span>
            </div>
            <IndiaMap data={sim.states} height={560} />
          </div>

          <div className="rounded-lg border border-amber-200/15 bg-amber-200/[0.03] p-3 text-xs leading-5 text-amber-100/90">
            This advanced heuristic does not calculate credible cost, emissions, or reliability
            outcomes. Those figures are omitted; use the separate one-hour Decision Center for its
            explicitly modelled demand, supply, and battery comparison.
          </div>

          <AIRecommendationPanel
            mix={sim.mix}
            interpretationEvidence={{
              provenance: snapshot
                ? [
                    "Open-Meteo weather inputs and weather-informed grid-engine model estimates",
                    "Crisis Lab slider scenario is synthetic and illustrative",
                    ...(monteCarlo
                      ? [
                          `Seeded Monte Carlo baseline (${monteCarlo.simulations.toLocaleString()} runs); not a calibrated probability`,
                        ]
                      : []),
                  ]
                : [
                    "Synthetic benchmark defaults and deterministic Crisis Lab slider scenario; no external weather snapshot is available",
                  ],
              generatedAt: snapshot?.timestamp,
              weatherFetchedAt: snapshot?.weatherFetchedAt,
              staleWeatherLocationCount: snapshot?.staleWeatherLocationCount,
              grid: snapshot
                ? {
                    stressIndex: snapshot.nationalGridStressIndex,
                    reserveMarginPercent: snapshot.nationalReserveMarginPercent,
                    systemHealthScore: snapshot.systemHealthScore,
                    highestRiskState: snapshot.highestRiskState.state,
                  }
                : undefined,
              monteCarlo: monteCarlo
                ? {
                    simulations: monteCarlo.simulations,
                    blackoutEstimatePercent: monteCarlo.blackoutProbability,
                    meanReserveMarginPercent: monteCarlo.meanReserveMargin,
                    expectedUnservedEnergyMwh: monteCarlo.expectedUnservedEnergyMwh,
                  }
                : undefined,
              simulationScenario: {
                label: "Crisis Lab slider scenario",
                stressIndex: sim.stress,
                reserveMarginPercent: sim.reserveMargin,
                estimatedDeficitGw: sim.deficit,
                conditions: [
                  `heatwave ${k.heat}°C above norm`,
                  `demand surge ${k.surge}%`,
                  `wind failure ${k.wind}%`,
                  `solar failure ${k.solar}%`,
                  `battery capacity ${k.batt}% online`,
                  `gas outage ${k.gas} GW`,
                  `transmission failures ${k.tx}`,
                ],
              },
              optimizer: optimizer
                ? {
                    systemPriority: optimizer.systemPriority,
                    projectedReserveMarginPercent: optimizer.projectedReserveMarginPercent,
                    residualRiskScore: optimizer.residualRiskScore,
                    recommendedActions: optimizer.recommendedActions.map(
                      ({ state, action, targetMw, reason }) => ({
                        state,
                        action,
                        targetMw,
                        reason,
                      }),
                    ),
                  }
                : undefined,
            }}
          />
        </div>
      </div>
    </div>
  );
}

function stateCoords(name: string) {
  return STATES.find((state) => state.name === name);
}

function stateId(name: string) {
  return stateCoords(name)?.id ?? name.slice(0, 2).toUpperCase();
}
