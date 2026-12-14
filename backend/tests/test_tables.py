"""Offline tests for merging the coded demo tables into an extracted input."""

from backend import tables
from backend.schemas import ClinicalInput


def test_unknown_encounter_changes_nothing():
    x = ClinicalInput(age=50, troponin_ng_l=[12])
    assert tables.merge(x, "okafor-variant") == (x, []) and tables.merge(x, None) == (x, [])


def test_shah_tables_give_the_scenario_inputs_under_both_ids():
    for i in ("shah-demo", "DEMO0001"):
        x, notes = tables.merge(ClinicalInput(), i)
        assert (x.age, x.sex, x.troponin_ng_l, x.resp_rate_first) == (64, "M", [185, 342], 24)
        assert sorted(x.comorbidities) == ["Chronic kidney disease", "Diabetes", "Peripheral vascular disease"]
        assert x.ecg.t_inverted and x.ecg.q_pathological and not x.ecg.st_elevation
        assert x.symptoms.sweating and not x.symptoms.chest_discomfort and "DEMO0001" in notes[0]


def test_tables_win_over_the_note_and_say_so():
    wrong = ClinicalInput(age=60, sex="M", troponin_ng_l=[64, 61], comorbidities=["Chronic kidney disease"],
                          prior_ischemic_heart_disease=True)
    x, notes = tables.merge(wrong, "DEMO0006")
    assert x.age == 69 and x.troponin_ng_l == [61, 64] and len(x.comorbidities) == 4
    assert x.prior_ischemic_heart_disease  # not in any table: stays as extracted
    assert any("age" in n and "troponin_ng_l" in n for n in notes)


def test_no_ecg_and_no_troponin_stay_missing():
    x, _ = tables.merge(ClinicalInput(troponin_ng_l=[5], ecg={"t_inverted": True}), "DEMO0011")
    assert x.ecg is None and x.troponin_ng_l == []


def test_admission_reasons_only_add_symptoms():
    x, notes = tables.merge(ClinicalInput(symptoms={"radiation": True}), "DEMO0009")
    assert x.symptoms.chest_discomfort and x.symptoms.radiation and any("admission reasons" in n for n in notes)


def test_sex_comes_from_the_patient_record_when_the_note_gives_none():
    from backend.app import _from_records
    x, notes, sources = _from_records(ClinicalInput(age=64), ["sex not found in the facts: the model will impute it"], None, "shah-demo")
    assert x.sex == "M" and sources == {"sex": "patient record (FHIR Patient.gender)"} and not notes
    x, notes, _ = _from_records(ClinicalInput(sex="F"), [], None, "shah-demo")
    assert x.sex == "M" and "differs from the patient record" in notes[0]
    x, _, sources = _from_records(ClinicalInput(), [], "DEMO0003", "DEMO0003")
    assert x.sex == "F" and sources["sex"] == "coded encounter tables"
    x, notes, sources = _from_records(ClinicalInput(sex="F"), ["n"], "okafor-variant", None)
    assert x.sex == "F" and notes == ["n"] and sources == {}


def test_roster_ids_in_lower_case_find_their_tables():
    assert tables.structured("demo0006")["troponin_ng_l"] == [61, 64]
