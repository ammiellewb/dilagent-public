"""Write fictional demo encounters in the Health Data Nexus table format.

Every patient here is invented for the demo. Nothing is copied or derived from rows in Health Data Nexus:
DEMO0001 is the organizers' Mr. Shah scenario and the rest were written by hand. Column names and category
spellings follow the data dictionary so the same feature code can read these files.

Run:  python demo_data/make_demo_data.py            (writes the CSVs next to this file)
"""
import csv
import sys
from datetime import datetime, timedelta
from pathlib import Path

OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent
TROP = "High-sensitivity troponin I"
UNITS = {TROP: "ng/L", "haemoglobin": "g/L", "sodium": "mmol/L", "creatinine": "umol/L", "wbc": "10^9/L",
         "potassium": "mmol/L", "glucose": "mmol/L", "urea": "mmol/L",
         "sbp": "mmHg", "dbp": "mmHg", "hr": "bpm", "respiratory_rate": "breaths/min", "temperature": "°C"}

# Each patient: encounter row, then lists. Times are hours after presentation.
#   labs:   (test_name, value, collected_h)   result is available 0.9 h after collection
#   vitals: (measured_h, sbp, dbp, hr, respiratory_rate, temperature)
#   ecg:    (performed_h, rhythm, st_segment, t_wave, q_wave, affected_region, conduction_abnormality) or None
#   imaging: (modality, ordered_h)
PATIENTS = [
    dict(id="DEMO0001", hospital=3, t0="2026-12-01T14:10:00Z", age=64, sex="M", income="3",
         scenario="Mr. Shah (organizers' scenario): no chest pain, rising troponin, T-wave inversion and Q waves",
         comorbidities=["Diabetes", "Chronic kidney disease", "Peripheral vascular disease"],
         reasons=["Shortness of breath", "Sweating", "Nausea", "Lightheadedness", "Fatigue or weakness", "Reduced exercise tolerance"],
         labs=[(TROP, 185, 0.5), (TROP, 342, 3.5), ("haemoglobin", 118, 0.5), ("wbc", 10.8, 0.5), ("sodium", 136, 0.5),
               ("potassium", 4.8, 0.5), ("urea", 13.8, 0.5), ("creatinine", 186, 0.5), ("glucose", 12.4, 0.5)],
         vitals=[(0.2, 148, 92, 98, 24, 36.5)],
         ecg=(0.3, "Normal sinus", "Normal", "Inverted", "Pathological", "", ""),
         imaging=[("X-ray", 0.8)],
         note="64-year-old man admitted with shortness of breath and diaphoresis. Acute breathlessness and profuse sweating began approximately three hours before presentation while walking to his car. He reports nausea and lightheadedness but denies chest pain or pressure. Over the preceding week he has experienced increasing fatigue and exertional dyspnea. He denies fever, cough, orthopnea, leg swelling and recent infectious symptoms. He has no known history of myocardial infarction or coronary revascularization. Past conditions: type 2 diabetes for 15 years; CKD stage G3b; hypertension; dyslipidemia; peripheral arterial disease; obesity; obstructive sleep apnea on CPAP; gastroesophageal reflux disease."),
    dict(id="DEMO0002", hospital=1, t0="2026-12-01T06:45:00Z", age=58, sex="M", income="2",
         scenario="Classic presentation: crushing chest pain, ST elevation, very high troponin",
         comorbidities=["Diabetes"],
         reasons=["Chest discomfort", "Sweating", "Nausea"],
         labs=[(TROP, 420, 0.3), (TROP, 2900, 3.2), ("haemoglobin", 147, 0.3), ("wbc", 12.1, 0.3), ("sodium", 139, 0.3),
               ("potassium", 4.1, 0.3), ("creatinine", 88, 0.3), ("glucose", 9.6, 0.3)],
         vitals=[(0.1, 156, 96, 108, 22, 36.7), (2.0, 132, 84, 92, 18, 36.6)],
         ecg=(0.15, "Sinus tachycardia", "Elevation", "Normal", "Normal", "Anterior", ""),
         imaging=[("X-ray", 0.5), ("Echocardiography", 2.5)],
         note="58-year-old man woken from sleep one hour ago by heavy central chest pressure radiating to the left arm and jaw, with sweating and nausea. The pain has not eased with rest. No shortness of breath at rest, no fever, no cough. History of type 2 diabetes and dyslipidemia; current smoker. No previous heart attack, stent or bypass surgery."),
    dict(id="DEMO0003", hospital=4, t0="2026-12-02T19:20:00Z", age=72, sex="F", income="1",
         scenario="Woman without chest pain: nausea and fatigue, ST depression, moderate rising troponin",
         comorbidities=["Diabetes", "Rheumatic/connective-tissue disease"],
         reasons=["Nausea", "Fatigue or weakness", "Heartburn", "Vomiting"],
         labs=[(TROP, 48, 0.9), (TROP, 131, 3.9), ("haemoglobin", 121, 0.9), ("wbc", 9.4, 0.9), ("sodium", 137, 0.9),
               ("potassium", 4.4, 0.9), ("creatinine", 79, 0.9), ("glucose", 14.2, 0.9), ("urea", 7.1, 0.9)],
         vitals=[(0.4, 118, 70, 94, 20, 36.4), (3.0, 112, 68, 90, 20, 36.5)],
         ecg=(0.7, "Normal sinus", "Depression", "Inverted", "Normal", "Lateral", ""),
         imaging=[("X-ray", 1.2)],
         note="72-year-old woman with six hours of nausea, two episodes of vomiting and a burning feeling in the upper abdomen that she thought was indigestion. She feels unusually tired and weak. She does not describe chest pain, arm pain or sweating. No fever or cough. History of type 2 diabetes for 20 years and rheumatoid arthritis. No known heart disease."),
    dict(id="DEMO0004", hospital=2, t0="2026-12-02T11:05:00Z", age=34, sex="M", income="4",
         scenario="Low risk: sharp chest wall pain after exercise, normal ECG, troponin undetectable twice",
         comorbidities=[],
         reasons=["Chest discomfort"],
         labs=[(TROP, 3, 0.6), (TROP, 3, 3.4), ("haemoglobin", 152, 0.6), ("wbc", 6.8, 0.6), ("sodium", 141, 0.6),
               ("potassium", 4.0, 0.6), ("creatinine", 82, 0.6), ("glucose", 5.2, 0.6)],
         vitals=[(0.3, 124, 78, 72, 14, 36.8)],
         ecg=(0.4, "Normal sinus", "Normal", "Normal", "Normal", "", ""),
         imaging=[("X-ray", 0.9)],
         note="34-year-old man with sharp left-sided chest pain since lifting weights yesterday. The pain is worse on deep breathing and when pressing on the chest wall, and does not spread to the arm or jaw. No sweating, no nausea, no shortness of breath. No fever or cough. No past medical history and no family history of early heart disease."),
    dict(id="DEMO0005", hospital=5, t0="2026-12-03T02:30:00Z", age=81, sex="F", income="2",
         scenario="Chest infection: fever and cough, single mildly raised troponin",
         comorbidities=["Chronic pulmonary disease, including COPD", "Dementia"],
         reasons=["Cough", "Feeling feverish", "Chills", "Shortness of breath"],
         labs=[(TROP, 22, 1.1), ("haemoglobin", 109, 1.1), ("wbc", 16.4, 1.1), ("sodium", 131, 1.1),
               ("potassium", 3.9, 1.1), ("creatinine", 96, 1.1), ("glucose", 7.4, 1.1), ("urea", 11.2, 1.1)],
         vitals=[(0.3, 104, 58, 112, 26, 38.6), (2.5, 110, 62, 104, 24, 38.1)],
         ecg=(1.0, "Sinus tachycardia", "Normal", "Nonspecific abnormality", "Normal", "", ""),
         imaging=[("X-ray", 0.7)],
         note="81-year-old woman brought from home with three days of productive cough, fever and chills, now more breathless and confused than usual. Her daughter reports no complaint of chest pain. History of COPD on inhalers and mild dementia. No known coronary disease."),
    dict(id="DEMO0006", hospital=3, t0="2026-12-03T09:15:00Z", age=69, sex="M", income="NA",
         scenario="Chronic kidney disease with a raised but flat troponin and no ischemic ECG change",
         comorbidities=["Chronic kidney disease", "Congestive heart failure", "Diabetes", "Peripheral vascular disease"],
         reasons=["Leg swelling", "Reduced urine output", "Fatigue or weakness"],
         labs=[(TROP, 61, 0.8), (TROP, 64, 3.8), ("haemoglobin", 98, 0.8), ("wbc", 7.9, 0.8), ("sodium", 134, 0.8),
               ("potassium", 5.3, 0.8), ("creatinine", 274, 0.8), ("glucose", 8.8, 0.8), ("urea", 19.5, 0.8)],
         vitals=[(0.4, 162, 88, 76, 18, 36.6)],
         ecg=(0.9, "Normal sinus", "Normal", "Nonspecific abnormality", "Normal", "", "LBBB"),
         imaging=[("X-ray", 1.0), ("Ultrasound", 3.0)],
         note="69-year-old man with one week of worsening swelling in both legs, passing less urine and feeling weak. No chest pain, no sweating, no breathlessness at rest. No fever or cough. History of stage 4 chronic kidney disease, heart failure, type 2 diabetes and peripheral vascular disease. Left bundle branch block is documented on earlier ECGs."),
    dict(id="DEMO0007", hospital=1, t0="2026-12-03T16:40:00Z", age=77, sex="F", income="3",
         scenario="No cardiac concern: fall at home, atrial fibrillation, troponin not measured",
         comorbidities=["Dementia", "Cerebrovascular disease"],
         reasons=["Fatigue or weakness", "Lightheadedness"],
         labs=[("haemoglobin", 126, 1.0), ("wbc", 7.2, 1.0), ("sodium", 138, 1.0), ("potassium", 4.3, 1.0),
               ("creatinine", 71, 1.0), ("glucose", 6.1, 1.0)],
         vitals=[(0.3, 134, 76, 88, 16, 36.5)],
         ecg=(1.4, "Atrial fibrillation", "Normal", "Normal", "Normal", "", ""),
         imaging=[("X-ray", 0.9), ("CT", 1.5)],
         note="77-year-old woman found on the floor by her caregiver after feeling lightheaded on standing. She did not lose consciousness. She feels generally weak but reports no chest pain, no shortness of breath and no sweating. History of dementia, a previous stroke and long-standing atrial fibrillation."),
    dict(id="DEMO0008", hospital=2, t0="2026-12-04T08:00:00Z", age=55, sex="M", income="5",
         scenario="Known coronary disease with exertional chest tightness, old Q waves, troponin normal twice",
         comorbidities=["Peptic ulcer disease"],
         reasons=["Chest discomfort", "Reduced exercise tolerance"],
         labs=[(TROP, 6, 0.4), (TROP, 7, 3.3), ("haemoglobin", 143, 0.4), ("wbc", 7.0, 0.4), ("sodium", 140, 0.4),
               ("potassium", 4.2, 0.4), ("creatinine", 90, 0.4), ("glucose", 5.9, 0.4)],
         vitals=[(0.2, 138, 84, 68, 16, 36.7)],
         ecg=(0.3, "Sinus bradycardia", "Normal", "Normal", "Pathological", "Inferior", ""),
         imaging=[("X-ray", 0.8)],
         note="55-year-old man with two weeks of chest tightness when climbing stairs that settles within minutes of resting. No pain at rest, no sweating, no nausea. No fever or cough. He had a heart attack four years ago treated with a stent, and takes a statin for high cholesterol. History of peptic ulcer disease."),
    dict(id="DEMO0009", hospital=4, t0="2026-12-04T13:25:00Z", age=66, sex="F", income="2",
         scenario="Late presentation: chest pain the day before, high troponin now falling, Q waves",
         comorbidities=["Diabetes", "Chronic kidney disease"],
         reasons=["Shortness of breath", "Fatigue or weakness", "Chest discomfort"],
         labs=[(TROP, 1850, 0.5), (TROP, 1320, 3.6), ("haemoglobin", 115, 0.5), ("wbc", 11.3, 0.5), ("sodium", 136, 0.5),
               ("potassium", 4.6, 0.5), ("creatinine", 142, 0.5), ("glucose", 11.0, 0.5), ("urea", 10.4, 0.5)],
         vitals=[(0.2, 108, 66, 96, 22, 36.9), (3.0, 104, 64, 92, 20, 36.8)],
         ecg=(0.3, "Normal sinus", "Normal", "Inverted", "Pathological", "Inferior", ""),
         imaging=[("X-ray", 0.6), ("Echocardiography", 2.0)],
         note="66-year-old woman who had about two hours of chest heaviness with sweating yesterday evening and did not seek care. The heaviness has gone, but today she is short of breath walking across the room and very tired. No fever or cough. History of type 2 diabetes and stage 3 chronic kidney disease. No previous heart attack."),
    dict(id="DEMO0010", hospital=5, t0="2026-12-05T21:10:00Z", age=47, sex="F", income="4",
         scenario="Palpitations and lightheadedness, normal ECG apart from fast rate, troponin not measured",
         comorbidities=[],
         reasons=["Palpitations", "Lightheadedness"],
         labs=[("haemoglobin", 134, 0.7), ("wbc", 6.1, 0.7), ("sodium", 140, 0.7), ("potassium", 3.6, 0.7),
               ("creatinine", 64, 0.7), ("glucose", 5.4, 0.7)],
         vitals=[(0.2, 128, 80, 116, 18, 36.7), (1.5, 122, 76, 92, 16, 36.7)],
         ecg=(0.3, "Sinus tachycardia", "Normal", "Normal", "Normal", "", ""),
         imaging=[],
         note="47-year-old woman with a racing heartbeat and lightheadedness that started during a stressful meeting two hours ago and is now settling. No chest pain, no shortness of breath, no sweating, no fainting. No past medical history and takes no regular medication."),
    dict(id="DEMO0011", hospital=1, t0="2026-12-06T04:50:00Z", age=88, sex="M", income="1",
         scenario="Abdominal illness: no ECG and no troponin recorded",
         comorbidities=["Malignancy", "Mild liver disease"],
         reasons=["Abdominal pain", "Vomiting", "Diarrhea"],
         labs=[("haemoglobin", 102, 1.3), ("wbc", 13.0, 1.3), ("sodium", 130, 1.3), ("potassium", 3.3, 1.3),
               ("creatinine", 118, 1.3), ("glucose", 6.6, 1.3), ("urea", 12.9, 1.3)],
         vitals=[(0.5, 98, 56, 102, 18, 37.4)],
         ecg=None,
         imaging=[("X-ray", 1.1), ("CT", 2.4)],
         note="88-year-old man with two days of cramping lower abdominal pain, vomiting and watery diarrhea after a family meal. He is drinking little. No chest pain and no breathlessness. History of colon cancer treated with surgery and mild liver disease."),
    dict(id="DEMO0012", hospital=3, t0="2026-12-06T23:35:00Z", age=62, sex="M", income="3",
         scenario="Heart failure flare: breathless with leg swelling, atrial fibrillation, mildly raised flat troponin",
         comorbidities=["Congestive heart failure", "Chronic kidney disease"],
         reasons=["Shortness of breath", "Leg swelling", "Reduced exercise tolerance"],
         labs=[(TROP, 38, 0.6), (TROP, 41, 3.5), ("haemoglobin", 128, 0.6), ("wbc", 8.3, 0.6), ("sodium", 133, 0.6),
               ("potassium", 4.9, 0.6), ("creatinine", 131, 0.6), ("glucose", 6.9, 0.6), ("urea", 12.0, 0.6)],
         vitals=[(0.2, 142, 90, 118, 26, 36.6), (2.0, 130, 82, 98, 22, 36.6)],
         ecg=(0.4, "Atrial fibrillation", "Normal", "Nonspecific abnormality", "Normal", "", ""),
         imaging=[("X-ray", 0.6), ("Echocardiography", 4.0)],
         note="62-year-old man with five days of increasing breathlessness, now unable to lie flat, and swelling of both ankles. He ran out of his water tablets last week. No chest pain, no sweating. No fever or cough. History of heart failure with a weak heart muscle and stage 3 chronic kidney disease. Coronary angiogram two years ago showed no blockages."),
]


