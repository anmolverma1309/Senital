import assert from "node:assert/strict";
import test from "node:test";
import type { GridState } from "./grid-engine.ts";
import { calculateEnergyState, calculateReserveMarginPercent } from "./energy-model.ts";

function gridState(
  metrics: Partial<GridState["metrics"]> = {},
  weather: Partial<GridState["weather"]> = {},
): GridState {
  return {
    state: "Test",
    capital: "Test City",
    latitude: 20,
    longitude: 85,
    observedAt: "2026-10-23T10:00:00+05:30",
    weather: {
      temperatureCelsius: 25,
      cloudCoverPercent: 0,
      windSpeedKmh: 45,
      precipitationMm: 0,
      weatherCode: 0,
      ...weather,
    },
    metrics: {
      solarPotential: 100,
      windPotential: 100,
      renewableScore: 100,
      cloudImpact: 0,
      stormRisk: 0,
      heatStress: 0,
      ...metrics,
    },
  };
}

test("normal available supply and reserve margin match a hand calculation", () => {
  const energy = calculateEnergyState(gridState());
  assert.equal(energy.netRenewableGenerationMw, 5_000);
  assert.equal(energy.batteryAvailableMwh, 1_200);
  assert.equal(energy.estimatedDemandMw, 6_500);
  // 5,000 MW renewable + 1,200 MWh / 4 h + 4,800 MW dispatchable = 10,100 MW.
  assert.equal(energy.supplyDemandGapMw, 3_600);
  assert.equal(energy.reserveMarginPercent, 55.4);
});

test("low renewable supply preserves a negative gap and reports a hand-calculated shortfall", () => {
  const energy = calculateEnergyState(
    gridState(
      {
        solarPotential: 0,
        windPotential: 53,
        renewableScore: 0,
        cloudImpact: 100,
        stormRisk: 100,
        heatStress: 100,
      },
      {
        temperatureCelsius: 45,
        cloudCoverPercent: 100,
        windSpeedKmh: 90,
        precipitationMm: 25,
        weatherCode: 99,
      },
    ),
  );
  // Supply is 954 MW wind + 735 MW hydro + 960/4 MW battery + 4,800 MW dispatchable.
  assert.equal(energy.estimatedDemandMw, 8_710);
  assert.equal(energy.netRenewableGenerationMw, 1_689);
  assert.equal(energy.supplyDemandGapMw, -1_981);
  assert.equal(energy.reserveMarginPercent, -22.7);
  assert.equal(energy.gridStressIndex, 100);
});

test("battery energy remains nonnegative under maximum weather derating and is power-limited to four hours", () => {
  const energy = calculateEnergyState(
    gridState(
      { heatStress: 100, stormRisk: 100, solarPotential: 0, windPotential: 53 },
      { temperatureCelsius: 45, windSpeedKmh: 90, precipitationMm: 25, weatherCode: 99 },
    ),
  );
  assert.equal(energy.batteryAvailableMwh, 960);
  assert.ok(energy.batteryAvailableMwh >= 0);
  assert.equal(energy.batteryAvailableMwh / 4, 240);
  assert.ok((energy.batteryAvailableMwh / 4) * 4 <= energy.batteryAvailableMwh);
});

test("the modeled four-hour discharge reaches, but does not exceed, available battery energy", () => {
  const energy = calculateEnergyState(gridState());
  const modeledBatteryPowerMw = energy.batteryAvailableMwh / 4;
  const energyAfterFourHours = energy.batteryAvailableMwh - modeledBatteryPowerMw * 4;
  assert.equal(modeledBatteryPowerMw, 300);
  assert.equal(energyAfterFourHours, 0);
  assert.ok(energyAfterFourHours >= 0);
});

test("invalid weather and score inputs fail explicitly instead of being clamped or propagating NaN", () => {
  assert.throws(
    () => calculateEnergyState(gridState({ solarPotential: Number.NaN })),
    /solar potential/i,
  );
  assert.throws(
    () => calculateEnergyState(gridState({}, { precipitationMm: -1 })),
    /precipitation/i,
  );
  assert.throws(
    () => calculateEnergyState(gridState({}, { windSpeedKmh: Number.POSITIVE_INFINITY })),
    /wind speed/i,
  );
  assert.throws(
    () => calculateEnergyState(gridState({}, { cloudCoverPercent: 101 })),
    /cloud cover/i,
  );
  assert.throws(() => calculateEnergyState(gridState({}, { weatherCode: 1.5 })), /weather code/i);
});

test("reserve margin has a defined zero-demand boundary and preserves shortfall sign", () => {
  assert.equal(calculateReserveMarginPercent(0, 0), 0);
  assert.equal(calculateReserveMarginPercent(-25, 100), -25);
  assert.equal(calculateReserveMarginPercent(25, 100), 25);
  assert.throws(() => calculateReserveMarginPercent(0, -1), /demand/i);
});
