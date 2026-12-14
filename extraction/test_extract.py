"""Tests for extraction and updates. Run from the repo root:

    python -m pytest extraction/test_extract.py -v -rs

OFFLINE tests use a fake Cohere client with a fixed response (good facts plus
deliberately bad ones), so they test the Python guards, not the model.
LIVE tests call Cohere for real and are skipped when there is no key/cohere
package, or (for Shah) while fixtures/shah.txt is still empty.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

from extraction.config import MODEL, has_live_access
from extraction.extract import (
    RESPONSE_SCHEMA, ExtractionResult, Fact, _FORBIDDEN_FIELD, extract, get_status, load_note,
)
from extraction.update import apply_update, merge

FX = Path(__file__).parent / "fixtures"
SYMPTOMS = {"chest_pain", "dyspnea", "diaphoresis", "nausea", "palpitations", "syncope", "radiation_of_pain"}
ECG_FIELDS = {"ecg_change_chronicity", "ecg_t_wave_inversion", "ecg_q_waves"}

live = pytest.mark.skipif(not has_live_access(), reason="LIVE: no cohere package or no CO_API_KEY/COHERE_API_KEY")


# --------------------------------------------------------------------------- shared rule checks

def _n(text: str) -> str:
    return " ".join(text.split())


def check_common(note: str, res: ExtractionResult) -> None:
    for f in res.facts:
        assert _n(f.source_text) in _n(note), f"quote not in note: {f}"
        assert not _FORBIDDEN_FIELD.search(f.field), f"probability/risk/diagnosis fact: {f}"
        if f.unit:
            assert _n(f.unit) in _n(f.source_text), f"unit not as written: {f}"
        if "normal" in f.value.lower():
            assert "normal" in f.source_text.lower(), f"invented 'normal': {f}"


def check_meds(res: ExtractionResult, home: set[str], given: set[str]) -> None:
    """Every drug in `home` is a home_medication; medication_given contains exactly `given`."""
    meds = [f for f in res.facts if f.field in {"home_medication", "medication_given"}]
    for drug in home:
        hits = {f.field for f in meds if drug.lower() in (f.value + " " + f.source_text).lower()}
        assert hits == {"home_medication"}, f"{drug}: {hits or 'missing'}"
    given_text = " ".join(f.value + " " + f.source_text for f in meds if f.field == "medication_given").lower()
    for drug in given:
        assert drug.lower() in given_text, f"{drug} not recorded as given in hospital"
    if not given:
        assert not [f for f in meds if f.field == "medication_given"], "home meds recorded as given in hospital"


def check_troponins(res: ExtractionResult, v1: str, v2: str, unit: str, delta: float, pct: float) -> None:
    trops = [f for f in res.facts if f.field == "troponin"]
    for v in (v1, v2):
        assert [f for f in trops if f.value == v and f.unit == unit], f"missing troponin {v} {unit}: {trops}"
    tc = res.troponin_change
    assert tc is not None, "troponin change was not computed"
    assert (tc.first_value, tc.second_value, tc.unit) == (float(v1), float(v2), unit)
    assert tc.absolute_change == pytest.approx(delta)
    assert tc.percent_change == pytest.approx(pct, abs=0.1)


def check_rates(res: ExtractionResult, hr: str, ecg: str) -> None:
    assert [f for f in res.facts if f.field == "heart_rate" and f.value == hr], "heart_rate missing"
    assert [f for f in res.facts if f.field == "ecg_rate" and f.value == ecg], "ecg_rate missing"


def check_denies_chest_pain(note: str, res: ExtractionResult) -> bool:
    if not re.search(r"denies\b[^.]*\bchest pain", note, re.I):
        return False  # rule not exercised by this note
    assert get_status(res.facts, "chest_pain") == "absent"
    return True


def check_ecg_update(current: list[Fact], upd) -> None:
    reasons = " ".join(c.reason for c in upd.changed)
    assert "resolv" not in reasons.lower()
    chron = [c for c in upd.changed if c.before.field == "ecg_change_chronicity"]
    assert chron, f"ECG chronicity did not change: {reasons}"
    assert chron[0].before.value.lower() == "unknown if new"
    assert chron[0].after.value.lower() == "pre-existing"
    assert {c.before.field for c in upd.changed} <= ECG_FIELDS, f"non-ECG fact changed: {reasons}"
    unchanged_ids = {f.id for f in upd.unchanged}
    for f in current:
        if f.field == "troponin" or f.field in SYMPTOMS:
            assert f.id in unchanged_ids, f"{f.field} should be unchanged"


# --------------------------------------------------------------------------- OFFLINE (fake client)

class FakeClient:
    def __init__(self, drafts: list[dict]):
        self.payload = json.dumps({"facts": drafts})
        self.calls: list[dict] = []

    def chat(self, **kwargs):
        self.calls.append(kwargs)
        return SimpleNamespace(message=SimpleNamespace(content=[SimpleNamespace(text=self.payload)]))


def d(field, value, unit, time, status, quote):
    return {"field": field, "value": value, "unit": unit, "observed_time": time, "status": status, "source_text": quote}


VARIANT_GOOD = [
    d("chest_pain", "", "", "", "absent", "She denies chest pain."),
    d("syncope", "", "", "", "absent", "No syncope."),
    d("dyspnea", "", "", "", "present", "shortness of breath"),
    d("heart_rate", "104", "", "on arrival", "present", "HR 104"),
    d("ecg_rate", "101", "", "", "present", "rate of 101"),
    d("ecg_st_depression", "V4-V6", "", "", "present", "ST depression in V4-V6"),
    d("troponin", "52", "ng/L", "Initial", "present", "Initial high-sensitivity troponin I 52 ng/L"),
    d("troponin", "118", "ng/L", "3 hours", "present", "repeat at 3 hours 118 ng/L"),
    d("home_medication", "aspirin 81 mg daily", "", "", "present", "aspirin 81 mg daily"),
    d("medication_given", "aspirin 324 mg", "", "", "present", "given aspirin 324 mg chewed"),
]
VARIANT_BAD = [
    d("troponin", "60", "ng/L", "6 hours", "present", "troponin at 6 hours 60 ng/L"),      # invented quote
    d("troponin", "0.052", "ug/L", "Initial", "present", "Initial high-sensitivity troponin I 52 ng/L"),  # converted
    d("troponin_delta", "66", "ng/L", "", "present", "repeat at 3 hours 118 ng/L"),       # LLM did the maths
    d("mi_probability", "0.7", "", "", "present", "She denies chest pain."),              # probability
    d("potassium", "normal", "", "", "present", "Vitals on arrival"),                     # unmentioned -> 'normal'
]


@pytest.fixture(scope="module")
def variant_note() -> str:
    return load_note(FX / "variant_okafor.txt")


def test_offline_request_shape(variant_note):
    client = FakeClient(VARIANT_GOOD)
    extract(variant_note, client)
    call = client.calls[0]
    assert call["model"] == MODEL
    assert call["response_format"] == {"type": "json_object", "json_schema": RESPONSE_SCHEMA}
    assert call["thinking"]["type"] == "enabled" and call["thinking"]["token_budget"] > 0
    assert "$ref" not in json.dumps(RESPONSE_SCHEMA)
    assert RESPONSE_SCHEMA["properties"]["facts"]["items"]["properties"]["status"]["enum"] == ["present", "absent", "unknown"]


def test_offline_guards_drop_bad_facts(variant_note):
    res = extract(variant_note, FakeClient(VARIANT_GOOD + VARIANT_BAD))
    rejected = {r.draft.field + ":" + r.draft.value for r in res.rejected}
    assert rejected == {"troponin:60", "troponin:0.052", "troponin_delta:66", "mi_probability:0.7", "potassium:normal"}
    check_common(variant_note, res)
    check_troponins(res, "52", "118", "ng/L", 66, 126.9)
    check_rates(res, "104", "101")
    assert check_denies_chest_pain(variant_note, res)
    assert get_status(res.facts, "potassium") == "unknown"
    assert get_status(res.facts, "ecg_change_chronicity") == "unknown"  # added in code
    check_meds(res, home={"aspirin 81"}, given={"324"})


SHAH_DRAFTS = [  # fixed response quoting the real Shah note, table line breaks included
    d("chest_pain", "", "", "", "absent", "denies chest pain or pressure"),
    d("nausea", "", "", "", "present", "He reports associated nausea"),
    d("heart_rate", "98", "beats/min", "initial", "present", "Heart rate\n98 beats/min"),
    d("ecg_rate", "98", "beats/min", "", "present", "Normal sinus rhythm at 96 beats/min"),  # wrong number
    d("ecg_rate", "96", "beats/min", "", "present", "Normal sinus rhythm at 96 beats/min"),
    d("ecg_t_wave_inversion", "", "", "", "present", "T-wave inversions"),
    d("ecg_q_waves", "", "", "", "present", "pathological Q waves"),
    d("troponin", "185", "ng/L", "initial", "present", "High-sensitivity troponin I\n185 ng/L"),
    d("troponin", "342", "ng/L", "3 hours", "present", "Repeat high-sensitivity troponin I at 3 hours: 342 ng/L"),
    d("creatinine", "186", "umol/L", "", "present", "Creatinine\n186 µmol/L"),  # unit not as written
    d("home_medication", "Acetylsalicylic acid 81 mg PO daily", "", "", "present", "Acetylsalicylic acid\n81 mg PO daily"),
    d("home_medication", "Bisoprolol 5 mg PO daily", "", "", "present", "Bisoprolol\n5 mg PO daily"),
]


def test_offline_shah_with_real_quotes():
    note = load_note(FX / "shah.txt")
    res = extract(note, FakeClient(SHAH_DRAFTS))
    assert {r.draft.field + ":" + r.draft.value for r in res.rejected} == {"ecg_rate:98", "creatinine:186"}
    check_common(note, res)
    check_troponins(res, "185", "342", "ng/L", 157, 84.9)
    check_rates(res, "98", "96")
    assert check_denies_chest_pain(note, res)
    check_meds(res, home={"Acetylsalicylic acid", "Bisoprolol"}, given=set())
    upd = apply_update(res.facts, load_note(FX / "ecg_update.txt"), FakeClient(ECG_UPDATE_DRAFTS))
    check_ecg_update(res.facts, upd)


SHAH_LIKE = [  # hand-built stand-in for Mr. Shah's facts, used only by the offline update test
    Fact(id="f1", field="troponin", value="185", unit="ng/L", observed_time="initial", status="present", source_text="185 ng/L"),
    Fact(id="f2", field="troponin", value="342", unit="ng/L", observed_time="3 hours", status="present", source_text="342 ng/L"),
    Fact(id="f3", field="dyspnea", value="", status="present", source_text="short of breath"),
    Fact(id="f4", field="ecg_t_wave_inversion", value="", status="present", source_text="T-wave inversions"),
    Fact(id="f5", field="ecg_q_waves", value="", status="present", source_text="Q waves"),
    Fact(id="f6", field="ecg_change_chronicity", value="unknown if new", status="unknown", source_text="T-wave inversions"),
]
ECG_UPDATE_DRAFTS = [
    d("ecg_change_chronicity", "pre-existing", "", "", "present",
      "the same T-wave inversions and pathological Q waves were present previously"),
    d("ecg_t_wave_inversion", "", "", "12 months earlier", "present", "same T-wave inversions"),
    d("ecg_q_waves", "", "", "12 months earlier", "present", "pathological Q waves"),
]


def test_offline_ecg_update():
    upd = apply_update(SHAH_LIKE, load_note(FX / "ecg_update.txt"), FakeClient(ECG_UPDATE_DRAFTS))
    check_ecg_update(SHAH_LIKE, upd)
    assert len(upd.changed) == 1 and len(upd.added) == 2 and len(upd.unchanged) == 5


def test_offline_unknown_never_erases_known():
    new = [SHAH_LIKE[5].model_copy(update={"value": "pre-existing", "status": "present"})]
    after = merge(SHAH_LIKE, new).facts
    again = merge(after, [SHAH_LIKE[5]])  # a later note that leaves it open
    assert not again.changed


def test_ecg_update_fixture_marked_fictional():
    raw = (FX / "ecg_update.txt").read_text(encoding="utf-8")
    assert "FICTIONAL DEMO UPDATE" in raw
    assert "FICTIONAL" not in load_note(FX / "ecg_update.txt")


# --------------------------------------------------------------------------- LIVE (real Cohere calls)

@pytest.fixture(scope="module")
def shah_note() -> str:
    note = load_note(FX / "shah.txt")
    if not note:
        pytest.skip("LIVE: fixtures/shah.txt is empty; paste in the official Mr. Shah note")
    return note


@pytest.fixture(scope="module")
def shah_result(shah_note) -> ExtractionResult:
    return extract(shah_note)


@live
def test_live_variant(variant_note):
    res = extract(variant_note)
    for r in res.rejected:
        print(f"rejected {r.draft.field}: {r.reasons}", file=sys.stderr)
    check_common(variant_note, res)
    check_troponins(res, "52", "118", "ng/L", 66, 126.9)
    check_rates(res, "104", "101")
    assert check_denies_chest_pain(variant_note, res)
    assert get_status(res.facts, "potassium") == "unknown"
    check_meds(res, home={"metformin"}, given={"324"})


@live
def test_live_shah_rules(shah_note, shah_result):
    for r in shah_result.rejected:
        print(f"rejected {r.draft.field}: {r.reasons}", file=sys.stderr)
    check_common(shah_note, shah_result)
    check_troponins(shah_result, "185", "342", "ng/L", 157, 84.9)
    check_rates(shah_result, "98", "96")
    check_meds(shah_result, home={"Perindopril", "Metformin", "Acetylsalicylic acid", "Insulin glargine"}, given=set())
    assert get_status(shah_result.facts, "ecg_change_chronicity") == "unknown"
    if not check_denies_chest_pain(shah_note, shah_result):
        print("note: Shah note has no 'denies chest pain'; rule covered by the variant test", file=sys.stderr)


@live
def test_live_shah_ecg_update(shah_result):
    upd = apply_update(shah_result.facts, load_note(FX / "ecg_update.txt"))
    for c in upd.changed:
        print("CHANGED", c.reason, file=sys.stderr)
    check_ecg_update(shah_result.facts, upd)


if __name__ == "__main__":
    sys.exit(pytest.main([__file__, "-v", "-rs"]))
