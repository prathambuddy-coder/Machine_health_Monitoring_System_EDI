import os
import tempfile
import time
import unittest

tmp = tempfile.TemporaryDirectory()
os.environ["MONITOR_DATA"] = tmp.name
os.environ["DEVICE_API_KEY"] = "test-device"
from fastapi.testclient import TestClient
from .app import app
from .analysis import simulate


class MonitorTest(unittest.TestCase):
    def test_zen_fault_configuration(self):
        url = "/api/zen/fault"
        with TestClient(app) as client:
            initial = client.get(url).json()
            self.assertEqual(initial["changes"], {})
            for preset, component, props in (
                ("Overheating", "22", {"T": 55}), ("Excess vibration", "17", {"vib": 0.15}),
                ("Supply sag", "53", {"V": 8}), ("Supply surge", "53", {"V": 16}),
                ("Supply cut", "53", {"on": False}), ("Grid blackout", "70", {"on": False}),
                ("Grid undervoltage", "70", {"V": 180}), ("Grid overvoltage", "70", {"V": 265}),
            ):
                result = client.post(url, json={"preset": preset}).json()
                self.assertEqual(result["changes"], {component: props})
            combined = client.post(url, json={"preset": "Combined DC fault"}).json()
            self.assertEqual(set(combined["changes"]), {"17", "22", "53"})
            for target, component in zip(["M-002", "M-003", "M-004"], ["65", "68", "69"]):
                for preset, props in [("Load overload", {"kind": "rice"}), ("Load drop", {"on": False})]:
                    result = client.post(url, json=dict(preset=preset, target=target)).json()
                    self.assertEqual(result["changes"], {component: props})
            cmd = dict(preset="Custom", target="M-003", custom=dict(on=False, kind="kettle", grid_v=200))
            active = client.post(url, json=cmd).json()
            self.assertEqual(active["changes"], {"68": {"on": False, "kind": "kettle"}, "70": {"V": 200}})
            self.assertNotEqual(initial["revision"], active["revision"])
            for invalid in [dict(preset="Unknown"), dict(preset="Load drop"), dict(preset="Custom"),
                            dict(preset="Custom", custom={"grid_v": 400}), dict(cmd, target="M-001")]:
                self.assertEqual(client.post(url, json=invalid).status_code, 422)
            self.assertEqual(client.get(url).json(), active)
            clear = client.post(url + "/clear").json()
            self.assertEqual(clear["changes"], {})
            self.assertNotEqual(clear["revision"], active["revision"])
            client.post(url, json=cmd)
        with TestClient(app) as client:
            self.assertEqual(client.get(url).json()["preset"], "Nominal")

    def test_monitoring_workflow(self):
        with TestClient(app) as client:
            state = client.get("/api/state").json()
            self.assertGreater(len(state["rows"]), 100)
            self.assertFalse(client.get("/api/state?mode=hardware").json()["rows"])
            p = simulate(1, time.time(), "Normal operation", 0).model_dump(mode="json")
            headers = {"X-API-Key": "test-device"}
            self.assertEqual(
                client.post("/api/sensors/ingest", json=p).status_code, 403
            )
            client.post("/api/calibration/start?mode=hardware")
            for n in range(60):
                p["sequence_id"] = n
                p["timestamp"] = None
                self.assertTrue(
                    client.post("/api/sensors/ingest", json=p, headers=headers).json()[
                        "accepted"
                    ]
                )
            self.assertTrue(
                client.post("/api/sensors/ingest", json=p, headers=headers).json()[
                    "duplicate"
                ]
            )
            self.assertTrue(
                client.post("/api/ml/train?mode=hardware").json()["trained"]
            )
            p.update(sequence_id=60, temperature_c=68)
            client.post("/api/sensors/ingest", json=p, headers=headers)
            self.assertEqual(
                client.get("/api/health/latest?mode=hardware").json()["condition"],
                "Critical",
            )
            a = client.get("/api/alerts/active?mode=hardware").json()[0]
            for action in ("acknowledge", "resolve"):
                self.assertEqual(
                    client.patch(
                        f"/api/alerts/{a['id']}/{action}?mode=hardware"
                    ).status_code,
                    200,
                )
            p.update(sequence_id=61)
            p["sensor_status"]["ds18b20"] = False
            client.post("/api/sensors/ingest", json=p, headers=headers)
            self.assertIsNone(
                client.get("/api/sensors/latest?mode=hardware").json()["health"]
            )
            self.assertEqual(
                client.post("/api/ai/decision").json()["source"], "Rule-based fallback"
            )
            with client.websocket_connect("/ws/live") as ws:
                self.assertEqual(ws.receive_json()["type"], "telemetry")
            self.assertTrue(
                client.get("/api/reports/export/pdf").content.startswith(b"%PDF")
            )
            self.assertIn("temperature_c", client.get("/api/reports/export/csv").text)
            zen_key = (
                os.path.join(tmp.name, "zen-bridge.key")
            )
            with open(zen_key, encoding="ascii") as f:
                zen_token = f.read()
            zp = {
                "machine_id": "M-001",
                "device_id": "ZEN-ESP32",
                "sequence_id": 100,
                "simulation_seconds": 1.25,
                "run_id": "test-run-1",
                "voltage_v": 12.0,
                "current_ma": 12.0,
                "temperature_c": 28.0,
                "vibration_rms": 0.017,
                "acceleration_x": 0.0,
                "acceleration_y": 0.0,
                "acceleration_z": 9.81,
                "sensor_status": {"ina219": True, "mpu6050": True, "ds18b20": True},
            }
            self.assertEqual(client.post("/api/zen/ingest", json=zp).status_code, 403)
            self.assertTrue(
                client.post(
                    "/api/zen/ingest", json=zp, headers={"X-API-Key": zen_token}
                ).json()["accepted"]
            )
            self.assertEqual(
                len(client.get("/api/state?mode=zen").json()["rows"]), 1
            )
            ac_pkt = {
                "machine_id": "M-002",
                "device_id": "ZEN-AC-65",
                "machine_name": 'AC Load 1 · LED TV 43"',
                "machine_spec": "230 V 50 Hz · 100 W · Active",
                "sequence_id": 200,
                "simulation_seconds": 1.0,
                "run_id": "ac-run-1",
                "voltage_v": 230.0,
                "current_ma": 475.0,
                "power_w": 109.25,
                "sensor_status": {"ac_meter": True},
            }
            client.post(
                "/api/calibration/start?mode=zen&machine_id=M-002"
            )
            for n in range(60):
                ac_pkt["sequence_id"] = 200 + n
                ac_pkt["simulation_seconds"] = 1.0 + n * 0.5
                self.assertTrue(
                    client.post(
                        "/api/zen/ingest",
                        json=ac_pkt,
                        headers={"X-API-Key": zen_token},
                    ).json()["accepted"]
                )
            self.assertTrue(
                client.post("/api/ml/train?mode=zen&machine_id=M-002").json()[
                    "trained"
                ]
            )
            ac_pkt["sequence_id"] = 260
            ac_pkt["simulation_seconds"] = 31.0
            ac_pkt["power_w"] = 109.25
            client.post(
                "/api/zen/ingest", json=ac_pkt, headers={"X-API-Key": zen_token}
            )
            st_m2 = client.get("/api/state?mode=zen&machine_id=M-002").json()
            self.assertEqual(st_m2["latest"]["condition"], "Normal")
            self.assertEqual(len(st_m2["machines"]), 4)
