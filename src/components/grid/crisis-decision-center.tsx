import type { CrisisDecisionBalance } from "@/services/crisis-decision-balance";

interface Props {
  readonly balance: CrisisDecisionBalance | null;
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly isFetching: boolean;
  readonly hasSnapshot: boolean;
  readonly guidedScenarioActive: boolean;
  readonly onLoadGuidedScenario: () => void;
  readonly onRetry: () => void;
  readonly snapshotAt?: string;
}

export function CrisisDecisionCenter({
  balance,
  isLoading,
  isError,
  isFetching,
  hasSnapshot,
  guidedScenarioActive,
  onLoadGuidedScenario,
  onRetry,
  snapshotAt,
}: Props) {
  return (
    <section className="panel min-w-0 space-y-3 p-4" aria-labelledby="decision-center-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="hud-label">PRE-CRISIS INTELLIGENCE · SIMULATED</div>
          <h2 id="decision-center-title" className="text-lg font-display font-semibold">
            Demand, supply &amp; battery response
          </h2>
          <p className="mt-1 max-w-3xl text-xs leading-relaxed text-muted-foreground sm:text-sm">
            One-hour comparison from modeled grid inputs. Estimates are not verified telemetry,
            calibrated probabilities, or operational dispatch instructions.
          </p>
        </div>
        <div className="flex w-full flex-col gap-2 sm:w-auto sm:items-end">
          <button
            type="button"
            onClick={onLoadGuidedScenario}
            className="rounded-md border border-amber-400/40 bg-amber-400/10 px-3 py-1.5 text-left text-xs text-amber-100 hover:bg-amber-400/15"
          >
            Run guided simulated scenario
            <span className="mt-1 block text-xs text-muted-foreground">
              Applies a local preset to the existing scenario controls.
            </span>
          </button>
          {snapshotAt && Number.isFinite(new Date(snapshotAt).getTime()) && (
            <span className="text-xs text-muted-foreground">
              Modeled snapshot · {new Date(snapshotAt).toLocaleString()}
            </span>
          )}
        </div>
      </div>

      {guidedScenarioActive && (
        <p className="w-fit rounded border border-amber-400/40 bg-amber-400/10 px-2 py-1 text-xs text-amber-100">
          GUIDED SIMULATED SCENARIO ACTIVE
        </p>
      )}
      {isLoading && (
        <p role="status" className="text-sm text-muted-foreground">
          Loading modeled snapshot. No balance is shown until valid model inputs arrive.
        </p>
      )}
      {isFetching && !isLoading && balance && !isError && (
        <p role="status" className="text-sm text-muted-foreground">
          Refreshing modeled inputs; showing the last available values.
        </p>
      )}
      {isError && balance && (
        <div
          role="status"
          className="rounded border border-amber-500/30 p-3 text-sm text-amber-200"
        >
          Snapshot refresh failed. The displayed model snapshot may be stale.
          <button type="button" onClick={onRetry} className="ml-3 underline">
            Retry snapshot
          </button>
        </div>
      )}
      {isError && !balance && (
        <MissingSnapshot onRetry={onRetry} detail="Snapshot not loaded. No balance was calculated." />
      )}
      {!isLoading && !isError && !balance && (
        <MissingSnapshot
          onRetry={onRetry}
          detail={
            hasSnapshot
              ? "Snapshot inputs are incomplete or malformed. No balance was calculated."
              : "No modeled snapshot was loaded. No balance was calculated."
          }
        />
      )}
      {balance && (
        <div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2">
          <BalanceCard
            title="Before battery response"
            demand={balance.demandMw}
            supply={balance.nonStorageSupplyMw}
            unmet={balance.baselineUnmetDemandMw}
          />
          <BalanceCard
            title="With capped battery response"
            demand={balance.demandMw}
            supply={balance.nonStorageSupplyMw + balance.recommendedBatteryDispatchMw}
            unmet={balance.recommendedUnmetDemandMw}
          />
          <div className="min-w-0 rounded-md border border-border/70 p-3 text-xs leading-relaxed md:col-span-2 sm:text-sm">
            Battery output is capped at {formatGw(balance.batteryPowerLimitMw)} GW by modeled stored
            energy over the existing four-hour discharge window. The comparison interval is one hour
            ({balance.recommendedBatteryEnergyMwh.toFixed(1)} MWh dispatched in this scenario).
          </div>
        </div>
      )}
    </section>
  );
}

function BalanceCard({
  title,
  demand,
  supply,
  unmet,
}: {
  title: string;
  demand: number;
  supply: number;
  unmet: number;
}) {
  const scale = Math.max(demand, supply, 1);
  return (
    <article className="min-w-0 rounded-md border border-border/70 p-3">
      <h3 className="text-xs font-medium sm:text-sm">{title}</h3>
      <div
        role="img"
        aria-label={`${title}: demand ${Math.round(demand)} MW, supply ${Math.round(supply)} MW, unmet demand ${Math.round(unmet)} MW`}
        className="mt-2 space-y-2"
      >
        <Bar label="Demand" value={demand} scale={scale} color="bg-amber-400" />
        <Bar label="Available supply" value={supply} scale={scale} color="bg-cyan-400" />
      </div>
      <dl className="mt-3 grid min-w-0 grid-cols-1 gap-2 text-xs sm:grid-cols-3 sm:gap-1.5 sm:text-sm">
        <Metric label="Demand" value={`${formatGw(demand)} GW`} />
        <Metric label="Supply" value={`${formatGw(supply)} GW`} />
        <Metric label="Shortfall" value={`${formatGw(unmet)} GW`} />
      </dl>
    </article>
  );
}

function Bar({
  label,
  value,
  scale,
  color,
}: {
  label: string;
  value: number;
  scale: number;
  color: string;
}) {
  return (
    <div className="grid min-w-0 grid-cols-[minmax(84px,auto)_minmax(0,1fr)_minmax(68px,auto)] items-center gap-1.5 text-[11px] sm:gap-2 sm:text-xs">
      <span className="break-words">{label}</span>
      <div className="h-2 overflow-hidden rounded bg-muted" aria-hidden="true">
        <div
          className={`h-full ${color}`}
          style={{ width: `${Math.max(0, Math.min(100, (value / scale) * 100))}%` }}
        />
      </div>
      <span className="whitespace-nowrap text-right font-mono tabular-nums">
        {formatGw(value)} GW
      </span>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-mono tabular-nums">{value}</dd>
    </div>
  );
}

function MissingSnapshot({ onRetry, detail }: { onRetry: () => void; detail: string }) {
  return (
    <div role="status" className="rounded border border-amber-500/30 p-3 text-sm text-amber-200">
      <p>{detail}</p>
      <button
        type="button"
        onClick={onRetry}
        className="mt-2 rounded border border-amber-300/40 px-3 py-1 text-xs hover:bg-amber-400/10"
      >
        Retry snapshot
      </button>
    </div>
  );
}

function formatGw(mw: number): string {
  return (mw / 1_000).toFixed(3);
}
