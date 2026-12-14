"""Offline tests: no Cohere calls. The model fixture holds rounded weights from
docs/final/final.md, so the demo-case check has a tolerance."""

from pathlib import Path

import joblib
import pytest
from fastapi.testclient import TestClient

from backend import model
from backend.app import app
from backend.mapping import facts_to_input
from extraction.extract import Fact

FIXTURE = Path(__file__).parent / "fixtures" / "mi_model_rounded.json"

# Mr. Shah, the challenge brief's demo case, as the notebook encodes him (predicted 0.616 there).
SHAH = {
    "age": 64, "sex": "M",
    "comorbidities": ["Diabetes", "Chronic kidney disease", "Peripheral vascular disease"],
    "prior_ischemic_heart_disease": False,
    "troponin_ng_l": [185, 342],
    "ecg": {"st_elevation": False, "st_depression": False, "t_inverted": True, "q_pathological": True},
    "symptoms": {"chest_discomfort": False, "radiation": False, "sweating": True, "cough_or_fever": False},
    "resp_rate_first": 24,
}


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("MODEL_PATH", str(FIXTURE))
    return TestClient(app)


def test_voice_module_served_as_javascript(client):
    response = client.get("/voice-panel.mjs")
    assert response.status_code == 200
    assert response.headers["content-type"].split(";")[0] == "text/javascript"


def test_shah_matches_notebook(client):
    r = client.post("/predict", json=SHAH).json()
    assert r["model_status"] == "ready" and r["imputed"] == []
    assert r["probability"] == pytest.approx(0.616, abs=0.01)
    assert r["features"]["trop_log_max"] == pytest.approx(2.534, abs=1e-3)
    assert r["features"]["trop_abs_log_change"] == pytest.approx(0.267, abs=1e-3)
    assert r["features"]["cm_count"] == 3
    assert r["contributions"][0]["feature"] == "trop_log_max"


def test_unknowns_are_imputed_and_disclosed(client):
    r = client.post("/predict", json={}).json()
    assert set(r["imputed"]) == {"age", "male", "resp_rate_first"}
    assert r["features"]["trop_measured"] == 0 and r["features"]["ecg_done"] == 0


def test_pending_when_no_model(monkeypatch, tmp_path):
    monkeypatch.setenv("MODEL_PATH", str(tmp_path / "missing.joblib"))
    r = TestClient(app).post("/predict", json=SHAH).json()
    assert r["model_status"] == "pending" and r["probability"] is None and r["warnings"]


def test_joblib_and_json_load_the_same(tmp_path):
    artifact = model.load_artifact(FIXTURE)
    joblib.dump(artifact, tmp_path / "m.joblib")
    assert model.load_artifact(tmp_path / "m.joblib") == artifact


def test_bad_input_rejected(client):
    assert client.post("/predict", json={"comorbidities": ["Hypertension"]}).status_code == 422


def _fact(i, field, value="", unit="", time=None, status="present"):
    return Fact(id=f"f{i}", field=field, value=value, unit=unit, observed_time=time, status=status, source_text="x")


def test_facts_to_input():
    facts = [
        _fact(1, "age", "64"), _fact(2, "sex", "male"), _fact(3, "chest_pain", status="absent"),
        _fact(4, "diaphoresis"), _fact(5, "troponin", "342", "ng/L", "3 hours"),
        _fact(6, "troponin", "185", "ng/L", "initial"), _fact(7, "ckd"), _fact(8, "diabetes"),
        _fact(9, "ecg_t_wave_inversion"), _fact(10, "ecg_st_elevation", status="absent"),
        _fact(11, "ecg_st_depression", time="12 months earlier"), _fact(12, "respiratory_rate", "24", "/min"),
        _fact(13, "hypertension"),
    ]
    x, _ = facts_to_input(facts)
    assert (x.age, x.sex, x.resp_rate_first) == (64, "M", 24)
    assert x.troponin_ng_l == [185, 342]
    assert x.comorbidities == ["Chronic kidney disease", "Diabetes"]
    assert x.symptoms.sweating and not x.symptoms.chest_discomfort
    assert x.ecg.t_inverted and not x.ecg.st_elevation and not x.ecg.st_depression


def test_no_ecg_facts_means_no_ecg():
    x, _ = facts_to_input([_fact(1, "age", "50")])
    assert x.ecg is None and x.troponin_ng_l == []


