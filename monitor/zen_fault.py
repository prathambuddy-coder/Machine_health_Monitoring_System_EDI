"""Translate a dashboard fault request into edits to Zen circuit components."""

from typing import Literal
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field, model_validator

Target = Literal["M-002", "M-003", "M-004"]
LOAD_IDS = {"M-002": "65", "M-003": "68", "M-004": "69"}


class CustomFault(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    temperature: float | None = Field(None, ge=-55, le=125)
    vibration: float | None = Field(None, ge=0, le=1)
    adapter_v: float | None = Field(None, ge=0, le=16)
    grid_v: float | None = Field(None, ge=0, le=265)
    kind: Literal["tv", "rice", "kettle", "fridge", "aircon", "iron"] | None = None
    on: bool | None = None


PRESETS = {
    "Overheating": {"22": {"T": 55}},
    "Excess vibration": {"17": {"vib": 0.15}},
    "Supply sag": {"53": {"V": 8}},
    "Supply surge": {"53": {"V": 16}},
    "Supply cut": {"53": {"on": False}},
    "Combined DC fault": {"22": {"T": 55}, "17": {"vib": 0.15}, "53": {"V": 8}},
    "Grid undervoltage": {"70": {"V": 180}},
    "Grid overvoltage": {"70": {"V": 265}},
    "Grid blackout": {"70": {"on": False}},
}
LOAD_PRESETS = {"Load overload": {"kind": "rice"}, "Load drop": {"on": False}}


class FaultRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    preset: str
    target: Target | None = None
    custom: CustomFault | None = None

    @model_validator(mode="after")
    def check_request(self):
        if self.preset == "Custom":
            if not self.custom or not self.custom.model_dump(exclude_none=True):
                raise ValueError("Choose at least one custom parameter")
            needs_target = self.custom.kind is not None or self.custom.on is not None
        else:
            if (
                self.custom
                or self.preset not in PRESETS
                and self.preset not in LOAD_PRESETS
            ):
                raise ValueError("Invalid fault preset or custom parameters")
            needs_target = self.preset in LOAD_PRESETS
        if needs_target != (self.target is not None):
            raise ValueError("Select a TV target only for load changes")
        return self

    def configuration(self):
        if self.custom:
            changes = {}
            mappings = [
                ("temperature", "22", "T"),
                ("vibration", "17", "vib"),
                ("adapter_v", "53", "V"),
                ("grid_v", "70", "V"),
                ("kind", LOAD_IDS.get(self.target), "kind"),
                ("on", LOAD_IDS.get(self.target), "on"),
            ]
            for field, component, prop in mappings:
                value = getattr(self.custom, field)
                if value is not None:
                    changes.setdefault(component, {})[prop] = value
        elif self.target:
            changes = {LOAD_IDS[self.target]: LOAD_PRESETS[self.preset]}
        else:
            changes = PRESETS[self.preset]
        return {
            "revision": uuid4().hex,
            "preset": self.preset,
            "target": self.target,
            "changes": changes,
        }


def nominal_fault():
    return {"revision": uuid4().hex, "preset": "Nominal", "target": None, "changes": {}}
