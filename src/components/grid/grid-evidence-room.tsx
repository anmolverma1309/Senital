import { useMemo, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Fuel,
  Gauge,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Zap,
} from "lucide-react";
import {
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  useGridOptimizerResult,
  useMonteCarloResult,
  useNationalGridSnapshot,
} from "@/hooks/use-grid-backend";
import { calculateEnergyMix, optimizeFuelDispatch } from "@/services/fuel-optimization";
import { runModelBenchmark, type ModelBenchmark } from "@/services/model-benchmark";
import { runMonteCarloSimulation } from "@/services/monte-carlo";
import { optimizeGridDispatch } from "@/services/grid-optimizer";
import type { getNationalGridSnapshot } from "@/services/grid-snapshot";
import { odishaCeaReportFixture } from "@/services/cea-report-parser.fixture";
import { parseCeaReport } from "@/services/cea-report-parser";

type NationalGridSnapshot = Awaited<ReturnType<typeof getNationalGridSnapshot>>;
type MonteCarloResult = ReturnType<typeof runMonteCarloSimulation>;
type GridOptimizerResult = ReturnType<typeof optimizeGridDispatch>;

type EvidenceRecord = {
  readonly id: string;
  readonly title: string;
  readonly kind: "provider" | "fixture" | "model" | "synthetic";
  readonly source: string;
  readonly sourceUrl?: string;
  readonly summary: string;
  readonly timestamp?: string;
  readonly timestampText?: string;
  readonly timestampLabel?: string;
  readonly status: string;
  readonly verification: string;
  readonly details: readonly (readonly [string, string])[];
};

const SOURCE_COLORS = [
  "#4ade80",
  "#60a5fa",
  "#22d3ee",
  "#a78bfa",
  "#f59e0b",
  "#fb7185",
  "#f97316",
  "#94a3b8",
];

