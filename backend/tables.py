"""Coded encounter tables (demo_data/, Health Data Nexus format) as the source for the inputs they hold.

After a note is extracted, merge() replaces age, sex, comorbidities, troponin, ECG and first respiratory rate
with the table values, and adds symptoms listed as admission reasons (training read those the same way).
Prior ischemic heart disease and any other symptom stay as extracted from the note: no table records them.
Every replacement that changes a value is reported, so the clinician sees what came from where.
"""

from __future__ import annotations

import csv
from functools import lru_cache
from pathlib import Path
from typing import Optional

from backend.schemas import ClinicalInput, Ecg

DATA_DIR = Path(__file__).resolve().parent.parent / "demo_data"
ENCOUNTER_ALIASES = {"shah-demo": "DEMO0001"}  # same person as chart.store.PATIENT_ALIASES, other direction
TABLES = ("encounters", "comorbidities", "labs", "vitals", "ecg", "admission_reasons")
REASON_SYMPTOMS = {"Chest discomfort": "chest_discomfort", "Sweating": "sweating", "Cough": "cough_or_fever",
                   "Feeling feverish": "cough_or_fever"}


@lru_cache(maxsize=1)
def _tables() -> dict[str, dict[str, list[dict]]]:
    out: dict[str, dict[str, list[dict]]] = {}
    for name in TABLES:
        path, rows = DATA_DIR / f"{name}.csv", {}
        if path.is_file():
            with open(path, encoding="utf-8", newline="") as f:
                for r in csv.DictReader(f):
                    rows.setdefault(r["encounter_num"], []).append(r)
        out[name] = rows
    return out


def structured(encounter_id: Optional[str]) -> Optional[dict]:
    """The model inputs the tables hold for one encounter, or None when there is no such encounter."""
    i = ENCOUNTER_ALIASES.get(encounter_id or "", (encounter_id or "").upper())  # the roster writes ids in lower case
    t = _tables()
    if i and i not in t["encounters"]:
        i = i.upper()  # the roster uses lower-case ids (demo0002) for encounters stored as DEMO0002
    if not i or i not in t["encounters"]:
        return None
    e = t["encounters"][i][0]
    by_time = lambda rows, key: sorted(rows, key=lambda r: r[key])
    troponin = [float(r["value"]) for r in by_time(t["labs"].get(i, []), "collection_time")
                if "troponin" in r["test_name"].lower() and r["unit"] == "ng/L"]
    rr = [float(r["value"]) for r in by_time(t["vitals"].get(i, []), "measurement_time") if r["vital_type"] == "respiratory_rate"]
    ecgs = by_time(t["ecg"].get(i, []), "performed_date_time")
    ecg = None
    if ecgs:  # any ECG in the window counts, as in training
        ecg = Ecg(st_elevation=any(g["st_segment"] == "Elevation" for g in ecgs),
                  st_depression=any(g["st_segment"] == "Depression" for g in ecgs),
                  t_inverted=any(g["t_wave"] == "Inverted" for g in ecgs),
                  q_pathological=any(g["q_wave"] == "Pathological" for g in ecgs))
    return dict(encounter_num=i, age=float(e["age"]), sex=e["sex"] if e["sex"] in ("M", "F") else None,
                comorbidities=[r["comorbidity"] for r in t["comorbidities"].get(i, [])], troponin_ng_l=troponin, ecg=ecg,
                resp_rate_first=rr[0] if rr else None,
                symptoms={REASON_SYMPTOMS[r["admission_reason"]] for r in t["admission_reasons"].get(i, [])
                          if r["admission_reason"] in REASON_SYMPTOMS})


def merge(x: ClinicalInput, encounter_id: Optional[str]) -> tuple[ClinicalInput, list[str]]:
    s = structured(encounter_id)
    if s is None:
        return x, []
    changed = []
    data = x.model_dump()
    for key in ("age", "sex", "comorbidities", "troponin_ng_l", "ecg", "resp_rate_first"):
        new = s[key].model_dump() if isinstance(s[key], Ecg) else s[key]
        same = sorted(new) == sorted(data[key]) if key == "comorbidities" else new == data[key]
        if not same:
            changed.append(key)
        data[key] = new
    added = sorted(k for k in s["symptoms"] if not data["symptoms"][k])
    for k in added:
        data["symptoms"][k] = True
    notes = [f"age, sex, comorbidities, troponin, ECG and respiratory rate taken from the coded tables for encounter {s['encounter_num']}"]
    if changed:
        notes.append("coded tables differed from the note extraction and were used for: " + ", ".join(changed))
    if added:
        notes.append("symptoms added from the admission reasons table: " + ", ".join(added))
    return ClinicalInput(**data), notes
