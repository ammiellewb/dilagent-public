"""Deterministic mapping from verified extraction facts to a /predict body.

Only facts with status "present" set anything. A finding the note does not
mention stays at the training default (flag off), which is how the training
data treated it. Anything the mapper is unsure about is reported in notes so a
clinician can correct the proposed input before it is scored.
"""

from __future__ import annotations

import re

from extraction.extract import Fact, _hours

from backend.schemas import ClinicalInput, Ecg, Symptoms

_NUM = re.compile(r"\d+(?:\.\d+)?")
_PRIOR_TIME = re.compile(r"earlier|prior|previous|ago|old|last (year|month|week)", re.I)

# field-name pattern -> comorbidity table category
COMORBIDITY_PATTERNS = [
    (r"ckd|chronic_kidney|renal_(disease|failure)", "Chronic kidney disease"),
    (r"diabet", "Diabetes"),
    (r"heart_failure|(^|_)chf($|_)", "Congestive heart failure"),
    (r"copd|chronic_pulmonary|emphysema", "Chronic pulmonary disease, including COPD"),
    (r"peripheral_(arter|vascul)|(^|_)pad($|_)|(^|_)pvd($|_)", "Peripheral vascular disease"),
    (r"stroke|cerebrovascular|(^|_)tia($|_)", "Cerebrovascular disease"),
    (r"dementia", "Dementia"),
    (r"malignan|cancer", "Malignancy"),
    (r"peptic_ulcer", "Peptic ulcer disease"),
    (r"hiv|aids", "AIDS/HIV"),
    (r"hemiplegia|paraplegia", "Hemiplegia or paraplegia"),
    (r"rheumat|connective_tissue|lupus", "Rheumatic/connective-tissue disease"),
]
PRIOR_IHD = re.compile(r"prior_mi|previous_mi|stent|(^|_)pci($|_)|cabg|bypass|coronary_artery_disease|^cad$|ischemic_heart|(^|_)ihd($|_)")
ECG_FLAGS = {"ecg_st_elevation": "st_elevation", "ecg_st_depression": "st_depression",
             "ecg_t_wave_inversion": "t_inverted", "ecg_q_waves": "q_pathological"}
SYMPTOM_FLAGS = {"chest_pain": "chest_discomfort", "radiation_of_pain": "radiation", "diaphoresis": "sweating"}


def _number(value: str):
    m = _NUM.search(value)
    return float(m.group()) if m else None


_AGE_IN_NOTE = re.compile(r"\bage\s*[:\-]\s*(\d{1,3})\b|\b(\d{1,3})[- ]year[- ]old\b", re.I)
_SEX_IN_NOTE = re.compile(r"\bsex\s*[:\-]\s*(male|female|m|f)\b|year[- ]old\s+(man|woman|male|female)\b", re.I)


def facts_to_input(facts: list[Fact], note_text: str = "") -> tuple[ClinicalInput, list[str]]:
    notes: list[str] = []
    present = [f for f in facts if f.status == "present"]
    by_field = lambda name: [f for f in present if f.field == name]

    age = next((_number(f.value) for f in by_field("age")), None)
    sex_text = " ".join(f"{f.value} {f.source_text}" for f in by_field("sex")).lower()
    sex = ("F" if re.search(r"\b(female|woman|f)\b", sex_text)
           else "M" if re.search(r"\b(male|man|m)\b", sex_text) else None)

    if age is None and (m := _AGE_IN_NOTE.search(note_text)):
        age = float(m.group(1) or m.group(2))
        notes.append(f"age was not among the extracted facts; read from the note text ({m.group(0)!r})")
    if sex is None and (m := _SEX_IN_NOTE.search(note_text)):
        word = (m.group(1) or m.group(2)).lower()
        sex = "F" if word in ("female", "f", "woman") else "M"
        notes.append(f"sex was not among the extracted facts; read from the note text ({m.group(0)!r})")

    # Same ordering rule as extraction.troponin_change: by parsed hours when every result has one,
    # otherwise the order the facts appear in (the note's order).
    trops = []
    for f in by_field("troponin"):
        v = _number(f.value)
        if v is None:
            continue
        if f.unit.strip().lower() != "ng/l":
            notes.append(f"troponin {f.value} {f.unit or '(no unit)'} skipped: the model expects ng/L")
            continue
        trops.append((_hours(f), v))
    hours = [h for h, _ in trops]
    if all(h is not None for h in hours) and len(set(hours)) == len(hours):
        trops.sort(key=lambda p: p[0])
    elif len(trops) > 1:
        notes.append("troponin results kept in note order (a collection time is missing): confirm first and last")
    troponin = [v for _, v in trops]

    # findings quoted from an old ECG ("12 months earlier") are not the current ECG
    ecg_now = [f for f in facts if f.field.startswith("ecg_") and f.field != "ecg_change_chronicity"
               and not _PRIOR_TIME.search(f.observed_time or "")]
    ecg = None
    if ecg_now:
        ecg = Ecg(**{flag: any(f.field == field and f.status == "present" for f in ecg_now)
                     for field, flag in ECG_FLAGS.items()})
        if ecg.q_pathological:
            notes.append("Q waves mapped to q_pathological: confirm they are pathological")

    symptoms = Symptoms(
        **{flag: any(f.field == field for f in present) for field, flag in SYMPTOM_FLAGS.items()},
        cough_or_fever=any(re.search(r"cough|fever|chill", f.field) for f in present),
    )

    comorbidities = []
    for f in present:
        for pattern, category in COMORBIDITY_PATTERNS:
            if re.search(pattern, f.field) and category not in comorbidities:
                comorbidities.append(category)
    notes.append("comorbidities are matched by field name; check the list against the note "
                 "(only the 14 table categories count, liver disease is not auto-mapped)")

    rr = next((_number(f.value) for f in by_field("respiratory_rate")), None)
    for label, v in (("age", age), ("sex", sex), ("respiratory rate", rr)):
        if v is None:
            notes.append(f"{label} not found in the facts: the model will impute it")

    return ClinicalInput(
        age=age, sex=sex, comorbidities=comorbidities,
        prior_ischemic_heart_disease=any(PRIOR_IHD.search(f.field) for f in present),
        troponin_ng_l=troponin, ecg=ecg, symptoms=symptoms, resp_rate_first=rr,
    ), notes
