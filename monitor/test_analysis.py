import time
import unittest
from unittest.mock import Mock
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

    def test_model_outlier_confirmation(self):
        packet = self.sample("Normal operation")
        model = Mock()
        model.predict.side_effect = [[n] for n in (-1, 1, -1, -1, -1, 1, -1)]
        previous = None
        for i, expected in enumerate(["Normal", "Normal", "Normal", "Normal", "Warning", "Normal", "Critical"]):
            if expected == "Critical":
                packet.temperature_c = 70
            previous = analyze(packet, self.base, previous, self.now + i, model,
                               ml_confirmation_samples=3)
            self.assertEqual(previous["condition"], expected)
            self.assertEqual(previous["ml"] == "Anomaly", expected == "Warning")

        model.predict.side_effect = None
        model.predict.return_value = [-1]
        after_gap = analyze(packet, self.base, previous, self.now + 90, model,
                            ml_confirmation_samples=3)
        self.assertEqual(after_gap["ml_outlier_streak"], 1)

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
