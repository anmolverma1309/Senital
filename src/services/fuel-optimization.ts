import type { getNationalGridSnapshot } from "./grid-snapshot";

type NationalGridSnapshot = Awaited<ReturnType<typeof getNationalGridSnapshot>>;

export type FuelSource = {
  readonly id: "coal" | "gas" | "diesel" | "biomass";
  readonly label: string;
  /** Modeled deliverable electrical energy (MWh), not raw fuel-input energy. */
  readonly stockMwh: number;
  readonly maxDispatchMw: number;
  /** Currency per MWh of electrical output. */
  readonly marginalCostPerMwh: number;
  /** Legacy metadata retained for compatibility; not applied to deliverable stock. */
  readonly efficiencyPercent: number;
  /** Emissions per MWh of electrical output. */
  readonly carbonKgPerMwh: number;
};

export type FuelDispatch = FuelSource & {
  readonly recommendedDispatchMw: number;
  readonly dispatchedEnergyMwh: number;
  readonly stockAfterMwh: number;
  readonly stockUtilizationPercent: number;
};

export type FuelOptimizationResult = {
  readonly modeledAt: string;
  readonly dispatchDurationHours: number;
  readonly requiredDispatchMw: number;
  readonly optimizedDispatchMw: number;
  readonly dispatchedEnergyMwh: number;
  readonly estimatedCost: number;
  readonly estimatedCarbonKg: number;
  readonly fuel: readonly FuelDispatch[];
};

// Explicitly modeled stock, expressed as energy-equivalent MWh so the dashboard never implies live tonnes.
export const MODELED_FUEL_STOCK: readonly FuelSource[] = [
  {
    id: "coal",
    label: "Coal",
    stockMwh: 18_400,
    maxDispatchMw: 4_200,
    marginalCostPerMwh: 3_900,
    efficiencyPercent: 38,
    carbonKgPerMwh: 820,
  },
  {
    id: "gas",
    label: "Natural Gas",
    stockMwh: 6_200,
    maxDispatchMw: 2_500,
    marginalCostPerMwh: 5_600,
    efficiencyPercent: 52,
    carbonKgPerMwh: 490,
  },
  {
    id: "biomass",
    label: "Biomass",
    stockMwh: 2_800,
    maxDispatchMw: 700,
    marginalCostPerMwh: 4_800,
    efficiencyPercent: 30,
    carbonKgPerMwh: 230,
  },
  {
    id: "diesel",
    label: "Diesel",
    stockMwh: 1_450,
    maxDispatchMw: 450,
    marginalCostPerMwh: 9_800,
    efficiencyPercent: 40,
    carbonKgPerMwh: 730,
  },
];

/**
 * Prototype contract: dispatch power is average MW over the explicit interval;
 * stock is deliverable electrical MWh. Current UI callers pass a one-hour interval.
 */
export function optimizeFuelDispatch(
  snapshot: NationalGridSnapshot,
  dispatchDurationHours: number,
): FuelOptimizationResult {
  const demandMw = snapshot.nationalDemandMw;
  const renewableMw = snapshot.nationalRenewableGenerationMw;
  const batteryMw = snapshot.states.reduce(
    (sum, state) => sum + state.energy.batteryAvailableMwh / 4,
    0,
  );
  assertNonNegativeFinite("Demand", demandMw);
  assertNonNegativeFinite("Renewable generation", renewableMw);
  const batteryEnergyMwh = snapshot.states.reduce((sum, state) => {
    assertNonNegativeFinite("Battery available energy", state.energy.batteryAvailableMwh);
    return sum + state.energy.batteryAvailableMwh;
  }, 0);
  assertNonNegativeFinite("Total battery available energy", batteryEnergyMwh);
  if (!Number.isFinite(dispatchDurationHours) || dispatchDurationHours <= 0) {
    throw new RangeError("Dispatch duration must be a finite number greater than zero.");
  }
  const dispatchableNeedMw = Math.max(0, demandMw - renewableMw - batteryMw);
  const fuel = dispatchFuelSources(dispatchableNeedMw, dispatchDurationHours, MODELED_FUEL_STOCK);

  const optimizedDispatchMw = fuel.reduce((sum, source) => sum + source.recommendedDispatchMw, 0);
  const dispatchedEnergyMwh = fuel.reduce((sum, source) => sum + source.dispatchedEnergyMwh, 0);
  return {
    modeledAt: new Date().toISOString(),
    dispatchDurationHours,
    requiredDispatchMw: round(dispatchableNeedMw),
    optimizedDispatchMw,
    dispatchedEnergyMwh,
    estimatedCost: round(
      fuel.reduce((sum, source) => sum + source.dispatchedEnergyMwh * source.marginalCostPerMwh, 0),
    ),
    estimatedCarbonKg: round(
      fuel.reduce((sum, source) => sum + source.dispatchedEnergyMwh * source.carbonKgPerMwh, 0),
    ),
    fuel,
  };
}