def test_fresh_organizer_extraction_reads_both_labeled_rows(monkeypatch):
    from extraction.extract import extract
    monkeypatch.setattr("extraction.extract.call_llm", lambda note, client: [])
    note = (Path(__file__).resolve().parents[2] / "frontend/notes/shah.txt").read_text(encoding="utf-8")
    facts = extract(note).facts
    assert any(f.field == "home_medication" and f.value == "Acetylsalicylic acid 81 mg PO daily" for f in facts)
    assert any(f.field == "chest_pain" and f.status == "absent" for f in facts)
    assert [(fact.value, fact.unit) for fact in facts if fact.field == "troponin"] == [("185", "ng/L"), ("342", "ng/L")]
    assert all(fact.source_text in note for fact in facts)
    assert not extract(note.replace("185 ng/L", "pending")).facts


def test_troponin_without_times_keeps_note_order():
    x, notes = facts_to_input([_fact(1, "troponin", "185", "ng/L"), _fact(2, "troponin", "342", "ng/L", "3 hours")])
    assert x.troponin_ng_l == [185, 342] and any("note order" in n for n in notes)


def test_family_history_is_not_prior_heart_disease():
    x, _ = facts_to_input([_fact(1, "family_history_cad"), _fact(2, "peripheral_vascular_disease")])
    assert not x.prior_ischemic_heart_disease and x.comorbidities == ["Peripheral vascular disease"]


def test_unit_written_inside_value_is_split():
    from extraction.extract import FactDraft, drafts_to_result
    note = "Troponin 52 ng/L initially, 118 ng/L at 3 hours. BP 148/92."
    mk = lambda field, value, time, quote: FactDraft(field=field, value=value, unit="", observed_time=time,
                                                    status="present", source_text=quote)
    r = drafts_to_result([mk("troponin", "52 ng/L", "initial", "52 ng/L"), mk("troponin", "118 ng/L", "3 hours", "118 ng/L"),
                          mk("blood_pressure", "148/92", "", "148/92")], note)
    assert [(f.value, f.unit) for f in r.facts] == [("52", "ng/L"), ("118", "ng/L"), ("148/92", "")]
    assert r.troponin_change.percent_change == 126.9


@pytest.mark.parametrize("value,quote,expected", [("male", "man", "M"), ("", "64-year-old man", "M"),
                                                  ("F", "woman", "F"), ("female", "61-year-old woman", "F"), ("", "patient", None)])
def test_sex_parsing(value, quote, expected):
    f = Fact(id="f1", field="sex", value=value, status="present", source_text=quote)
    assert facts_to_input([f])[0].sex == expected


def test_frontend_is_served(client):
    r = client.get("/")
    assert r.status_code == 200 and "/predict" in r.text
    assert client.get("/health").json()["status"] == "ok"


# --------------------------------------------------------------------------- uncertainty interval

def test_no_interval_without_bootstrap(client):
    r = client.post("/predict", json=SHAH).json()
    assert r["interval"] is None and any("interval" in w for w in r["warnings"])


def test_bootstrap_interval_brackets_estimate():
    import random
    from backend.schemas import ClinicalInput
    m = model.load_artifact(FIXTURE)
    rng = random.Random(0)
    raw = {k: m["weight"][k] / m["scale_sd"][k] for k in m["features"]}
    intercept = m["intercept"] - sum(raw[k] * m["scale_mean"][k] for k in m["features"])
    m["bootstrap"] = {"intercept": [intercept + rng.gauss(0, 0.1) for _ in range(200)],
                      "coef": {k: [raw[k] * (1 + rng.gauss(0, 0.05)) for _ in range(200)] for k in m["features"]}}
    r = model.predict(ClinicalInput(**SHAH), m)
    assert r.interval.n_resamples == 200 and r.interval.level == 0.9
    assert r.interval.low < r.probability < r.interval.high
    assert not any("interval" in w for w in r.warnings)


# --------------------------------------------------------------------------- evidence search

class _FakeRerank:
    def rerank(self, model, query, documents, top_n):
        from types import SimpleNamespace as NS
        order = sorted(range(len(documents)), key=lambda i: -("kidney" in documents[i]))
        return NS(results=[NS(index=i, relevance_score=1.0 - n / 10) for n, i in enumerate(order)])


