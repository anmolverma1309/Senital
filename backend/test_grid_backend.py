import unittest
from dataclasses import replace

from grid_backend import (
    FUEL_STOCK,
    FuelSource,
    model_benchmark,
    optimize_fuel_dispatch,
    reserve_margin,
    run_module_checks,
    solar_generation,
)


class GridBackendTests(unittest.TestCase):
    def test_solar_generation_is_bounded(self):
        self.assertEqual(solar_generation(2500, 0), 0)
        self.assertEqual(solar_generation(2500, 100), 2500)

    def test_reserve_margin(self):
        self.assertAlmostEqual(reserve_margin(110, 100), 10.0)

    def test_fuel_stock_is_never_negative(self):
        result = optimize_fuel_dispatch(7000, 1500, 500, 1.0)
        for source in result["dispatch"]:
            self.assertGreaterEqual(source["stock_after_mwh"], 0)

    def test_fuel_dispatch_is_cost_ordered(self):
        result = optimize_fuel_dispatch(7000, 1000, 0, 1.0)
        used = [x for x in result["dispatch"] if x["recommended_dispatch_mw"] > 0]
        costs = [x["marginal_cost_per_mwh"] for x in used]
        self.assertEqual(costs, sorted(costs))

    def test_fuel_dispatch_uses_one_hour_energy_cost_and_emissions_contract(self):
        result = optimize_fuel_dispatch(20, 0, 0, 1.0, (replace(FUEL_STOCK[0], stock_mwh=100, max_dispatch_mw=50),))
        row = result["dispatch"][0]
        self.assertEqual(row["recommended_dispatch_mw"], 20)
        self.assertEqual(row["dispatched_energy_mwh"], 20)
        self.assertEqual(row["stock_after_mwh"], 80)
        self.assertEqual(result["estimated_cost"], 20 * row["marginal_cost_per_mwh"])
        self.assertEqual(result["estimated_carbon_kg"], 20 * row["carbon_kg_per_mwh"])

    def test_shared_contract_example_matches_typescript_fixture(self):
        source = FuelSource("Test generator", 100, 50, 2, 40, 3)
        result = optimize_fuel_dispatch(20, 0, 0, 1.0, (source,))
        row = result["dispatch"][0]
        self.assertEqual(row["recommended_dispatch_mw"], 20)
        self.assertEqual(row["dispatched_energy_mwh"], 20)
        self.assertEqual(row["stock_after_mwh"], 80)
        self.assertEqual(result["estimated_cost"], 40)
        self.assertEqual(result["estimated_carbon_kg"], 60)

    def test_stock_limits_dispatch_over_duration(self):
        source = replace(FUEL_STOCK[0], stock_mwh=10, max_dispatch_mw=50)
        result = optimize_fuel_dispatch(20, 0, 0, 2.0, (source,))
        row = result["dispatch"][0]
        self.assertEqual(row["recommended_dispatch_mw"], 5)
        self.assertEqual(row["dispatched_energy_mwh"], 10)
        self.assertEqual(row["stock_after_mwh"], 0)

    def test_cost_and_emissions_scale_with_dispatch_duration(self):
        source = replace(FUEL_STOCK[0], stock_mwh=100, max_dispatch_mw=50)
        one_hour = optimize_fuel_dispatch(10, 0, 0, 1.0, (source,))
        two_hours = optimize_fuel_dispatch(10, 0, 0, 2.0, (source,))
        self.assertEqual(two_hours["estimated_cost"], 2 * one_hour["estimated_cost"])
        self.assertEqual(two_hours["estimated_carbon_kg"], 2 * one_hour["estimated_carbon_kg"])

    def test_capacity_limits_dispatch_and_zero_demand_is_zero(self):
        source = replace(FUEL_STOCK[0], stock_mwh=100, max_dispatch_mw=3)
        limited = optimize_fuel_dispatch(20, 0, 0, 1.0, (source,))
        self.assertEqual(limited["optimized_dispatch_mw"], 3)
        self.assertEqual(limited["dispatched_energy_mwh"], 3)
        zero = optimize_fuel_dispatch(10, 10, 0, 1.0, (source,))
        self.assertEqual(zero["optimized_dispatch_mw"], 0)
        self.assertEqual(zero["dispatched_energy_mwh"], 0)
        self.assertEqual(zero["estimated_cost"], 0)

    def test_invalid_duration_and_numeric_inputs_are_rejected(self):
        for duration in (0, -1, float("nan"), float("inf")):
            with self.subTest(duration=duration), self.assertRaises(ValueError):
                optimize_fuel_dispatch(1, 0, 0, duration)
        for demand in (-1, float("nan"), float("inf")):
            with self.subTest(demand=demand), self.assertRaises(ValueError):
                optimize_fuel_dispatch(demand, 0, 0, 1)
        with self.assertRaises(ValueError):
            optimize_fuel_dispatch(1, 0, 0, 1, (replace(FUEL_STOCK[0], stock_mwh=-1),))

    def test_math_model_beats_ml_counterfactual(self):
        benchmark = model_benchmark()
        self.assertGreater(
            benchmark["mathematical_accuracy_percent"],
            benchmark["ml_accuracy_percent"],
        )
        self.assertGreater(
            benchmark["mathematical_lead_time_hours"],
            benchmark["ml_lead_time_hours"],
        )

    def test_all_module_checks_pass(self):
        checks = run_module_checks()
        self.assertTrue(checks)
        self.assertTrue(all(item["status"] == "PASS" for item in checks))


if __name__ == "__main__":
    unittest.main(verbosity=2)