/** Cost-first dispatch with an explicit interval; stock is deliverable electrical energy. */
export function dispatchFuelSources(
  requiredDispatchMw: number,
  dispatchDurationHours: number,
  sources: readonly FuelSource[],
): FuelDispatch[] {
  assertNonNegativeFinite("Required dispatch", requiredDispatchMw);
  if (!Number.isFinite(dispatchDurationHours) || dispatchDurationHours <= 0) {
    throw new RangeError("Dispatch duration must be a finite number greater than zero.");
  }
  if (sources.length === 0) throw new RangeError("Fuel data must contain at least one source.");
  let remainingMw = requiredDispatchMw;
  return [...sources]
    .sort((a, b) => a.marginalCostPerMwh - b.marginalCostPerMwh)
    .map((source) => {
      assertNonNegativeFinite(`${source.label} stock`, source.stockMwh);
      assertNonNegativeFinite(`${source.label} capacity`, source.maxDispatchMw);
      assertNonNegativeFinite(`${source.label} marginal cost`, source.marginalCostPerMwh);
      assertNonNegativeFinite(`${source.label} carbon intensity`, source.carbonKgPerMwh);
      if (
        !Number.isFinite(source.efficiencyPercent) ||
        source.efficiencyPercent < 0 ||
        source.efficiencyPercent > 100
      ) {
        throw new RangeError(`${source.label} efficiency must be finite and between 0 and 100.`);
      }
      const dispatchMw = Math.min(
        source.maxDispatchMw,
        source.stockMwh / dispatchDurationHours,
        remainingMw,
      );
      const dispatchedEnergyMwh = dispatchMw * dispatchDurationHours;
      remainingMw -= dispatchMw;
      return {
        ...source,
        recommendedDispatchMw: dispatchMw,
        dispatchedEnergyMwh,
        stockAfterMwh: source.stockMwh - dispatchedEnergyMwh,
        stockUtilizationPercent:
          source.stockMwh > 0 ? round((dispatchedEnergyMwh / source.stockMwh) * 100) : 0,
      };
    });
}

export function calculateEnergyMix(snapshot: NationalGridSnapshot, fuel: FuelOptimizationResult) {
  const solar = snapshot.states.reduce((sum, state) => sum + state.energy.solarGenerationMw, 0);
  const wind = snapshot.states.reduce((sum, state) => sum + state.energy.windGenerationMw, 0);
  const hydro = snapshot.states.reduce((sum, state) => sum + state.energy.hydroEstimateMw, 0);
  const battery = snapshot.states.reduce(
    (sum, state) => sum + state.energy.batteryAvailableMwh / 4,
    0,
  );
  const thermal = fuel.optimizedDispatchMw;
  return [
    { name: "Solar", mw: round(solar), group: "Renewable" },
    { name: "Wind", mw: round(wind), group: "Renewable" },
    { name: "Hydro", mw: round(hydro), group: "Renewable" },
    { name: "Battery", mw: round(battery), group: "Storage" },
    {
      name: "Coal",
      mw: fuel.fuel.find((x) => x.id === "coal")?.recommendedDispatchMw ?? 0,
      group: "Fuel",
    },
    {
      name: "Gas",
      mw: fuel.fuel.find((x) => x.id === "gas")?.recommendedDispatchMw ?? 0,
      group: "Fuel",
    },
    {
      name: "Biomass",
      mw: fuel.fuel.find((x) => x.id === "biomass")?.recommendedDispatchMw ?? 0,
      group: "Other",
    },
    {
      name: "Diesel",
      mw: fuel.fuel.find((x) => x.id === "diesel")?.recommendedDispatchMw ?? 0,
      group: "Fuel",
    },
  ];
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

function assertNonNegativeFinite(label: string, value: number): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${label} must be a finite, nonnegative number.`);
  }
}