export function GridEvidenceRoom() {
  const queryClient = useQueryClient();
  const snapshotQuery = useNationalGridSnapshot();
  const monteCarloQuery = useMonteCarloResult({ simulations: 4000, seed: 17329 });
  const optimizerQuery = useGridOptimizerResult({ simulations: 4000, seed: 17329 });
  const snapshot = snapshotQuery.data;
  const monteCarlo = monteCarloQuery.data;
  const optimizer = optimizerQuery.data;
  const benchmark = useMemo(runModelBenchmark, []);
  const [selectedEvidenceId, setSelectedEvidenceId] = useState("weather");
  const [evidenceFilter, setEvidenceFilter] =
    useState<"all" | "provider" | "fixture" | "model" | "synthetic">("all");
  const dispatchDurationHours = 1;
  const fuel = useMemo(
    () => (snapshot ? optimizeFuelDispatch(snapshot, dispatchDurationHours) : null),
    [snapshot],
  );
  const mix = useMemo(
    () => (snapshot && fuel ? calculateEnergyMix(snapshot, fuel) : []),
    [snapshot, fuel],
  );
  const demand = snapshot?.nationalDemandMw ?? 0;
  const renewable = snapshot?.nationalRenewableGenerationMw ?? 0;
  const supply = snapshot
    ? snapshot.states.reduce(
        (total, state) => total + state.energy.estimatedDemandMw + state.energy.supplyDemandGapMw,
        0,
      )
    : 0;
  const stock = fuel?.fuel.reduce((total, source) => total + source.stockMwh, 0) ?? 0;
  const remainingStock = fuel?.fuel.reduce((total, source) => total + source.stockAfterMwh, 0) ?? 0;
  const balance = snapshot
    ? [
        { name: "Demand", mw: demand },
        { name: "Supply", mw: supply },
        { name: "Renewables", mw: renewable },
        { name: "Fuel", mw: fuel?.optimizedDispatchMw ?? 0 },
        {
          name: "Battery",
          mw: snapshot.states.reduce(
            (total, state) => total + state.energy.batteryAvailableMwh / 4,
            0,
          ),
        },
      ]
    : [];
  const checks = [
    ["Weather → grid metrics", Boolean(snapshot)],
    ["Energy model", Boolean(snapshot && demand > 0)],
    ["Fuel optimisation", Boolean(fuel)],
    ["Monte Carlo", Boolean(monteCarlo && monteCarlo.simulations === 4000)],
    ["Grid optimizer", Boolean(optimizer)],
    ["Model benchmark", benchmark.mathematicalAccuracyPercent > benchmark.mlAccuracyPercent],
  ] as const;
  const isFetching =
    snapshotQuery.isFetching || monteCarloQuery.isFetching || optimizerQuery.isFetching;
  const retryEvidence = () =>
    queryClient.invalidateQueries({ queryKey: ["grid-backend"], type: "active" });
  const evidenceRecords = useMemo(
    () => buildEvidenceRecords(snapshot, monteCarlo, optimizer, benchmark),
    [snapshot, monteCarlo, optimizer, benchmark],
  );
  const filteredEvidence = evidenceRecords.filter(
    (record) => evidenceFilter === "all" || record.kind === evidenceFilter,
  );
  const selectedEvidence =
    filteredEvidence.find((record) => record.id === selectedEvidenceId) ?? filteredEvidence[0];

  return (
    <div className="min-h-screen bg-[#050812] text-foreground">
      <div className="mx-auto max-w-[1600px] px-5 py-10 md:px-10">
        <header className="mb-8 border-b border-[oklch(0.72_0.18_245/0.18)] pb-7">
          <div className="flex flex-wrap gap-3 text-[10px] font-mono tracking-[0.22em] text-muted-foreground">
            <span className="rounded border border-[oklch(0.85_0.21_145/0.35)] bg-[oklch(0.85_0.21_145/0.06)] px-2 py-1 text-[oklch(0.85_0.21_145)]">
              06 · EVIDENCE ROOM
            </span>
            <span>WEATHER INPUTS · DETERMINISTIC MODELS · SEEDED SIMULATIONS</span>
          </div>
          <h1 className="mt-4 max-w-4xl font-display text-3xl font-semibold sm:text-4xl">
            From <span className="text-[oklch(0.85_0.21_145)]">energy mix</span> to the decision.
          </h1>
          <p className="mt-4 max-w-3xl text-sm leading-6 text-muted-foreground">
            Trace the available weather input, derived estimates, seeded simulations, and
            recommendation outputs. This is a model evidence view, not an incident ledger.
          </p>
          <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-2 rounded-xl border border-white/5 bg-black/15 px-4 py-3 text-xs text-muted-foreground">
            <span>
              Open-Meteo current weather inputs are fetched server-side for state capitals; grid
              demand and energy values are derived model estimates.
            </span>
            {snapshot ? (
              <span>
                Weather data fetched{" "}
                <time dateTime={snapshot.weatherFetchedAt}>
                  {formatTimestamp(snapshot.weatherFetchedAt)}
                </time>
              </span>
            ) : (
              <span>Weather retrieval time appears after the data loads.</span>
            )}
            {snapshot && (
              <span role={snapshot.staleWeatherLocationCount > 0 ? "status" : undefined}>
                {snapshot.staleWeatherLocationCount > 0
                  ? `Using recent cached weather for ${snapshot.staleWeatherLocationCount} of ${snapshot.states.length} state capital${snapshot.states.length === 1 ? "" : "s"} (stale).`
                  : "No cached locations are currently marked stale; provider observations can still be delayed."}
              </span>
            )}
            <span>Monte Carlo results are seeded simulations, not dispatch telemetry.</span>
          </div>
        </header>

        <section className="mb-8 space-y-4" aria-labelledby="evidence-timeline-title">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <div className="hud-label">Traceable inputs and outputs</div>
              <h2 id="evidence-timeline-title" className="mt-1 font-display text-2xl font-semibold">
                Evidence timeline
              </h2>
              <p className="mt-1 max-w-3xl text-xs leading-5 text-muted-foreground">
                Select a record to inspect its source, available timestamp, scenario inputs, and
                verification boundary. Saved alerts and response actions are reviewed on Alerts &amp;
                Actions; they are not silently represented as records here.
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5" aria-label="Filter evidence records">
              {(["all", "provider", "fixture", "model", "synthetic"] as const).map((filter) => (
                <button
                  key={filter}
                  type="button"
                  aria-pressed={evidenceFilter === filter}
                  onClick={() => setEvidenceFilter(filter)}
                  className={`rounded-md border px-2.5 py-1.5 text-xs capitalize transition-colors motion-reduce:transition-none ${evidenceFilter === filter ? "border-cyan-200/40 bg-cyan-200/10 text-cyan-100" : "border-white/10 text-muted-foreground hover:text-foreground"}`}
                >
                  {filter === "all" ? "All records" : filter === "fixture" ? "Official fixture" : filter}
                </button>
              ))}
            </div>
          </div>

          {evidenceRecords.length === 0 ? (
            <EmptyState message="No evidence records yet. Run the local model benchmark to create a reviewable scenario record." />
          ) : (
            <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(260px,0.75fr)_minmax(0,1.5fr)]">
              <div className="space-y-2" role="list" aria-label="Available evidence records">
                {filteredEvidence.length ? filteredEvidence.map((record) => (
                  <button
                    key={record.id}
                    type="button"
                    role="listitem"
                    aria-current={selectedEvidence?.id === record.id ? "true" : undefined}
                    onClick={() => setSelectedEvidenceId(record.id)}
                    className={`w-full rounded-xl border p-3 text-left transition-colors motion-reduce:transition-none ${selectedEvidence?.id === record.id ? "border-cyan-200/40 bg-cyan-200/[0.06]" : "border-white/10 bg-black/15 hover:border-white/20"}`}
                  >
                    <span className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm font-medium text-foreground">{record.title}</span>
                      <span className="rounded border border-white/10 px-1.5 py-0.5 text-[9px] uppercase tracking-wide text-muted-foreground">
                        {record.kind}
                      </span>
                    </span>
                    <span className="mt-1 block text-xs leading-5 text-muted-foreground">{record.summary}</span>
                    <span className="mt-2 block text-[10px] text-muted-foreground">
                      {record.timestampLabel ?? "Timestamp not emitted by source"}
                      {record.timestamp ? ` · ${formatTimestamp(record.timestamp)}` : ""}
                      {!record.timestamp && record.timestampText ? ` · ${record.timestampText}` : ""}
                    </span>
                  </button>
                )) : (
                  <EmptyState message={`No ${evidenceFilter} evidence record is available in the current view.`} />
                )}
              </div>

              {selectedEvidence && (
                <article className="panel min-w-0 space-y-4 p-4 sm:p-5" aria-live="polite">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="hud-label">Selected evidence · {selectedEvidence.kind}</div>
                      <h3 className="mt-1 text-lg font-semibold">{selectedEvidence.title}</h3>
                    </div>
                    <span className="rounded border border-amber-200/20 bg-amber-200/5 px-2 py-1 text-[10px] text-amber-100">
                      {selectedEvidence.status}
                    </span>
                  </div>
                  <p className="text-sm leading-6 text-muted-foreground">{selectedEvidence.summary}</p>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {selectedEvidence.sourceUrl ? (
                      <div className="min-w-0 rounded-lg border border-white/10 bg-black/15 p-3">
                        <div className="font-mono text-[9px] uppercase tracking-wide text-muted-foreground">
                          Source
                        </div>
                        <a
                          className="mt-1 block break-words text-xs leading-5 text-cyan-100 underline underline-offset-2"
                          href={selectedEvidence.sourceUrl}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {selectedEvidence.source}
                        </a>
                      </div>
                    ) : (
                      <EvidenceField label="Source" value={selectedEvidence.source} />
                    )}
                    <EvidenceField
                      label={selectedEvidence.timestampLabel ?? "Timestamp"}
                      value={selectedEvidence.timestamp ? formatTimestamp(selectedEvidence.timestamp) : selectedEvidence.timestampText ?? "Not provided by this result"}
                    />
                    {selectedEvidence.details.map(([label, value]) => (
                      <EvidenceField key={label} label={label} value={value} />
                    ))}
                  </div>
                  <p className="rounded-lg border border-amber-200/15 bg-amber-200/[0.04] p-3 text-xs leading-5 text-amber-100/90">
                    Verification status: {selectedEvidence.verification}. Source authenticity is not
                    independently established here; no blockchain proof is presented.
                  </p>

                  {selectedEvidence.id === "recommendations" && snapshot && optimizer && (
                    <div className="rounded-xl border border-white/10 bg-black/15 p-3">
                      <h4 className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                        Baseline vs recommended model output
                      </h4>
                      <div className="mt-3 grid gap-2 sm:grid-cols-2">
                        <EvidenceField label="Snapshot reserve margin" value={`${snapshot.nationalReserveMarginPercent}% · modeled baseline`} />
                        <EvidenceField label="Projected reserve margin" value={`${optimizer.projectedReserveMarginPercent}% · optimizer estimate`} />
                      </div>
                      <p className="mt-2 text-[11px] leading-5 text-muted-foreground">
                        The second value is an optimizer projection from the same model snapshot,
                        not an observed outcome or guarantee.
                      </p>
                    </div>
                  )}
                </article>
              )}
            </div>
          )}
        </section>

        {(snapshotQuery.isError || monteCarloQuery.isError || optimizerQuery.isError) && (
          <div
            role="alert"
            className="mb-6 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-rose-300/20 bg-rose-300/[0.05] p-4 text-sm text-rose-100"
          >
            <div className="flex items-start gap-3">
              <AlertTriangle size={18} className="mt-0.5 shrink-0" />
              <div>
                <p className="font-semibold">One or more evidence inputs could not be loaded.</p>
                <ul className="mt-1 space-y-1 text-xs text-rose-100/80">
          {snapshotQuery.isError && (
                    <li>Weather and grid snapshot: source data could not be loaded. Provider and server details are withheld.</li>
                  )}
                  {monteCarloQuery.isError && (
                    <li>Monte Carlo simulation failed. No result is shown.</li>
                  )}
                  {optimizerQuery.isError && (
                    <li>Grid optimizer failed. No recommendation result is shown.</li>
                  )}
                </ul>
                {snapshot && (
                  <p className="mt-2 text-xs text-rose-100/80">
                    The last successfully loaded snapshot remains visible where available.
                  </p>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void retryEvidence()}
              disabled={isFetching}
              className="inline-flex items-center gap-2 rounded-lg border border-rose-100/20 px-3 py-2 text-xs font-semibold hover:bg-rose-100/10 disabled:cursor-wait disabled:opacity-60"
            >
              <RefreshCw size={14} className={isFetching ? "animate-spin" : ""} />
              Retry evidence loading
            </button>
          </div>
        )}

        {!snapshot ? (
          <div
            role={snapshotQuery.isError ? "alert" : "status"}
            className="rounded-2xl border border-white/10 bg-black/20 px-5 py-12 text-center"
          >
            {snapshotQuery.isPending && !snapshotQuery.isError ? (
              <>
                <RefreshCw size={22} className="mx-auto animate-spin text-[oklch(0.72_0.18_245)]" />
                <h2 className="mt-4 font-display text-xl">Loading evidence snapshot</h2>
                <p className="mt-2 text-sm text-muted-foreground">
                  Waiting for the Open-Meteo weather inputs and derived grid model.
                </p>
              </>
            ) : (
              <>
                <AlertTriangle size={22} className="mx-auto text-rose-200" />
                <h2 className="mt-4 font-display text-xl">Snapshot not loaded</h2>
                <p className="mt-2 text-sm text-muted-foreground">
                  No snapshot is available to calculate the evidence metrics. Use the retry button
                  above to try again.
                </p>
              </>
            )}
          </div>
        ) : snapshot.states.length === 0 ? (
          <div
            role="status"
            className="rounded-2xl border border-dashed border-white/10 px-5 py-12 text-center"
          >
            <h2 className="font-display text-xl">No state observations in this snapshot</h2>
            <p className="mt-2 text-sm text-muted-foreground">
              The source returned a snapshot without state data; charts and derived comparisons
              cannot be calculated.
            </p>
            <button
              type="button"
              onClick={() => void retryEvidence()}
              disabled={isFetching}
              className="mt-4 inline-flex items-center gap-2 rounded-lg border border-white/10 px-3 py-2 text-xs font-semibold hover:border-[oklch(0.72_0.18_245/0.4)] disabled:cursor-wait disabled:opacity-60"
            >
              <RefreshCw size={14} className={isFetching ? "animate-spin" : ""} />
              Retry evidence loading
            </button>
          </div>
        ) : (
          <>
            <div className="mb-10 grid gap-4 md:grid-cols-2 xl:grid-cols-5">
              <Metric
                label="Demand"
                value={`${(demand / 1000).toFixed(1)} GW`}
                note="estimated national load"
                icon={<Gauge size={15} />}
              />
              <Metric
                label="Supply"
                value={`${(supply / 1000).toFixed(1)} GW`}
                note="available modeled supply"
                icon={<Zap size={15} />}
              />
              <Metric
                label="Renewables"
                value={`${(renewable / 1000).toFixed(1)} GW`}
                note={`${snapshot.nationalRenewablePenetrationPercent}% modeled penetration`}
                icon={<Sparkles size={15} />}
              />
              <Metric
                label="Fuel Stock"
                value={`${(remainingStock / 1000).toFixed(1)} GWh`}
                note={`${(stock / 1000).toFixed(1)} GWh modeled before dispatch`}
                icon={<Fuel size={15} />}
              />
              <Metric
                label="Reserve Margin"
                value={`${snapshot.nationalReserveMarginPercent}%`}
                note={optimizer ? `${optimizer.systemPriority} priority` : "optimizer pending"}
                icon={<ShieldCheck size={15} />}
              />
            </div>

            <Section
              n="01"
              title="Energy mix & demand/supply"
              sub="Modeled generation and energy balance; not a live dispatch feed."
            >
              <div className="grid gap-5 xl:grid-cols-[1.2fr_0.8fr]">
                <Panel>
                  <Title>Generation by source</Title>
                  {mix.length > 0 ? (
                    <div className="h-[320px]">
                      <ResponsiveContainer width="100%" height="100%">
                        <ComposedChart data={mix}>
                          <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,.12)" />
                          <XAxis dataKey="name" tick={{ fill: "#94a3b8", fontSize: 10 }} />
                          <YAxis unit=" MW" tick={{ fill: "#94a3b8", fontSize: 10 }} />
                          <Tooltip />
                          <Bar dataKey="mw" name="Modeled output" radius={[4, 4, 0, 0]}>
                            {mix.map((source, index) => (
                              <Cell
                                key={source.name}
                                fill={SOURCE_COLORS[index % SOURCE_COLORS.length]}
                              />
                            ))}
                          </Bar>
                        </ComposedChart>
                      </ResponsiveContainer>
                    </div>
                  ) : (
                    <EmptyState message="No generation mix is available for this snapshot." />
                  )}
                </Panel>
                <Panel>
                  <Title>System balance</Title>
                  {balance.length > 0 ? (
                    <div className="h-[320px]">
                      <ResponsiveContainer width="100%" height="100%">
                        <ComposedChart data={balance}>
                          <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,.12)" />
                          <XAxis dataKey="name" tick={{ fill: "#94a3b8", fontSize: 10 }} />
                          <YAxis unit=" MW" tick={{ fill: "#94a3b8", fontSize: 10 }} />
                          <Tooltip />
                          <Bar dataKey="mw" name="Modeled power" radius={[4, 4, 0, 0]}>
                            {balance.map((item, index) => (
                              <Cell
                                key={item.name}
                                fill={SOURCE_COLORS[index % SOURCE_COLORS.length]}
                              />
                            ))}
                          </Bar>
                          <Line dataKey="mw" stroke="#e2e8f0" />
                        </ComposedChart>
                      </ResponsiveContainer>
                    </div>
                  ) : (
                    <EmptyState message="No system balance data is available." />
                  )}
                  <p className="mt-3 text-xs text-muted-foreground">
                    Demand, estimated supply, renewables, modeled fuel and storage.
                  </p>
                </Panel>
              </div>
            </Section>

            <Section
              n="02"
              title="Fuel optimisation & stock availability"
              sub="Modeled energy-equivalent stock, dispatch and remaining reserve."
            >
              <div className="grid gap-5 xl:grid-cols-[.85fr_1.15fr]">
                <Panel>
                  <Title>Modeled fuel stock</Title>
                  {fuel && fuel.fuel.length > 0 ? (
                    fuel.fuel.map((source) => {
                      const remainingPercent =
                        source.stockMwh > 0 ? (source.stockAfterMwh / source.stockMwh) * 100 : 0;
                      return (
                        <div className="mb-5" key={source.id}>
                          <div className="mb-2 flex justify-between text-xs">
                            <span>{source.label}</span>
                            <span className="font-mono text-muted-foreground">
                              {source.stockAfterMwh.toLocaleString()} /{" "}
                              {source.stockMwh.toLocaleString()} MWh
                            </span>
                          </div>
                          <div className="h-2 rounded-full bg-white/5">
                            <div
                              className="h-full rounded-full bg-[oklch(0.85_0.21_145)]"
                              style={{ width: `${Math.max(0, Math.min(100, remainingPercent))}%` }}
                            />
                          </div>
                          <div className="mt-1 flex justify-between text-[9px] font-mono text-muted-foreground">
                            <span>
                              DISPATCH {source.recommendedDispatchMw} MW avg ·{" "}
                              {source.dispatchedEnergyMwh} MWh / {fuel?.dispatchDurationHours} h
                            </span>
                            <span>{remainingPercent.toFixed(1)}% REMAINING</span>
                          </div>
                        </div>
                      );
                    })
                  ) : (
                    <EmptyState message="No modeled fuel stock is available." />
                  )}
                  <div className="grid grid-cols-2 gap-3">
                    <Stat
                      a="DISPATCH NEED"
                      b={`${((fuel?.requiredDispatchMw ?? 0) / 1000).toFixed(2)} GW`}
                    />
                    <Stat
                      a="OPTIMIZED"
                      b={`${((fuel?.optimizedDispatchMw ?? 0) / 1000).toFixed(2)} GW`}
                    />
                    <Stat
                      a={`MODELED COST (${fuel?.dispatchDurationHours} h)`}
                      b={`₹${((fuel?.estimatedCost ?? 0) / 1e6).toFixed(1)}M`}
                    />
                    <Stat
                      a={`CARBON (${fuel?.dispatchDurationHours} h)`}
                      b={`${((fuel?.estimatedCarbonKg ?? 0) / 1000).toFixed(1)} t`}
                    />
                  </div>
                  <p className="mt-4 text-[10px] text-muted-foreground">
                    Stock is modeled energy-equivalent reserve, not live inventory.
                  </p>
                </Panel>
                <Panel>
                  <Title>Optimisation formula</Title>
                  <div className="rounded-xl border border-[oklch(0.85_0.21_145/0.22)] bg-black/20 p-5 font-mono text-xs leading-7">
                    Residual demand = Demand − Renewables − Battery power
                    <br />
                    Dispatchᵢ (MW) = min(Residual demand, Stockᵢ (MWh) ÷{" "}
                    {fuel?.dispatchDurationHours} h, Max dispatchᵢ)
                    <br />
                    Energyᵢ = Dispatchᵢ × {fuel?.dispatchDurationHours} h · Total cost = Σ(Energyᵢ ×
                    Marginal costᵢ)
                    <br />
                    <span className="text-[oklch(0.85_0.21_145)]">
                      Choose the lowest-cost feasible dispatch while preserving stock.
                    </span>
                  </div>
                  {fuel?.fuel.map((source, index) => (
                    <div
                      key={source.id}
                      className="mt-2 grid grid-cols-[28px_1fr_auto] gap-3 rounded-lg border border-white/5 p-3 text-xs"
                    >
                      <span className="font-mono text-muted-foreground">
                        {String(index + 1).padStart(2, "0")}
                      </span>
                      <span>{source.label}</span>
                      <span className="font-mono text-[oklch(0.85_0.21_145)]">
                        ₹{source.marginalCostPerMwh.toLocaleString()}/MWh
                      </span>
                    </div>
                  ))}
                </Panel>
              </div>
            </Section>

            <Section
              n="03"
              title="Mathematical model vs ML"
              sub="Synthetic replay comparison; the mathematical model remains primary."
            >
              <div className="grid gap-5 lg:grid-cols-2">
                <Model
                  title="MATHEMATICAL MODEL"
                  accuracy={benchmark.mathematicalAccuracyPercent}
                  lead={benchmark.mathematicalLeadTimeHours}
                  falseAlerts={benchmark.mathematicalFalseAlerts}
                  primary
                  text="Explicit reserve + renewable + demand + stock relationships."
                />
                <Model
                  title="ML COUNTERFACTUAL"
                  accuracy={benchmark.mlAccuracyPercent}
                  lead={benchmark.mlLeadTimeHours}
                  falseAlerts={benchmark.mlFalseAlerts}
                  text="Simple learned baseline used only for comparison."
                />
              </div>
              <div className="mt-5 grid gap-5 xl:grid-cols-[1fr_.8fr]">
                <Panel>
                  <Title>Judge takeaway</Title>
                  <div className="grid grid-cols-3 gap-3">
                    <Stat
                      a="ACCURACY"
                      b={`${benchmark.mathematicalAccuracyPercent}%`}
                      c={`vs ${benchmark.mlAccuracyPercent}% ML`}
                    />
                    <Stat
                      a="EARLY WARNING"
                      b={`${benchmark.mathematicalLeadTimeHours} h`}
                      c={`vs ${benchmark.mlLeadTimeHours} h ML`}
                    />
                    <Stat a="ML ROLE" b="SECONDARY" c="comparison layer" />
                  </div>
                  <p className="mt-4 rounded-lg border border-white/5 bg-black/20 p-4 text-xs text-muted-foreground">
                    Synthetic deterministic replay only. These numbers demonstrate the comparison
                    method and are not production or field-accuracy claims.
                  </p>
                </Panel>
                <Panel>
                  <Title>Mathematical formula</Title>
                  <div className="rounded-xl bg-black/20 p-5 font-mono text-xs leading-7">
                    Net supply = R + B + F
                    <br />
                    Reserve = (Net supply − D) / D
                    <br />
                    Risk = w₁·stress + w₂·reserve deficit
                    <br />
                    <span className="text-[oklch(0.85_0.21_145)]">
                      Decision = argmin(cost) subject to Reserve ≥ target
                    </span>
                    <div className="mt-3 text-[10px] text-muted-foreground">
                      R=renewables · B=battery · F=fuel · D=demand
                    </div>
                  </div>
                </Panel>
              </div>
            </Section>

            <Section
              n="04"
              title="Monte Carlo distributions"
              sub="Seeded model uncertainty ranges, not observed or operational forecasts."
            >
              <div className="grid gap-5 lg:grid-cols-3">
                <Distribution title="Demand" percentiles={monteCarlo?.demandPercentiles} />
                <Distribution
                  title="Renewable generation"
                  percentiles={monteCarlo?.renewableGenerationPercentiles}
                />
                <Panel>
                  <Title>Loss of load</Title>
                  {monteCarlo ? (
                    <>
                      <div className="grid place-items-center">
                        <div className="relative h-44 w-44">
                          <ResponsiveContainer width="100%" height="100%">
                            <PieChart>
                              <Pie
                                data={[
                                  { value: monteCarlo.lossOfLoadProbability },
                                  { value: 100 - monteCarlo.lossOfLoadProbability },
                                ]}
                                dataKey="value"
                                innerRadius={55}
                                outerRadius={78}
                              >
                                <Cell fill="#fb7185" />
                                <Cell fill="#1e293b" />
                              </Pie>
                            </PieChart>
                          </ResponsiveContainer>
                          <div className="absolute inset-0 grid place-items-center text-center font-display text-2xl">
                            {monteCarlo.lossOfLoadProbability}%
                            <span className="block font-mono text-[9px] text-muted-foreground">
                              LOLP
                            </span>
                          </div>
                        </div>
                        <p className="text-center text-xs text-muted-foreground">
                          {monteCarlo.simulations.toLocaleString()} seeded scenarios · EUE{" "}
                          {monteCarlo.expectedUnservedEnergyMwh.toLocaleString()} MWh
                        </p>
                      </div>
                    </>
                  ) : (
                    <EmptyState
                      message={
                        monteCarloQuery.isError
                          ? "Loss-of-load estimate was not calculated because the simulation did not complete."
                          : "Loading the seeded loss-of-load simulation."
                      }
                    />
                  )}
                </Panel>
              </div>
            </Section>

            <Section
              n="05"
              title="Calculation and feed status"
              sub="Shows which local calculations completed; it is not a security, source-authenticity, or backend-integrity certification."
            >
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {checks.map(([label, passed]) => (
                  <div
                    key={label}
                    className="flex items-center gap-3 rounded-xl border border-white/5 bg-black/15 p-4"
                  >
                    {passed ? (
                      <CheckCircle2 size={17} className="text-[oklch(0.85_0.21_145)]" />
                    ) : (
                      <AlertTriangle size={17} className="text-[oklch(0.82_0.17_75)]" />
                    )}
                    <span className="text-sm">{label}</span>
                    <span className="ml-auto font-mono text-[10px] text-muted-foreground">
                      {passed ? "READY" : "CHECK INPUTS"}
                    </span>
                  </div>
                ))}
              </div>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/5 bg-black/15 p-4 text-xs text-muted-foreground">
                <div className="flex flex-wrap gap-x-5 gap-y-2">
                  <QueryStatus label="Grid snapshot" pending={snapshotQuery.isFetching || snapshotQuery.isPending} error={snapshotQuery.isError} available={Boolean(snapshot)} />
                  <QueryStatus label="Monte Carlo" pending={monteCarloQuery.isFetching || monteCarloQuery.isPending} error={monteCarloQuery.isError} available={Boolean(monteCarlo)} />
                  <QueryStatus label="Grid optimizer" pending={optimizerQuery.isFetching || optimizerQuery.isPending} error={optimizerQuery.isError} available={Boolean(optimizer)} />
                </div>
                <button
                  type="button"
                  onClick={() => void retryEvidence()}
                  disabled={isFetching}
                  className="inline-flex items-center gap-2 rounded-lg border border-white/10 px-3 py-2 font-semibold text-foreground hover:border-[oklch(0.72_0.18_245/0.4)] disabled:cursor-wait disabled:opacity-60"
                >
                  <RefreshCw size={14} className={isFetching ? "animate-spin" : ""} />
                  Refresh evidence
                </button>
              </div>
            </Section>
          </>
        )}
      </div>
    </div>
  );
}

