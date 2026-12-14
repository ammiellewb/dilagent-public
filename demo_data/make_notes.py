"""Merge each demo case's tables into one admission note, the form the app reads (frontend/notes/<id>.txt).

The app extracts everything from a single note (POST /extract), so the merge happens here: the history from
presenting_complaint.csv, then admission reasons, coded conditions, vitals, labs, ECG and imaging orders written out from the other tables.
All cases are fictional (see README.md). DEMO0001 is Mr. Shah, who already has notes/shah.txt.

Run:  python demo_data/make_notes.py      (after make_demo_data.py; prints the roster lines for frontend/cases.js)
"""
import csv
from collections import defaultdict
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).parent
OUT = HERE.parent / "frontend" / "notes"
NAMES = {"DEMO0002": "Mr. Costa", "DEMO0003": "Ms. Lindqvist", "DEMO0004": "Mr. Park", "DEMO0005": "Ms. Brennan",
         "DEMO0006": "Mr. Adeyemi", "DEMO0007": "Ms. Novak", "DEMO0008": "Mr. Haddad", "DEMO0009": "Ms. Ferreira",
         "DEMO0010": "Ms. Tanaka", "DEMO0011": "Mr. Olsen", "DEMO0012": "Mr. Whitfield"}
LAB_NAMES = {"haemoglobin": "Hemoglobin", "wbc": "White blood cell count", "sodium": "Sodium", "potassium": "Potassium",
             "urea": "Urea", "creatinine": "Creatinine", "glucose": "Glucose"}
VITAL_NAMES = {"hr": "Heart rate", "respiratory_rate": "Respiratory rate", "temperature": "Temperature"}


def table(name):
    rows = defaultdict(list)
    for r in csv.DictReader(open(HERE / f"{name}.csv", encoding="utf-8")):
        rows[r["encounter_num"]].append(r)
    return rows


def hours(t0, t):
    f = "%Y-%m-%dT%H:%M:%SZ"
    return (datetime.strptime(t, f) - datetime.strptime(t0, f)).total_seconds() / 3600


def ecg_sentence(e):
    if e is None:
        return "ECG: not performed."
    where = f" in the {e['affected_region'].lower()} leads" if e["affected_region"] not in ("", "Diffuse") else (" in all leads" if e["affected_region"] else "")
    parts = [e["rhythm"] if e["rhythm"] != "Normal sinus" else "Normal sinus rhythm"]
    parts.append(f"ST-segment {e['st_segment'].lower()}{where}" if e["st_segment"] != "Normal" else "No ST-segment elevation or depression")
    parts.append({"Normal": "No T-wave inversion", "Inverted": f"T-wave inversions{where}", "Peaked": "Peaked T waves",
                  "Nonspecific abnormality": "Nonspecific T-wave abnormality, no T-wave inversion"}[e["t_wave"]])
    parts.append(f"Pathological Q waves{where}" if e["q_wave"] == "Pathological" else "No pathological Q waves")
    if e["conduction_abnormality"]:
        parts.append({"LBBB": "Left bundle branch block", "RBBB": "Right bundle branch block"}[e["conduction_abnormality"]])
    return "ECG: " + ". ".join(parts) + "."


def main():
    enc, comorb, reasons, notes, labs, vitals, ecg, imaging = (table(n) for n in (
        "encounters", "comorbidities", "admission_reasons", "presenting_complaint", "labs", "vitals", "ecg", "imaging"))
    OUT.mkdir(parents=True, exist_ok=True)
    for i, name in NAMES.items():
        e = enc[i][0]
        reason = " and ".join(r["admission_reason"].lower() for r in reasons[i][:2]).capitalize()
        first = defaultdict(list)
        for v in sorted(vitals[i], key=lambda r: r["measurement_time"]):
            first[v["vital_type"]].append(v)
        v0 = {k: rows[0] for k, rows in first.items()}
        lines = [f"# FICTIONAL DEMO NOTE ({i}) - invented for the hackathon demo; not a real patient.",
                 "Hospital Admission Note", f"Patient: {name}", f"Age: {e['age']} years",
                 f"Sex: {'male' if e['sex'] == 'M' else 'female'}", f"Reason for admission: {reason}",
                 "Symptoms recorded at admission: " + ", ".join(r["admission_reason"].lower() for r in reasons[i]) + ".",
                 "History of Presenting Illness", notes[i][0]["complaint_text"],
                 "Past Medical History (coded problem list)"]
        lines += [r["comorbidity"] for r in comorb[i]] or ["No coded conditions"]
        lines += ["Initial Vital Signs", f"Blood pressure: {v0['sbp']['value']}/{v0['dbp']['value']} mmHg"]
        lines += [f"{label}: {v0[k]['value']} {v0[k]['unit']}" for k, label in VITAL_NAMES.items()]
        lines.append("Initial Laboratory Results")
        lines += [f"{LAB_NAMES[r['test_name']]}: {r['value']} {r['unit'].replace('umol', 'µmol')}" for r in labs[i] if r["test_name"] in LAB_NAMES]
        trops = sorted((r for r in labs[i] if "troponin" in r["test_name"].lower()), key=lambda r: r["collection_time"])
        if not trops:
            lines.append("High-sensitivity troponin I: not measured.")
        else:
            lines.append(f"Initial high-sensitivity troponin I: {trops[0]['value']} ng/L.")
            for r in trops[1:]:
                gap = round(hours(trops[0]["collection_time"], r["collection_time"]))
                lines.append(f"Repeat high-sensitivity troponin I at {gap} hours: {r['value']} ng/L.")
        lines += ["Other Investigations", ecg_sentence(ecg[i][0] if ecg[i] else None)]
        if imaging[i]:
            lines.append("Imaging ordered (results not yet available): " + ", ".join(r["modality"] for r in imaging[i]) + ".")
        (OUT / f"{i.lower()}.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
        hospital_bed = f"ED · Bed {int(i[-2:]) + 12:02d}"
        chart = "null" if i == "DEMO0004" else f"'{i}'"
        print(f"  {{id: '{i}', fhirId: {chart}, name: '{name}', initials: '{name.split()[-1][0]}', bed: '{hospital_bed}', reason: '{reason}',\n"
              f"    source: 'Fictional demo case {i} (demo_data/)', noteUrl: 'notes/{i.lower()}.txt'}},")


if __name__ == "__main__":
    main()
