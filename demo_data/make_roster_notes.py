"""Write admission notes for the extra roster patients (frontend/notes/demoNNNN.txt).

Each note is assembled from the fictional demo tables in this folder: the presenting
complaint, recorded conditions, first vitals, the ECG and labs, with times given in
hours after presentation. Nothing here comes from Health Data Nexus.
Run: python demo_data/make_roster_notes.py
"""
import csv
from collections import defaultdict
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).parent
OUT = HERE.parent / "frontend" / "notes"
CASES = ["DEMO0002", "DEMO0003", "DEMO0004", "DEMO0006", "DEMO0009", "DEMO0012"]


def rows(name):
    by = defaultdict(list)
    with open(HERE / f"{name}.csv", newline="", encoding="utf-8") as f:
        for r in csv.DictReader(f):
            by[r["encounter_num"]].append(r)
    return by


def t(s):
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def at(start, when):
    m = max(0, round((t(when) - start).total_seconds() / 60))
    return f"{m // 60} h {m % 60:02d} min" if m >= 60 else f"{m} min"


VITAL_NAMES = {"sbp": "systolic BP", "dbp": "diastolic BP", "hr": "heart rate", "respiratory_rate": "respiratory rate",
               "temperature": "temperature", "spo2": "SpO2"}
enc, notes, cm, vit, ecg, labs = (rows(n) for n in ["encounters", "presenting_complaint", "comorbidities", "vitals", "ecg", "labs"])

for e in CASES:
    start = t(enc[e][0]["presentation_time"])
    lines = [f"# FICTIONAL demo note assembled from demo_data/ for {e} by make_roster_notes.py; not a real patient.",
             notes[e][0]["complaint_text"].strip()]
    if cm[e]:
        lines.append("Recorded conditions: " + ", ".join(r["comorbidity"] for r in cm[e]) + ".")
    if vit[e]:
        first = min(r["measurement_time"] for r in vit[e])
        v = [r for r in vit[e] if r["measurement_time"] == first]
        lines.append(f"Vitals at {at(start, first)} after arrival: " + ", ".join(f"{VITAL_NAMES.get(r['vital_type'], r['vital_type'])} {r['value']} {r['unit']}" for r in v) + ".")
    for r in ecg[e]:
        parts = [f"rhythm {r['rhythm'].lower()}", f"ST segment {r['st_segment'].lower()}", f"T waves {r['t_wave'].lower()}", f"Q waves {r['q_wave'].lower()}"]
        if r["affected_region"]:
            parts.append(f"{r['affected_region'].lower()} leads")
        lines.append(f"ECG at {at(start, r['performed_date_time'])} after arrival: " + ", ".join(parts) + ".")
    trop = sorted((r for r in labs[e] if "troponin" in r["test_name"].lower()), key=lambda r: r["collection_time"])
    for i, r in enumerate(trop):
        hours = (t(r["collection_time"]) - start).total_seconds() / 3600
        lines.append(f"{'Initial' if i == 0 else 'Repeat'} high-sensitivity troponin I drawn at {hours:.1f} h after arrival: {r['value']} {r['unit']}.")
    other = [r for r in labs[e] if "troponin" not in r["test_name"].lower()]
    if other:
        lines.append("Initial labs: " + ", ".join(f"{r['test_name']} {r['value']} {r['unit']}" for r in other) + ".")
    (OUT / f"{e.lower()}.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("wrote", OUT / f"{e.lower()}.txt")