function buildEvidenceRecords(
  snapshot: NationalGridSnapshot | undefined,
  monteCarlo: MonteCarloResult | undefined,
  optimizer: GridOptimizerResult | undefined,
  benchmark: ModelBenchmark,
): readonly EvidenceRecord[] {
  const records: EvidenceRecord[] = [];
  const officialReport = parseCeaReport(odishaCeaReportFixture);

  records.push({
    id: "cea-report-fixture",
    title: "Odisha CEA generation report fixture",
    kind: "fixture",
    source: "National Power Portal published-reports listing page (source page; not a direct download)",
    sourceUrl: officialReport.sourceUrl,
    summary: "A dated official-report fixture normalized from the Odisha STATE TOTAL values. It is separate from current weather and grid-model calculations.",
    timestampLabel: "Report as-of date",
    timestampText: officialReport.reportDate,
    status: "Fixture data · not live or automatically refreshed",
    verification: "The displayed cells were manually confirmed from screenshots. The XLS workbook is not parsed automatically; source authenticity is not independently established and no blockchain proof is presented.",
    details: [
      ["Source file", officialReport.sourceFileName],
      ["Worksheet / row", `${officialReport.worksheetName} · row ${officialReport.sourceExcelRow}`],
      ["Geography", `${officialReport.geography.state} · ${officialReport.geography.rowLabel}`],
      ["Retrieved at (fixture metadata)", officialReport.retrievedAt],
      ...Object.values(officialReport.metrics).map((metric) => [
        metric.sourceFieldLabel,
        `${metric.sourceValue} ${metric.unit} · source cell ${metric.sourceCellAddress}`,
      ] as const),
    ],
  });

  if (snapshot) {
    const sample = snapshot.states[0];
    records.push({
      id: "weather",
      title: "Weather-provider input batch",
      kind: "provider",
      source: "Open-Meteo Forecast API · current conditions",
      summary: "Provider weather inputs used to create the current state-level model snapshot. These are not grid observations.",
      timestamp: snapshot.weatherFetchedAt,
      timestampLabel: "Retrieved at",
      status: snapshot.staleWeatherLocationCount > 0 ? "Some cached/stale locations" : "Fetched; freshness is per location",
      verification: "The provider response was parsed by the application. No independent signature, source authenticity, or blockchain check is shown.",
      details: [
        ["Coverage", `${snapshot.states.length} state-capital weather records`],
        ["Locations marked stale", `${snapshot.staleWeatherLocationCount} of ${snapshot.states.length}`],
        ...(sample
          ? [["Example observation", `${sample.state} · ${sample.observedAt}`] as const, ["Example inputs", `${sample.grid.weather.temperatureCelsius} °C · ${sample.grid.weather.windSpeedKmh} km/h wind · ${sample.grid.weather.cloudCoverPercent}% cloud`] as const]
          : []),
      ],
    });
    records.push({
      id: "grid-model",
      title: "Weather-informed grid model snapshot",
      kind: "model",
      source: "Local grid-engine, energy-model, and demand-model calculations",
      summary: "State and national grid indicators calculated from provider weather inputs and fixed prototype assumptions.",
      timestamp: snapshot.timestamp,
      timestampLabel: "Model snapshot generated at",
      status: "Model estimate · not telemetry",
      verification: "Input validation is performed in application code; calculations are not independently calibrated against grid events.",
      details: [
        ["Estimated national demand", `${snapshot.nationalDemandMw.toLocaleString()} MW`],
        ["Estimated renewable generation", `${snapshot.nationalRenewableGenerationMw.toLocaleString()} MW`],
        ["Estimated reserve margin", `${snapshot.nationalReserveMarginPercent}%`],
        ["Highest modeled stress", `${snapshot.highestRiskState.state} · ${snapshot.highestRiskState.gridStressIndex}/100`],
        ["Average demand confidence score", `${snapshot.averageDemandConfidence}/100 · heuristic score, not a statistical confidence interval`],
      ],
    });
  }

  if (monteCarlo) {
    records.push({
      id: "seeded-simulation",
      title: "Seeded uncertainty simulation",
      kind: "model",
      source: "Local runMonteCarloSimulation()",
      summary: "Deterministic seeded variation around the current modeled demand, renewable generation, and battery inputs.",
      timestampLabel: "Simulation run time",
      status: "Seeded simulation · not an operational forecast",
      verification: "Synthetic samples are generated locally. The reported percentages are not calibrated blackout probabilities.",
      details: [
        ["Seed", String(monteCarlo.seed)],
        ["Simulated cases", monteCarlo.simulations.toLocaleString()],
        ["Modeled loss-of-load estimate", `${monteCarlo.lossOfLoadProbability}% · model output`],
        ["Expected unserved energy", `${monteCarlo.expectedUnservedEnergyMwh.toLocaleString()} MWh · modeled output`],
        ["Risk calibration", "Not validated against a representative historical event dataset"],
      ],
    });
  }

  if (optimizer && snapshot) {
    records.push({
      id: "recommendations",
      title: "Optimizer recommendation output",
      kind: "model",
      source: "Local optimizeGridDispatch() using the current snapshot and seeded simulation",
      summary: `${optimizer.recommendedActions.length} review-only modeled action(s); no dispatch command is issued.`,
      timestamp: optimizer.generatedAt,
      timestampLabel: "Recommendation calculated at",
      status: "Model recommendation · requires operator review",
      verification: "This is a local heuristic recommendation; no physical action, measured outcome, or reliability improvement is verified.",
      details: [
        ["System priority", optimizer.systemPriority],
        ["Projected reserve margin", `${optimizer.projectedReserveMarginPercent}% · model projection`],
        ["Residual risk score", `${optimizer.residualRiskScore}/100 · heuristic`],
        ["Recommended actions", optimizer.recommendedActions.slice(0, 5).map((action) => `${action.state}: ${action.action.replaceAll("_", " ")} · ${action.targetMw} MW`).join("; ") || "No action rows returned"],
      ],
    });
  }

  records.push({
    id: "synthetic-benchmark",
    title: "Synthetic model-comparison benchmark",
    kind: "synthetic",
    source: "Local runModelBenchmark() deterministic synthetic replay",
    summary: "A hand-authored synthetic sequence used to compare mathematical and counterfactual model behavior; it is not historical grid evidence.",
    timestampLabel: "Run timestamp",
    status: "Synthetic fixture · not historical evidence",
    verification: "The sequence is generated from fixed code rules and is not persisted or independently verified.",
    details: [
      ["Synthetic sample count", String(benchmark.sampleCount)],
      ["Mathematical-model accuracy", `${benchmark.mathematicalAccuracyPercent}% · synthetic sequence only`],
      ["Counterfactual baseline accuracy", `${benchmark.mlAccuracyPercent}% · synthetic sequence only`],
      ["Lead-time values", `${benchmark.mathematicalLeadTimeHours} h vs ${benchmark.mlLeadTimeHours} h · fixed illustrative values`],
      ["Model note", benchmark.note],
    ],
  });

  return records;
}

