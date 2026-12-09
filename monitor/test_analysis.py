import time
import unittest
from pydantic import ValidationError
from .analysis import NOMINAL, SCENARIOS, analyze, simulate


class AnalysisTest(unittest.TestCase):
    def setUp(self):
        self.base = {k: {"mean": v, "sd": 0} for k, v in NOMINAL.items()}
        self.now = time.time() - 1

    def sample(self, scenario):
        return simulate(1, self.now, scenario, 180)

    def test_scenarios_and_critical_override(self):
        for scenario in SCENARIOS[:7] + ["Recovery", "Sensor disconnection"]:
            with self.subTest(scenario=scenario):
                r = analyze(self.sample(scenario), self.base, None, self.now)
                expected = (
                    "Normal"
                    if scenario in ("Recovery", "Normal operation")
                    else "Unavailable"
                    if scenario == "Sensor disconnection"
                    else "Critical"
                )
                self.assertEqual(r["condition"], expected)

    def test_energy_integration_and_gap(self):
        p = self.sample("Normal operation")
        p.voltage_v, p.current_ma = 12, 500
        r = analyze(p, self.base, None, self.now)
        r = analyze(p, self.base, r, self.now + 60)
        self.assertAlmostEqual(r["energy_wh"], 0.1)
        self.assertAlmostEqual(
            analyze(p, self.base, r, self.now + 180)["energy_wh"], 0.1
        )

    def test_absent_baseline(self):
        r = analyze(self.sample("Normal operation"), {}, None, self.now)
        self.assertIsNone(r["health"])
        self.assertIsNone(r["performance"])

    def test_invalid_data(self):
        p = self.sample("Normal operation")
        for bad in (
            {"current_ma": float("nan")},
            {"vibration_rms": -1},
            {"machine_id": "other"},
            {"timestamp": "2049-01-01T00:00:00Z"},
        ):
            with self.subTest(bad=bad), self.assertRaises(ValidationError):
                type(p).model_validate(p.model_dump() | bad)
