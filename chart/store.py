"""Read-only store of FHIR R4 resources, loaded from the JSON bundles in chart/data/.

Stands in for a hospital FHIR server. Every record here is invented for the demo.
The two functions mirror the FHIR read and search interactions, so a real FHIR
server (or a FHIR MCP server in front of one) can replace this without changing callers.
"""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

DATA_DIR = Path(__file__).parent / "data"
RESOURCE_TYPES = ("Patient", "Condition", "Encounter", "DiagnosticReport", "Observation")
# Two ids for one person: the demo_data encounter DEMO0001 is Mr. Shah, whose records are filed under shah-demo.
PATIENT_ALIASES = {"DEMO0001": "shah-demo"}


@lru_cache(maxsize=1)
def _resources() -> tuple[dict, ...]:
    out = []
    for path in sorted(DATA_DIR.glob("*.json")):
        bundle = json.loads(path.read_text(encoding="utf-8"))
        out += [e["resource"] for e in bundle.get("entry", [])]
    return tuple(out)


def _check_type(resource_type: str) -> None:
    if resource_type not in RESOURCE_TYPES:
        raise ValueError(f"resource_type must be one of {', '.join(RESOURCE_TYPES)}")


def read(resource_type: str, resource_id: str) -> dict:
    """FHIR read: one resource by type and id."""
    _check_type(resource_type)
    for r in _resources():
        if r["resourceType"] == resource_type and r["id"] == resource_id:
            return r
    raise LookupError(f"{resource_type}/{resource_id} not found")


def search(resource_type: str, patient: str) -> dict:
    """FHIR search by patient: a searchset Bundle (empty when the patient has no such records)."""
    _check_type(resource_type)
    patient = PATIENT_ALIASES.get(patient, patient)
    ref = f"Patient/{patient}"
    hits = [r for r in _resources() if r["resourceType"] == resource_type
            and (r["id"] == patient if resource_type == "Patient" else r.get("subject", {}).get("reference") == ref)]
    return {"resourceType": "Bundle", "type": "searchset", "total": len(hits),
            "entry": [{"resource": r, "search": {"mode": "match"}} for r in hits]}
