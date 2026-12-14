"""Write invented past chart records (FHIR R4) for the demo_data cases into chart/data/demo_cases_bundle.json.

Every record is fictional and written by hand to fit the notes in make_demo_data.py: all dates are before
that encounter's presentation time and nothing contradicts its note. DEMO0001 is Mr. Shah, whose records are
in chart/data/shah_demo_bundle.json (chart/store.py maps the id). DEMO0004 has no chart record on purpose,
so the empty state can be shown.

Run:  python demo_data/make_chart_bundles.py
"""
import json
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "chart" / "data" / "demo_cases_bundle.json"
TAG = {"tag": [{"system": "urn:better:demo", "code": "fictional", "display": "Invented for the hackathon demo; not a real patient"}]}
TROP, CREAT = "High-sensitivity troponin I", "Creatinine"

# conditions: (label, onset date)        labs: (test, value, date)
# ecgs: (date, conclusion)               reports: (label, date, conclusion)
# visits: (class, date, reason, outcome)
CHARTS = {
    "DEMO0002": dict(gender="male", born="1968-07-22",
        conditions=[("Type 2 diabetes mellitus", "2019-03-12"), ("Dyslipidemia", "2020-01-20"), ("Tobacco use", "2015-06-01")],
        labs=[(CREAT, 84, "2026-05-14")],
        ecgs=[("2024-09-10", "Normal sinus rhythm at 70 beats/min. No ST-segment or T-wave abnormality. No pathological Q waves.")],
        visits=[("ambulatory", "2026-05-14", "Diabetes follow-up", "Returned home")]),
    "DEMO0003": dict(gender="female", born="1954-02-03",
        conditions=[("Type 2 diabetes mellitus", "2006-10-05"), ("Rheumatoid arthritis", "2015-04-17"), ("Hypertension", "2012-08-30")],
        labs=[(CREAT, 76, "2026-06-22"), (CREAT, 74, "2025-11-03")],
        ecgs=[("2025-11-03", "Normal sinus rhythm at 74 beats/min. No ST-segment depression or elevation. No T-wave inversion. No pathological Q waves.")],
        visits=[("ambulatory", "2025-11-03", "Pre-operative assessment for cataract surgery", "Returned home")]),
    # DEMO0004: no chart record (first visit to this hospital network)
    "DEMO0005": dict(gender="female", born="1945-09-19",
        conditions=[("COPD (chronic obstructive pulmonary disease)", "2014-11-02"), ("Dementia", "2023-05-16"), ("Hypertension", "2005-03-08")],
        labs=[(TROP, 18, "2026-02-09"), (CREAT, 91, "2026-02-09")],
        ecgs=[("2026-02-09", "Sinus tachycardia at 108 beats/min. Nonspecific T-wave abnormality. No ST-segment elevation or depression. No pathological Q waves.")],
        visits=[("inpatient", "2026-02-09", "COPD exacerbation", "Discharged home after 4 days")]),
    "DEMO0006": dict(gender="male", born="1957-04-11",
        conditions=[("Chronic kidney disease stage 4", "2019-06-24"), ("Heart failure", "2022-02-15"), ("Type 2 diabetes mellitus", "2008-09-01"),
                    ("Peripheral vascular disease", "2020-10-13"), ("Left bundle branch block", "2022-02-15")],
        labs=[(TROP, 58, "2026-08-19"), (TROP, 55, "2026-03-04"), (CREAT, 262, "2026-08-19"), (CREAT, 248, "2026-03-04")],
        ecgs=[("2026-08-19", "Normal sinus rhythm at 72 beats/min. Left bundle branch block, unchanged from 2022. Nonspecific T-wave abnormality.")],
        visits=[("inpatient", "2026-08-19", "Fluid overload", "Discharged home after 5 days"),
                ("ambulatory", "2026-03-04", "Kidney clinic follow-up", "Returned home")]),
    "DEMO0007": dict(gender="female", born="1949-01-27",
        conditions=[("Dementia", "2022-07-08"), ("Previous ischemic stroke", "2020-03-21"), ("Atrial fibrillation", "2018-12-04"),
                    ("Type 2 diabetes mellitus, diet controlled", "2018-05-10")],
        labs=[(CREAT, 68, "2026-05-28")],
        ecgs=[("2026-05-28", "Atrial fibrillation with ventricular rate 82 beats/min. No ST-segment or T-wave abnormality. No pathological Q waves.")],
        visits=[("emergency", "2026-05-28", "Fall at home", "Discharged home")]),
    "DEMO0008": dict(gender="male", born="1971-06-30",
        conditions=[("Old inferior myocardial infarction", "2022-10-18"), ("Coronary artery disease with stent to the right coronary artery", "2022-10-18"),
                    ("Dyslipidemia", "2022-10-20"), ("Peptic ulcer disease", "2017-02-09")],
        labs=[(TROP, 5, "2025-11-12"), (CREAT, 88, "2025-11-12")],
        ecgs=[("2025-11-12", "Sinus bradycardia at 56 beats/min. Pathological Q waves in the inferior leads, unchanged since 2022. No ST-segment elevation or depression. No T-wave inversion."),
              ("2022-10-21", "Normal sinus rhythm at 64 beats/min. Pathological Q waves in the inferior leads after inferior myocardial infarction.")],
        visits=[("ambulatory", "2025-11-12", "Cardiology follow-up", "Returned home"),
                ("inpatient", "2022-10-18", "Inferior myocardial infarction treated with a stent", "Discharged home after 3 days")]),
    "DEMO0009": dict(gender="female", born="1960-08-14",
        conditions=[("Type 2 diabetes mellitus", "2010-01-25"), ("Chronic kidney disease stage 3b", "2022-11-07"), ("Hypertension", "2011-06-13")],
        labs=[(TROP, 9, "2026-04-16"), (CREAT, 136, "2026-09-02"), (CREAT, 131, "2026-04-16")],
        ecgs=[("2026-04-16", "Normal sinus rhythm at 76 beats/min. No T-wave inversion. No pathological Q waves. No ST-segment elevation or depression.")],
        visits=[("emergency", "2026-04-16", "Dizziness", "Discharged home")]),
    "DEMO0010": dict(gender="female", born="1979-03-05",
        conditions=[],
        labs=[],
        ecgs=[("2025-08-21", "Normal sinus rhythm at 88 beats/min. No ST-segment or T-wave abnormality. No pathological Q waves.")],
        visits=[("emergency", "2025-08-21", "Palpitations", "Discharged home")]),
    "DEMO0011": dict(gender="male", born="1938-10-12",
        conditions=[("Colon cancer, treated with surgery", "2021-04-06"), ("Mild liver disease (fatty liver)", "2019-09-17")],
        labs=[(CREAT, 104, "2026-07-08")],
        ecgs=[("2021-03-30", "Normal sinus rhythm at 68 beats/min. No ST-segment or T-wave abnormality. No pathological Q waves.")],
        visits=[("ambulatory", "2026-07-08", "Cancer clinic follow-up", "Returned home")]),
    "DEMO0012": dict(gender="male", born="1964-05-23",
        conditions=[("Heart failure with reduced ejection fraction", "2023-09-11"), ("Chronic kidney disease stage 3a", "2023-12-01"),
                    ("Atrial fibrillation", "2024-10-28")],
        labs=[(TROP, 35, "2026-06-17"), (CREAT, 124, "2026-06-17")],
        ecgs=[("2026-06-17", "Atrial fibrillation with ventricular rate 96 beats/min. Nonspecific T-wave abnormality. No ST-segment elevation or depression. No pathological Q waves.")],
        reports=[("Coronary angiogram", "2024-11-19", "No obstructive coronary artery disease.")],
        visits=[("inpatient", "2026-06-17", "Heart failure with fluid overload", "Discharged home after 6 days")]),
}
CLASS_CODE = {"emergency": "EMER", "inpatient": "IMP", "ambulatory": "AMB"}


