import { BATTERY_DISCHARGE_DURATION_HOURS } from "./energy-model.ts";

/** One-hour illustrative power comparison; no dispatch command is produced. */
export const DISPATCH_INTERVAL_HOURS = 1;

export interface CrisisDecisionBase {
  readonly demandMw: number;
  readonly solarGenerationMw: number;
  readonly windGenerationMw: number;
  readonly hydroGenerationMw: number;
  readonly dispatchableCapacityMw: number;
  readonly batteryEnergyMwh: number;
}

export interface CrisisDecisionEnergyState {
  readonly estimatedDemandMw: number;
  readonly solarGenerationMw: number;
  readonly windGenerationMw: number;
  readonly hydroEstimateMw: number;
  readonly dispatchableCapacityMw: number;
  readonly batteryAvailableMwh: number;
}

export interface CrisisDecisionControls {
  readonly demandSurgePct: number;
  readonly solarFailurePct: number;
  readonly windFailurePct: number;
  readonly gasOutageGw: number;
  readonly batteryAvailabilityPct: number;
}

export const GUIDED_SCENARIO_CONTROLS: CrisisDecisionControls = Object.freeze({
  demandSurgePct: 24,
  solarFailurePct: 20,
  windFailurePct: 25,
  gasOutageGw: 3,
  batteryAvailabilityPct: 65,
});

export const GUIDED_SCENARIO_KNOBS: Readonly<Record<string, number>> = Object.freeze({
  heat: 6,
  surge: GUIDED_SCENARIO_CONTROLS.demandSurgePct,
  wind: GUIDED_SCENARIO_CONTROLS.windFailurePct,
  solar: GUIDED_SCENARIO_CONTROLS.solarFailurePct,
  batt: GUIDED_SCENARIO_CONTROLS.batteryAvailabilityPct,
  gas: GUIDED_SCENARIO_CONTROLS.gasOutageGw,
  tx: 2,
});

/** Applies the preset to the existing controls without mutating their current state. */
export function applyGuidedScenario<T extends Record<string, number>>(current: T): T {
  return { ...current, ...GUIDED_SCENARIO_KNOBS };
}

export interface CrisisDecisionBalance {
  readonly demandMw: number;
  readonly nonStorageSupplyMw: number;
  readonly availableBatteryEnergyMwh: number;
  readonly batteryPowerLimitMw: number;
  readonly baselineUnmetDemandMw: number;
  readonly recommendedBatteryDispatchMw: number;
  readonly recommendedBatteryEnergyMwh: number;
  readonly recommendedUnmetDemandMw: number;
}

/** Incomplete or malformed snapshots return null so they cannot appear as balanced. */
export function aggregateCrisisDecisionBase(
  states: readonly (CrisisDecisionEnergyState | null | undefined)[],
): CrisisDecisionBase | null {
  if (states.length === 0) return null;
  const totals: CrisisDecisionBase = {
    demandMw: 0,
    solarGenerationMw: 0,
    windGenerationMw: 0,
    hydroGenerationMw: 0,
    dispatchableCapacityMw: 0,
    batteryEnergyMwh: 0,
  };
  const keys = Object.keys(totals) as (keyof CrisisDecisionBase)[];
  const mutable = { ...totals };

  for (const state of states) {
    if (!state) return null;
    for (const key of keys) {
      const value = state[energyFieldForBase[key]];
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
      mutable[key] += value;
    }
  }
  if (Object.values(mutable).some((value) => !Number.isFinite(value))) return null;
  return mutable;
}

const energyFieldForBase: Record<keyof CrisisDecisionBase, keyof CrisisDecisionEnergyState> = {
  demandMw: "estimatedDemandMw",
  solarGenerationMw: "solarGenerationMw",
  windGenerationMw: "windGenerationMw",
  hydroGenerationMw: "hydroEstimateMw",
  dispatchableCapacityMw: "dispatchableCapacityMw",
  batteryEnergyMwh: "batteryAvailableMwh",
};

export function calculateCrisisDecisionBalance(
  base: CrisisDecisionBase,
  controls: CrisisDecisionControls,
): CrisisDecisionBalance {
  for (const [name, value] of Object.entries(base)) {
    if (!Number.isFinite(value) || value < 0) throw new RangeError(`Invalid base ${name}.`);
  }
  for (const [name, value] of Object.entries(controls)) {
    if (!Number.isFinite(value) || value < 0 || value > 100) {
      throw new RangeError(`Invalid scenario control ${name}.`);
    }
  }
  if (controls.gasOutageGw > 12) throw new RangeError("Gas outage exceeds the supported range.");

  const demandMw = base.demandMw * (1 + controls.demandSurgePct / 100);
  const solarMw = base.solarGenerationMw * (1 - controls.solarFailurePct / 100);
  const windMw = base.windGenerationMw * (1 - controls.windFailurePct / 100);
  const dispatchableMw = Math.max(0, base.dispatchableCapacityMw - controls.gasOutageGw * 1_000);
  const nonStorageSupplyMw = solarMw + windMw + base.hydroGenerationMw + dispatchableMw;
  const availableBatteryEnergyMwh = base.batteryEnergyMwh * (controls.batteryAvailabilityPct / 100);
  const batteryPowerLimitMw = availableBatteryEnergyMwh / BATTERY_DISCHARGE_DURATION_HOURS;
  const baselineUnmetDemandMw = Math.max(0, demandMw - nonStorageSupplyMw);
  const recommendedBatteryDispatchMw = Math.min(baselineUnmetDemandMw, batteryPowerLimitMw);
  const recommendedBatteryEnergyMwh = recommendedBatteryDispatchMw * DISPATCH_INTERVAL_HOURS;
  const recommendedUnmetDemandMw = Math.max(
    0,
    demandMw - nonStorageSupplyMw - recommendedBatteryDispatchMw,
  );

  return {
    demandMw,
    nonStorageSupplyMw,
    availableBatteryEnergyMwh,
    batteryPowerLimitMw,
    baselineUnmetDemandMw,
    recommendedBatteryDispatchMw,
    recommendedBatteryEnergyMwh,
    recommendedUnmetDemandMw,
  };
}
