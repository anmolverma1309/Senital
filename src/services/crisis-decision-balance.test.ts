import assert from "node:assert/strict";
import test from "node:test";
import {
  aggregateCrisisDecisionBase,
  applyGuidedScenario,
  calculateCrisisDecisionBalance,
  GUIDED_SCENARIO_CONTROLS,
  type CrisisDecisionEnergyState,
  type CrisisDecisionBase,
} from "./crisis-decision-balance.ts";

const base: CrisisDecisionBase = {
  demandMw: 6_500,
  solarGenerationMw: 2_500,
  windGenerationMw: 1_800,
  hydroGenerationMw: 700,
  dispatchableCapacityMw: 4_800,
  batteryEnergyMwh: 1_200,
};

test("guided preset deterministically updates the existing controls", () => {
  const initial = { heat: 2, surge: 8, wind: 10, solar: 8, batt: 92, gas: 1.5, tx: 0 };
  const first = applyGuidedScenario(initial);
  const second = applyGuidedScenario(initial);
  assert.deepEqual(first, second);
  assert.deepEqual(first, { heat: 6, surge: 24, wind: 25, solar: 20, batt: 65, gas: 3, tx: 2 });
  assert.deepEqual(initial, { heat: 2, surge: 8, wind: 10, solar: 8, batt: 92, gas: 1.5, tx: 0 });
});

test("guided controls produce a capped battery response from explicit capacity", () => {
  const result = calculateCrisisDecisionBalance(base, GUIDED_SCENARIO_CONTROLS);
  assert.equal(result.demandMw, 8_060);
  assert.equal(result.nonStorageSupplyMw, 5_850);
  assert.equal(result.baselineUnmetDemandMw, 2_210);
  assert.equal(result.availableBatteryEnergyMwh, 780);
  assert.equal(result.batteryPowerLimitMw, 195);
  assert.equal(result.recommendedBatteryDispatchMw, 195);
  assert.equal(result.recommendedBatteryEnergyMwh, 195);
  assert.equal(result.recommendedUnmetDemandMw, 2_015);
});

test("aggregate rejects missing, negative and non-finite model values", () => {
  assert.equal(aggregateCrisisDecisionBase([]), null);
  assert.equal(aggregateCrisisDecisionBase([null]), null);
  const energy = {
    estimatedDemandMw: base.demandMw,
    solarGenerationMw: base.solarGenerationMw,
    windGenerationMw: base.windGenerationMw,
    hydroEstimateMw: base.hydroGenerationMw,
    dispatchableCapacityMw: base.dispatchableCapacityMw,
    batteryAvailableMwh: base.batteryEnergyMwh,
  };
  assert.equal(
    aggregateCrisisDecisionBase([{ ...energy, dispatchableCapacityMw: Number.NaN }]),
    null,
  );
  assert.equal(aggregateCrisisDecisionBase([{ ...energy, batteryAvailableMwh: -1 }]), null);
  const { dispatchableCapacityMw: _missing, ...incomplete } = energy;
  assert.equal(
    aggregateCrisisDecisionBase([incomplete as unknown as CrisisDecisionEnergyState]),
    null,
  );
});