def resources(pid: str, c: dict) -> list:
    p, subject = pid.lower(), {"reference": f"Patient/{pid}"}
    out = [{"resourceType": "Patient", "id": pid, "meta": TAG, "gender": c["gender"], "birthDate": c["born"]}]
    for n, (label, date) in enumerate(c["conditions"], 1):
        out.append({"resourceType": "Condition", "id": f"{p}-cond-{n}", "meta": TAG, "subject": subject,
                    "clinicalStatus": {"coding": [{"system": "http://terminology.hl7.org/CodeSystem/condition-clinical", "code": "active"}]},
                    "category": [{"coding": [{"system": "http://terminology.hl7.org/CodeSystem/condition-category", "code": "problem-list-item"}]}],
                    "code": {"text": label}, "onsetDateTime": date, "recordedDate": date})
    for kind, date, reason, outcome in c["visits"]:
        out.append({"resourceType": "Encounter", "id": f"{p}-enc-{date}", "meta": TAG, "status": "finished", "subject": subject,
                    "class": {"system": "http://terminology.hl7.org/CodeSystem/v3-ActCode", "code": CLASS_CODE[kind], "display": kind},
                    "period": {"start": f"{date}T09:00:00-05:00"}, "reasonCode": [{"text": reason}],
                    "hospitalization": {"dischargeDisposition": {"text": outcome}}})
    for date, conclusion in c["ecgs"]:
        out.append({"resourceType": "DiagnosticReport", "id": f"{p}-ecg-{date}", "meta": TAG, "status": "final", "subject": subject,
                    "code": {"coding": [{"system": "http://loinc.org", "code": "11524-6", "display": "EKG study"}], "text": "12-lead ECG"},
                    "effectiveDateTime": f"{date}T09:30:00-05:00", "conclusion": conclusion})
    for label, date, conclusion in c.get("reports", []):
        out.append({"resourceType": "DiagnosticReport", "id": f"{p}-report-{date}", "meta": TAG, "status": "final", "subject": subject,
                    "code": {"text": label}, "effectiveDateTime": f"{date}T11:00:00-05:00", "conclusion": conclusion})
    for test, value, date in c["labs"]:
        out.append({"resourceType": "Observation", "id": f"{p}-{'trop' if test == TROP else 'creat'}-{date}", "meta": TAG, "status": "final",
                    "subject": subject,
                    "category": [{"coding": [{"system": "http://terminology.hl7.org/CodeSystem/observation-category", "code": "laboratory"}]}],
                    "code": {"text": test}, "effectiveDateTime": f"{date}T09:45:00-05:00",
                    "valueQuantity": {"value": value, "unit": "ng/L" if test == TROP else "µmol/L"}})
    return out


def main() -> None:
    entries = [{"fullUrl": f"urn:better:{r['resourceType']}/{r['id']}", "resource": r} for pid, c in CHARTS.items() for r in resources(pid, c)]
    OUT.write_text(json.dumps({"resourceType": "Bundle", "type": "collection", "meta": TAG, "entry": entries}, indent=1, ensure_ascii=False) + "\n",
                   encoding="utf-8")
    print(f"{OUT.name}: {len(CHARTS)} patients, {len(entries)} resources")


if __name__ == "__main__":
    main()