function EvidenceField({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 rounded-lg border border-white/10 bg-black/15 p-3">
      <div className="font-mono text-[9px] uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="mt-1 break-words text-xs leading-5 text-foreground">{value}</div>
    </div>
  );
}

function formatTimestamp(timestamp: string): string {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return "Not recorded";
  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    timeZoneName: "short",
  }).format(date);
}

function Section({
  n,
  title,
  sub,
  children,
}: {
  n: string;
  title: string;
  sub: string;
  children: ReactNode;
}) {
  return (
    <section className="mb-12">
      <div className="mb-5 flex gap-4">
        <span className="font-mono text-[10px] text-[oklch(0.72_0.18_245)]">{n}</span>
        <div>
          <h2 className="font-display text-2xl font-semibold md:text-3xl">{title}</h2>
          <p className="mt-1 text-xs text-muted-foreground">{sub}</p>
        </div>
      </div>
      {children}
    </section>
  );
}

function Panel({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-2xl border border-white/5 bg-[oklch(0.12_0.025_255/0.75)] p-5 shadow-[0_0_35px_-18px_oklch(0.72_0.18_245/0.5)] md:p-6">
      {children}
    </div>
  );
}

function Title({ children }: { children: ReactNode }) {
  return (
    <div className="mb-5 flex items-center gap-2 font-mono text-[10px] tracking-[0.18em] text-muted-foreground">
      <BarChart3 size={13} />
      {children}
    </div>
  );
}

