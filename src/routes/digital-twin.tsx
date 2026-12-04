import { createFileRoute } from "@tanstack/react-router";
import { N1SecurityAnalysis } from "@/components/grid/n1-security-analysis";
import { OfficialGenerationReport } from "@/components/grid/official-generation-report";
import { useMemo } from "react";
import { IndiaGeoMap } from "@/components/grid/india-geo-map";
import {
  useGridOptimizerResult,
  useMonteCarloResult,
  useNationalGridSnapshot,
} from "@/hooks/use-grid-backend";
import { STATES } from "@/lib/grid-data";

type DashboardSnapshot = ReturnType<typeof useNationalGridSnapshot>["data"];

export const Route = createFileRoute("/digital-twin")({
  head: () => ({
    meta: [
      { title: "Digital Twin and N-1 Analysis · Grid Sentinel AI" },
      {
        name: "description",
        content:
          "Power-grid preparedness digital twin with weather-informed model estimates, N-1 analysis, scenario tools, and a separate dated official report fixture.",
      },
      { property: "og:title", content: "Digital Twin and N-1 Analysis · Grid Sentinel AI" },
      {
        property: "og:description",
        content: "Explore modeled grid conditions and separate report fixture data. Live grid telemetry is outside this demonstration's data scope.",
      },
    ],
  }),
  component: DigitalTwinPage,
});

function DigitalTwinPage() {
  return (
    <div className="mx-auto max-w-[1720px] space-y-5 px-4 py-5 sm:px-6 lg:px-8">
      <header className="panel p-4 sm:p-5">
        <p className="hud-label">Power-grid emergency-response pilot</p>
        <h1 className="mt-1 text-2xl font-display font-semibold">Digital Twin · preparedness analysis</h1>
        <p className="mt-2 max-w-4xl text-sm leading-6 text-muted-foreground">
          Weather-informed grid estimates, forecast risk and N-1 scenarios are decision-support models.
          This view is not continuously synchronized with live grid telemetry. The dated CEA report
          fixture below is displayed separately and does not affect calculations.
        </p>
        <div className="mt-3 flex flex-wrap gap-2 text-[10px] font-mono uppercase tracking-wide">
          <span className="rounded border border-cyan-200/20 px-2 py-1 text-cyan-100">Open-Meteo weather provider</span>
          <span className="rounded border border-amber-200/20 px-2 py-1 text-amber-100">Grid values: model estimates</span>
          <span className="rounded border border-amber-200/20 px-2 py-1 text-amber-100">GRID TELEMETRY · MODEL MODE</span>
          <span className="rounded border border-white/10 px-2 py-1 text-muted-foreground">CEA report: dated fixture</span>
        </div>
      </header>
      <DigitalTwinDashboard />
      <N1SecurityAnalysis />
      <OfficialGenerationReport />
    </div>
  );
}