def test_query_has_findings_but_no_identifiers():
    from backend import evidence
    from backend.schemas import ClinicalInput
    q = evidence.build_query("How should troponin be read in kidney disease?", ClinicalInput(**SHAH))
    assert "rising high-sensitivity troponin (185 to 342 ng/L)" in q and "chronic kidney disease" in q
    assert "no chest pain" in q and "no ST elevation" in q
    assert "Shah" not in q and "64" not in q


def test_ccs_retrieves_by_embed_then_rerank(monkeypatch):
    from types import SimpleNamespace as NS
    from backend import ccs_retrieval as ccs
    calls = []
    source = ccs.catalog()[-1]
    class Client:
        def embed(self, **kw):
            calls.append(kw["input_type"])
            vectors = [[1, 0] if source["text"] in t or kw["input_type"] == "search_query" else [0, 1] for t in kw["texts"]]
            return NS(embeddings=NS(float_=vectors))

        def rerank(self, **kw):
            assert len(kw["documents"]) == 12 and source["text"] in kw["documents"][0]
            return NS(results=[NS(index=0, relevance_score=0.93)])
    monkeypatch.setattr(ccs, "get_client", Client)
    ccs.document_index.cache_clear()
    try:
        query = ccs.case_query("Guidelines?", "rising troponin", 0.28)
        assert "28.00%" in query and "rising troponin" in query
        for _ in range(2):
            result = ccs.retrieve(query, 1)
            assert result.passages[0].url == source["url"]
        assert calls == ["search_document", "search_query", "search_query"]
        assert {p["url"].split("#")[0] for p in ccs.catalog()} == {url for _, url in ccs.SOURCES.values()}
    finally:
        ccs.document_index.cache_clear()


def test_review_items_with_unknown_citations_are_dropped():
    from types import SimpleNamespace as NS
    import json as _json
    from backend import evidence
    from backend.schemas import Passage
    item = lambda title, f, p: {"heading": title, "review_question": "q", "why_it_applies": "w", "fact_ids": f, "passage_ids": p, "unresolved": []}
    payload = {"items": [item("good", ["f1"], ["p-1"]), item("bad passage", ["f1"], ["p-9"]), item("no fact", [], ["p-1"])]}
    fake = NS(chat=lambda **kw: NS(message=NS(content=[NS(type="text", text=_json.dumps(payload))])))
    passage = Passage(id="p-1", url="https://ccs.ca/x", title="t", publisher="ccs.ca", text="x", relevance=0.9)
    r = evidence.draft_review_items([_fact(1, "troponin", "185", "ng/L")], [passage], client=fake)
    assert [i.title for i in r.items] == ["good"] and len(r.dropped) == 2


def test_sex_falls_back_to_note_text():
    x, notes = facts_to_input([_fact(1, "age", "64")], "Mr. Shah is a 64-year-old man presenting with dyspnea.")
    assert x.sex == "M" and any("read from the note" in n for n in notes)
    assert facts_to_input([_fact(1, "age", "61")], "Sex: Female")[0].sex == "F"
    assert facts_to_input([_fact(1, "age", "61")], "an adult with dyspnea")[0].sex is None


def test_age_falls_back_to_note_text():
    x, notes = facts_to_input([_fact(1, "sex", "male")], "Age: 64 years\nMr. Shah is a 64-year-old man.")
    assert x.age == 64 and any("age was not among" in n for n in notes)
    assert facts_to_input([_fact(1, "sex", "female")], "Ms. Okafor is a 61-year-old woman")[0].age == 61
    assert facts_to_input([_fact(1, "sex", "male")], "an adult with dyspnea")[0].age is None
    assert facts_to_input([_fact(1, "age", "70")], "Age: 64")[0].age == 70  # an extracted fact wins


def test_review_schema_keeps_all_required_fields():
    from backend import evidence
    from extraction.extract import _inline_schema
    item = _inline_schema(evidence._ItemList)["properties"]["items"]["items"]
    assert set(item["required"]) == set(item["properties"])


def test_placeholder_is_unavailable_on_clinical_routes(monkeypatch, tmp_path):
    import json
    path = tmp_path / "mi_model.json"
    artifact = model.load_artifact(FIXTURE)
    artifact["_note"] = "PLACEHOLDER, with simulated bootstrap"
    path.write_text(json.dumps(artifact), encoding="utf-8")
    monkeypatch.setenv("MODEL_PATH", str(path))
    client = TestClient(app)
    assert client.get("/health").json()["model_status"] == "pending"
    assert client.post("/predict", json=SHAH).json()["probability"] is None
