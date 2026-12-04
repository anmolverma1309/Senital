import assert from "node:assert/strict";
import test from "node:test";
import { dispatchFuelSources, optimizeFuelDispatch, type FuelSource } from "./fuel-optimization.ts";

const source: FuelSource = {
  id: "coal",
  label: "Test generator",
  stockMwh: 100,
  maxDispatchMw: 50,
  marginalCostPerMwh: 2,
  efficiencyPercent: 40,
  carbonKgPerMwh: 3,
};

function snapshot(demandMw: number, renewableMw = 0, batteryAvailableMwh = 0) {
  return {
    nationalDemandMw: demandMw,
    nationalRenewableGenerationMw: renewableMw,
    states: [{ energy: { batteryAvailableMwh } }],
  } as unknown as Parameters<typeof optimizeFuelDispatch>[0];
}

test("normal dispatch reports power, interval energy, cost and emissions consistently", () => {
  const result = dispatchFuelSources(20, 1, [source])[0];
  assert.equal(result.recommendedDispatchMw, 20);
  assert.equal(result.dispatchedEnergyMwh, result.recommendedDispatchMw * 1);
  assert.equal(result.stockAfterMwh, 80);
  assert.equal(result.stockUtilizationPercent, 20);

  const optimized = optimizeFuelDispatch(snapshot(20), 1);
  assert.equal(optimized.dispatchDurationHours, 1);
  assert.equal(optimized.dispatchedEnergyMwh, 20);
  assert.equal(
    optimized.estimatedCost,
    optimized.fuel.reduce(
      (sum, item) => sum + item.dispatchedEnergyMwh * item.marginalCostPerMwh,
      0,
    ),
  );
  assert.equal(
    optimized.estimatedCarbonKg,
    optimized.fuel.reduce((sum, item) => sum + item.dispatchedEnergyMwh * item.carbonKgPerMwh, 0),
  );
});

test("deliverable stock limits average power by stock divided by duration", () => {
  const result = dispatchFuelSources(20, 2, [{ ...source, stockMwh: 10 }])[0];
  assert.equal(result.recommendedDispatchMw, 5);
  assert.equal(result.dispatchedEnergyMwh, 10);
  assert.equal(result.stockAfterMwh, 0);
});

test("generator capacity limits dispatch", () => {
  const result = dispatchFuelSources(20, 1, [{ ...source, maxDispatchMw: 3 }])[0];
  assert.equal(result.recommendedDispatchMw, 3);
  assert.equal(result.dispatchedEnergyMwh, 3);
});

test("zero net demand produces zero dispatch, energy and cost", () => {
  const result = optimizeFuelDispatch(snapshot(10, 10), 1);
  assert.equal(result.requiredDispatchMw, 0);
  assert.equal(result.optimizedDispatchMw, 0);
  assert.equal(result.dispatchedEnergyMwh, 0);
  assert.equal(result.estimatedCost, 0);
  assert.equal(result.estimatedCarbonKg, 0);
});

test("energy-based cost and emissions scale with interval duration", () => {
  const oneHour = dispatchFuelSources(10, 1, [source])[0];
  const twoHours = dispatchFuelSources(10, 2, [source])[0];
  assert.equal(oneHour.dispatchedEnergyMwh, 10);
  assert.equal(twoHours.dispatchedEnergyMwh, 20);
  assert.equal(
    twoHours.dispatchedEnergyMwh * source.marginalCostPerMwh,
    2 * oneHour.dispatchedEnergyMwh * source.marginalCostPerMwh,
  );
  assert.equal(
    twoHours.dispatchedEnergyMwh * source.carbonKgPerMwh,
    2 * oneHour.dispatchedEnergyMwh * source.carbonKgPerMwh,
  );
  const oneHourResult = optimizeFuelDispatch(snapshot(10), 1);
  const twoHourResult = optimizeFuelDispatch(snapshot(10), 2);
  assert.equal(twoHourResult.estimatedCost, 2 * oneHourResult.estimatedCost);
  assert.equal(twoHourResult.estimatedCarbonKg, 2 * oneHourResult.estimatedCarbonKg);
});

test("invalid duration, demand, stock and capacity fail explicitly", () => {
  for (const duration of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => dispatchFuelSources(1, duration, [source]), /duration/i);
  }
  for (const demand of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => dispatchFuelSources(demand, 1, [source]), /dispatch/i);
  }
  assert.throws(() => dispatchFuelSources(1, 1, [{ ...source, stockMwh: -1 }]), /stock/i);
  assert.throws(
    () => dispatchFuelSources(1, 1, [{ ...source, maxDispatchMw: Number.NaN }]),
    /capacity/i,
  );
  assert.throws(() => dispatchFuelSources(1, 1, []), /fuel data/i);
});