export function DigitalTwinDashboard() {
  const snapshotQuery = useNationalGridSnapshot();
  const monteCarloQuery = useMonteCarloResult();
  const optimizerQuery = useGridOptimizerResult();
  const snapshot = snapshotQuery.data;
  const monteCarlo = monteCarloQuery.data;
  const optimizer = optimizerQuery.data;

  const totals = useMemo(() => {
    const demand = snapshot
      ? snapshot.nationalDemandMw / 1000
      : STATES.reduce((a, s) => a + s.demand, 0);
    const re = snapshot
      ? snapshot.nationalRenewableGenerationMw / 1000
      : STATES.reduce((a, s) => a + s.renewable, 0);
    const bat = snapshot
      ? snapshot.states.reduce((a, s) => a + s.energy.batteryAvailableMwh, 0) /
        Math.max(1, snapshot.states.length)
      : STATES.reduce((a, s) => a + s.battery, 0) / STATES.length;
    const top = snapshot
      ? snapshot.states
          .map((s) => ({ id: s.state, name: s.state, risk: s.energy.gridStressIndex }))
          .sort((a, b) => b.risk - a.risk)
          .slice(0, 5)
      : [...STATES].sort((a, b) => b.risk - a.risk).slice(0, 5);
    const riskValues =
      snapshot?.states.map((s) => s.energy.gridStressIndex) ?? STATES.map((s) => s.risk);
    const dist = {
      low: riskValues.filter((risk) => risk < 30).length,
      moderate: riskValues.filter((risk) => risk >= 30 && risk < 45).length,
      high: riskValues.filter((risk) => risk >= 45 && risk < 70).length,
      critical: riskValues.filter((risk) => risk >= 70).length,
    };
    return { demand, re, bat, top, dist };
  }, [snapshot]);

  const live = useMemo(() => {
    const states = snapshot?.states ?? [];
    const totalGenerationMw = states.reduce(
      (sum, state) => sum + state.energy.estimatedDemandMw + state.energy.supplyDemandGapMw,
      0,
    );
    const solarMw = states.reduce((sum, state) => sum + state.energy.solarGenerationMw, 0);
    const windMw = states.reduce((sum, state) => sum + state.energy.windGenerationMw, 0);
    const hydroMw = states.reduce((sum, state) => sum + state.energy.hydroEstimateMw, 0);

    return {
      totalGenerationMw,
      solarMw,
      windMw,
      hydroMw,
      corridors: buildCorridorReadings(snapshot),
      status: snapshotQuery.isPending
        ? "SNAPSHOT LOADING"
        : snapshotQuery.isError
          ? "SNAPSHOT ERROR"
          : "MODEL ESTIMATE",
    };
  }, [snapshot, snapshotQuery.isError, snapshotQuery.isPending]);

  const mapData = useMemo(() => {
    if (!snapshot) return STATES;
    return snapshot.states.map((state) => {
      const existing = findStateSeed(state.state);
      return {
        id: existing?.id ?? state.state.slice(0, 2).toUpperCase(),
        name: state.state,
        x: existing?.x ?? 500,
        y: existing?.y ?? 450,
        demand: state.demand.estimatedLoadMw / 1000,
        forecast: state.energy.estimatedDemandMw / 1000,
        renewable: state.energy.netRenewableGenerationMw / 1000,
        battery: Math.round(state.energy.batteryAvailableMwh),
        risk: state.energy.gridStressIndex,
        recommendation:
          optimizer?.recommendedActions.find((action) => action.state === state.state)?.reason ??
          "No optimizer recommendation available",
      };
    });
  }, [optimizer?.recommendedActions, snapshot]);

  return (
    <div className="px-6 py-6 grid grid-cols-1 xl:grid-cols-[280px_minmax(0,1fr)_300px] gap-5">
      {/* ============== LEFT RAIL ============== */}
      <aside className="space-y-4">
        <Widget title={snapshot ? "Weather-driven grid model" : "Synthetic demo benchmark"}>
          <Stat
            label={snapshot ? "Estimated national demand" : "Synthetic national demand"}
            value={`${totals.demand.toFixed(1)} GW`}
            delta={live.status}
            tone="primary"
          />
          <Stat
            label="Estimated generation"
            value={snapshot ? `${(live.totalGenerationMw / 1000).toFixed(1)} GW` : "—"}
            delta={live.status}
          />
          <Stat
            label="Modelled renewable share"
            value={
              snapshot
                ? `${snapshot.nationalRenewablePenetrationPercent.toFixed(1)} %`
                : `${((totals.re / totals.demand) * 100).toFixed(1)} %`
            }
            delta={live.status}
            tone="accent"
          />
          <Stat
            label="Modelled system health"
            value={snapshot ? `${snapshot.systemHealthScore} / 100` : "—"}
            delta={live.status}
          />
          <Stat
            label={snapshot ? "Estimated battery reserve" : "Synthetic battery benchmark"}
            value={snapshot ? `${totals.bat.toFixed(0)} MWh avg` : `${totals.bat.toFixed(0)} %`}
            delta={live.status}
          />
          <Stat
            label="Seeded loss-of-load estimate · uncalibrated"
            value={monteCarlo ? `${monteCarlo.lossOfLoadProbability.toFixed(1)} %` : "—"}
            delta={monteCarloQuery.isLoading ? "SOLVING" : live.status}
            tone="warning"
          />
        </Widget>

        <div className="panel p-4 text-xs leading-5 text-muted-foreground">
          {snapshot
            ? "Data provenance: Open-Meteo supplies weather inputs. Demand, generation, risk, system health and battery values are deterministic model estimates for decision-support scenarios. Live SCADA/PMU measurements and transmission-flow telemetry are outside this demonstration's data scope."
            : "DEMO MODE · SAMPLE DATA. Seeded benchmark values are shown because weather inputs did not load; these are not current grid measurements."}
          <div className="mt-2 font-medium text-amber-200">
            Grid values are model estimates rather than SCADA/PMU measurements.
          </div>
        </div>

        <Widget
          title={snapshot ? "Modelled risk distribution" : "Synthetic benchmark risk distribution"}
        >
          <div className="space-y-2.5">
            <RiskRow label="Nominal" count={totals.dist.low} color="oklch(0.85 0.21 145)" />
            <RiskRow label="Elevated" count={totals.dist.moderate} color="oklch(0.82 0.14 200)" />
            <RiskRow label="Watch" count={totals.dist.high} color="oklch(0.82 0.17 75)" />
            <RiskRow label="Critical" count={totals.dist.critical} color="oklch(0.68 0.24 25)" />
          </div>
        </Widget>

        <Widget title="Data and model status">
          <div className="text-sm font-display text-[oklch(0.82_0.17_75)]">
            {snapshotQuery.isError
              ? "Weather snapshot not loaded"
              : snapshot
                ? "Weather snapshot loaded"
                : "Waiting for weather snapshot"}
          </div>
          <div className="grid grid-cols-2 gap-3 mt-3 text-xs font-mono">
            <KV
              k="Weather locations"
              v={snapshot ? `${snapshot.states.length} · Open-Meteo` : "Not loaded"}
            />
            <KV k="Grid metrics" v={snapshot ? "Deterministic estimates" : "Synthetic benchmark"} />
            <KV
              k="Monte Carlo"
              v={
                monteCarlo
                  ? `${monteCarlo.simulations.toLocaleString()} seeded runs`
                  : "Not run"
              }
            />
            <KV k="SCADA / PMU feed" v="Outside demo scope" />
          </div>
        </Widget>
      </aside>

      {/* ============== CENTER MAP ============== */}
      <section className="panel p-4 relative">
        <div className="flex items-start justify-between mb-3 gap-4">
          <div>
            <div className="hud-label">India grid map · geographic context</div>
            <h2 className="text-2xl font-display font-semibold tracking-tight">
              National Grid · <span className="text-[oklch(0.72_0.18_245)]">Model Estimates</span>
            </h2>
            <p className="text-xs text-muted-foreground mt-1 max-w-xl">
              State-level geographic context, not a transmission topology. Weather is sourced from
              Open-Meteo when loaded; displayed grid values are model estimates.
            </p>
          </div>
          <span className="text-[10px] font-mono px-2 py-1 rounded border border-[oklch(0.85_0.21_145/0.4)] text-[oklch(0.85_0.21_145)] shrink-0">
            {snapshot
              ? `WEATHER ${new Date(snapshot.weatherFetchedAt).toLocaleString()}${snapshot.staleWeatherLocationCount ? ` · ${snapshot.staleWeatherLocationCount} LOCATIONS STALE` : " · FRESH"}`
              : snapshotQuery.isError
                ? "WEATHER FEED NOT LOADED"
                : "WEATHER PENDING"}
          </span>
        </div>
        <IndiaGeoMap
          data={mapData}
          height={760}
          sourceLabel={snapshot ? "WEATHER-DRIVEN MODEL ESTIMATES" : "SYNTHETIC DEMO VALUES"}
          batteryUnit={snapshot ? "MWh" : "%"}
        />
      </section>

      {/* ============== RIGHT RAIL ============== */}
      <aside className="space-y-4">
        <Widget title="Indicative state-pair supply-gap differences">
          <p className="mb-2 text-[10px] leading-4 text-muted-foreground">
            Difference between modelled regional supply-demand gaps; not physical line flows.
          </p>
          <div className="space-y-2">
            {live.corridors.map(([a, b, v]) => (
              <div
                key={`${a}-${b}`}
                className="flex items-center justify-between text-xs font-mono"
              >
                <span className="text-foreground/90">
                  {a} → {b}
                </span>
                <span className="text-muted-foreground">{v}</span>
              </div>
            ))}
          </div>
        </Widget>

        <Widget title="Modelled renewable generation">
          <RenewableRow
            icon="☀"
            name="Solar"
            value={snapshot ? `${(live.solarMw / 1000).toFixed(1)} GW` : "—"}
          />
          <RenewableRow
            icon="◷"
            name="Wind"
            value={snapshot ? `${(live.windMw / 1000).toFixed(1)} GW` : "—"}
          />
          <RenewableRow
            icon="◐"
            name="Hydro"
            value={snapshot ? `${(live.hydroMw / 1000).toFixed(1)} GW` : "—"}
          />
          <div className="mt-3 pt-3 border-t border-[oklch(0.72_0.18_245/0.12)] flex items-baseline justify-between">
            <span className="hud-label">Estimated RE share</span>
            <span className="font-mono text-base text-[oklch(0.85_0.21_145)]">
              {snapshot ? `${snapshot.nationalRenewablePenetrationPercent.toFixed(1)}%` : "—"}
            </span>
          </div>
        </Widget>

        <Widget title="GRID FREQUENCY">
          <div className="flex items-baseline gap-2">
            <span className="font-mono text-lg text-amber-200">Telemetry not part of demo</span>
          </div>
          <p className="text-xs text-muted-foreground">
            Frequency measurements are not simulated or reported by this view.
          </p>
        </Widget>

        <Widget
          title={
            snapshot ? "Highest modelled stress by state" : "Synthetic benchmark stress by state"
          }
        >
          <div className="space-y-1.5">
            {totals.top.map((s, i) => (
              <div key={s.id} className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-2">
                  <span className="font-mono text-[10px] text-muted-foreground w-4">
                    {String(i + 1).padStart(2, "0")}
                  </span>
                  <span>{s.name}</span>
                </span>
                <span className="font-mono text-[oklch(0.68_0.24_25)]">{s.risk}</span>
              </div>
            ))}
          </div>
        </Widget>
      </aside>
    </div>
  );
}