def at(t0: str, hours: float) -> str:
    return (datetime.strptime(t0, "%Y-%m-%dT%H:%M:%SZ") + timedelta(hours=hours)).strftime("%Y-%m-%dT%H:%M:%SZ")


def write(name: str, header: list, rows: list) -> None:
    with open(OUT / name, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(header)
        w.writerows(rows)
    print(f"{name}: {len(rows)} rows")


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    enc, com, labs, vit, img, ecg, reasons, notes, scen = [], [], [], [], [], [], [], [], []
    for p in PATIENTS:
        i, t0 = p["id"], p["t0"]
        enc.append([i, p["hospital"], t0, p["age"], p["sex"], p["income"]])
        com += [[i, c] for c in p["comorbidities"]]
        reasons += [[i, r] for r in p["reasons"]]
        for k, (test, value, h) in enumerate(p["labs"], 1):
            labs.append([i, f"{i}-L{k:02d}", test, value, UNITS[test], at(t0, h), at(t0, h + 0.9)])
        for h, *values in p["vitals"]:
            vit += [[i, at(t0, h), v, x, UNITS[v]] for v, x in zip(["sbp", "dbp", "hr", "respiratory_rate", "temperature"], values)]
        img += [[i, f"{i}-O{k:02d}", m, at(t0, h)] for k, (m, h) in enumerate(p["imaging"], 1)]
        if p["ecg"]:
            h, *findings = p["ecg"]
            ecg.append([i, at(t0, h), *findings])
        notes.append([i, p["note"]])
        scen.append([i, p["scenario"]])
    write("encounters.csv", ["encounter_num", "hospital_num", "presentation_time", "age", "sex", "income_quintile"], enc)
    write("comorbidities.csv", ["encounter_num", "comorbidity"], com)
    write("labs.csv", ["encounter_num", "lab_id", "test_name", "value", "unit", "collection_time", "result_available_time"], labs)
    write("vitals.csv", ["encounter_num", "measurement_time", "vital_type", "value", "unit"], vit)
    write("imaging.csv", ["encounter_num", "order_id", "modality", "order_time"], img)
    write("ecg.csv", ["encounter_num", "performed_date_time", "rhythm", "st_segment", "t_wave", "q_wave", "affected_region", "conduction_abnormality"], ecg)
    write("admission_reasons.csv", ["encounter_num", "admission_reason"], reasons)
    write("presenting_complaint.csv", ["encounter_num", "complaint_text"], notes)
    # Not an HDN table: what each fictional case is meant to show. There is no labels.csv because nobody here has an outcome.
    write("scenarios.csv", ["encounter_num", "scenario"], scen)


if __name__ == "__main__":
    main()