function Metric({
  label,
  value,
  note,
  icon,
}: {
  label: string;
  value: string;
  note: string;
  icon: ReactNode;
}) {
  return (
    <div className="rounded-xl border border-white/5 bg-black/15 p-4">
      <div className="flex items-center gap-2 font-mono text-[9px] tracking-[0.15em] text-muted-foreground">
        {icon}
        {label}
      </div>
      <div className="mt-2 font-display text-2xl">{value}</div>
      <div className="mt-1 text-[10px] text-muted-foreground">{note}</div>
    </div>
  );
}

function Stat({ a, b, c }: { a: string; b: string; c?: string }) {
  return (
    <div className="rounded-xl border border-white/5 bg-black/20 p-3">
      <div className="font-mono text-[8px] tracking-[0.15em] text-muted-foreground">{a}</div>
      <div className="mt-1 font-display text-lg">{b}</div>
      {c && <div className="text-[9px] text-muted-foreground">{c}</div>}
    </div>
  );
}

function Model({
  title,
  accuracy,
  lead,
  falseAlerts,
  text,
  primary = false,
}: {
  title: string;
  accuracy: number;
  lead: number;
  falseAlerts: number;
  text: string;
  primary?: boolean;
}) {
  return (
    <Panel>
      <div className="flex items-center justify-between">
        <span className="font-mono text-[10px] tracking-[0.18em] text-muted-foreground">
          {title}
        </span>
        {primary && (
          <span className="rounded-full border border-[oklch(0.85_0.21_145/0.3)] px-2 py-1 text-[9px] font-mono text-[oklch(0.85_0.21_145)]">
            PRIMARY
          </span>
        )}
      </div>
      <div className="mt-5 grid grid-cols-3 gap-3">
        <Stat a="ACCURACY" b={`${accuracy}%`} c="synthetic replay" />
        <Stat a="LEAD TIME" b={`${lead} h`} c="before event" />
        <Stat a="FALSE ALERTS" b={String(falseAlerts)} c="replay samples" />
      </div>
      <p className="mt-4 text-xs leading-5 text-muted-foreground">{text}</p>
    </Panel>
  );
}