function buildCorridorReadings(snapshot?: DashboardSnapshot) {
  const pairs = [
    ["Rajasthan", "Delhi"],
    ["Gujarat", "Maharashtra"],
    ["Karnataka", "Tamil Nadu"],
    ["Madhya Pradesh", "Uttar Pradesh"],
    ["Chhattisgarh", "Odisha"],
  ] as const;

  return pairs.map(([a, b]) => {
    const first = snapshot?.states.find((state) => state.state === a);
    const second = snapshot?.states.find((state) => state.state === b);
    const flowMw =
      first && second
        ? Math.abs(first.energy.supplyDemandGapMw - second.energy.supplyDemandGapMw)
        : undefined;

    return [a, b, flowMw === undefined ? "—" : `${Math.round(flowMw)} MW`] as const;
  });
}

function findStateSeed(name: string) {
  return STATES.find((state) => state.name === name);
}

/* ----- shared sub-components ----- */
function Widget({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="panel p-4">
      <div className="flex items-center justify-between mb-3">
        <div className="hud-label">{title}</div>
      </div>
      <div className="space-y-2">{children}</div>
    </div>
  );
}
function Stat({
  label,
  value,
  delta,
  tone = "default",
}: {
  label: string;
  value: string;
  delta: string;
  tone?: "default" | "primary" | "accent" | "warning";
}) {
  const c = {
    default: "oklch(0.96 0.012 240)",
    primary: "oklch(0.72 0.18 245)",
    accent: "oklch(0.85 0.21 145)",
    warning: "oklch(0.82 0.17 75)",
  }[tone];
  return (
    <div className="flex items-baseline justify-between gap-2">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-right">
        <span className="font-mono text-sm" style={{ color: c }}>
          {value}
        </span>
        <span className="block text-[9px] font-mono text-muted-foreground/70">{delta}</span>
      </span>
    </div>
  );
}
function RiskRow({ label, count, color }: { label: string; count: number; color: string }) {
  return (
    <div className="flex items-center justify-between text-xs">
      <span className="flex items-center gap-2">
        <span
          className="w-2 h-2 rounded-full"
          style={{ background: color, boxShadow: `0 0 8px ${color}` }}
        />
        {label}
      </span>
      <span className="font-mono text-muted-foreground">{count} states</span>
    </div>
  );
}
function KV({ k, v }: { k: string; v: string }) {
  return (
    <div>
      <div className="hud-label">{k}</div>
      <div className="text-[oklch(0.82_0.14_200)]">{v}</div>
    </div>
  );
}
function RenewableRow({ icon, name, value }: { icon: string; name: string; value: string }) {
  return (
    <div className="flex items-center justify-between text-xs">
      <span className="flex items-center gap-2">
        <span className="text-[oklch(0.85_0.21_145)]">{icon}</span>
        {name}
      </span>
      <span className="font-mono text-muted-foreground">{value}</span>
    </div>
  );
}