function Distribution({
  title,
  percentiles,
}: {
  title: string;
  percentiles?: { p5: number; p50: number; p95: number };
}) {
  return (
    <Panel>
      <Title>{title}</Title>
      <div className="grid grid-cols-3 gap-3">
        <Stat a="P05" b={percentiles ? percentiles.p5.toLocaleString() : "—"} c="MW" />
        <Stat a="P50" b={percentiles ? percentiles.p50.toLocaleString() : "—"} c="MW" />
        <Stat a="P95" b={percentiles ? percentiles.p95.toLocaleString() : "—"} c="MW" />
      </div>
      <div className="mt-5 h-2 rounded-full bg-gradient-to-r from-[oklch(0.68_0.24_25)] via-[oklch(0.82_0.17_75)] to-[oklch(0.85_0.21_145)]" />
      {!percentiles && (
        <p role="status" className="mt-3 text-xs text-muted-foreground">
          Percentiles appear after the simulation completes.
        </p>
      )}
    </Panel>
  );
}

function EmptyState({ message }: { message: string }) {
  return (
    <div
      role="status"
      className="grid min-h-40 place-items-center rounded-xl border border-dashed border-white/10 px-5 text-center text-sm text-muted-foreground"
    >
      {message}
    </div>
  );
}

function QueryStatus({
  label,
  pending,
  error,
  available,
}: {
  label: string;
  pending: boolean;
  error: boolean;
  available: boolean;
}) {
  return (
    <span>
      {label}: {pending ? "loading" : error ? "check source" : available ? "ready" : "not run"}
    </span>
  );
}
