"""Offline tests for CCS retrieval: the Cohere client is faked."""
from types import SimpleNamespace as NS

import pytest

from backend import ccs_retrieval as ccs
from backend.schemas import ClinicalInput, EvidenceResponse
from extraction.extract import Fact

NORMAL_ECG = {"st_elevation": False, "st_depression": False, "t_inverted": False, "q_pathological": False}
NSTEMI = ClinicalInput(troponin_ng_l=[185, 342], ecg={**NORMAL_ECG, "t_inverted": True})
STEMI = ClinicalInput(troponin_ng_l=[420, 2900], ecg={**NORMAL_ECG, "st_elevation": True})
LOW_RISK = ClinicalInput(troponin_ng_l=[3, 3], ecg=NORMAL_ECG)
FLAT = ClinicalInput(troponin_ng_l=[38, 41], ecg=NORMAL_ECG)


def fact(field, value="", status="present"):
    return Fact(id=field, field=field, value=value, status=status, source_text=value or field)


def tags_of(passages):
    return {ccs.applicability()[p["id"]] for p in passages}


class Client:
    """Every vector is the same, so the shortlist is the first passages that pass the filter."""

    def __init__(self, score=0.9):
        self.score, self.reranked = score, []

    def embed(self, **kw):
        return NS(embeddings=NS(float_=[[1.0, 0.0] for _ in kw["texts"]]))

    def rerank(self, **kw):
        self.reranked.append(kw["documents"])
        score = self.score if callable(self.score) else lambda i: self.score
        return NS(results=[NS(index=i, relevance_score=score(i)) for i in range(kw["top_n"])])


@pytest.fixture
def cohere(monkeypatch):
    client = Client()
    monkeypatch.setattr(ccs, "get_client", lambda: client)
    monkeypatch.delenv("CCS_RELEVANCE_FLOOR", raising=False)
    ccs.document_index.cache_clear()
    yield client
    ccs.document_index.cache_clear()


def test_every_passage_has_a_valid_applies_when():
    rows = ccs._rows()
    assert rows and all(row.get("applies_when") in ccs.APPLIES_WHEN for row in rows)
    assert set(ccs.applicability()) == {p["id"] for p in ccs.catalog()}
    assert len(ccs.applicability()) == len(rows)  # ids are unique
    assert {row["source"] for row in rows} == set(ccs.SOURCES)
    assert all(set(p) == {"id", "title", "text", "url", "publisher"} for p in ccs.catalog())
    # every 2019 STEMI excerpt is tagged as needing ST elevation
    assert {row["applies_when"] for row in rows if row["source"] == "stemi"} == {"st_elevation"}


def test_filter_removes_stemi_passages_without_st_elevation():
    kept, removed = ccs.filter_passages(ccs.catalog(), NSTEMI)
    assert "st_elevation" not in tags_of(kept) and "st_elevation" in tags_of(removed)
    assert not any("STEMI focused update" in p["title"] for p in kept)
    assert {"suspected_or_confirmed_acs", "non_st_elevation_acs"} <= tags_of(kept) and "after_confirmed_mi" not in tags_of(kept)
    assert len(kept) + len(removed) == len(ccs.catalog())


def test_filter_keeps_stemi_passages_with_st_elevation():
    kept, removed = ccs.filter_passages(ccs.catalog(), STEMI)
    assert sum("STEMI focused update" in p["title"] for p in kept) == sum(r["source"] == "stemi" for r in ccs._rows())
    assert tags_of(removed) == {"non_st_elevation_acs", "after_confirmed_mi"}


def test_filter_is_off_without_model_input_and_keeps_when_unsure():
    assert ccs.filter_passages(ccs.catalog(), None) == (ccs.catalog(), [])
    for unsure in (ClinicalInput(), ClinicalInput(troponin_ng_l=[40]), ClinicalInput(ecg=None, troponin_ng_l=[3, 3])):
        kept, removed = ccs.filter_passages(ccs.catalog(), unsure)
        # only the after-MI excerpts go: no confirmed infarction is ever recorded for a patient being assessed
        assert tags_of(removed) == {"after_confirmed_mi"} and len(kept) + len(removed) == len(ccs.catalog())


def test_filter_on_low_and_flat_troponin():
    # No troponin level is read as "low": a flat troponin with a normal ECG removes only the after-MI and STEMI
    # passages, whatever the values are. The relevance floor handles the rest.
    kept, removed = ccs.filter_passages(ccs.catalog(), LOW_RISK)
    assert "suspected_or_confirmed_acs" in tags_of(kept) and tags_of(removed) == {"st_elevation", "after_confirmed_mi"}
    kept, removed = ccs.filter_passages(ccs.catalog(), FLAT)
    assert "suspected_or_confirmed_acs" in tags_of(kept) and tags_of(removed) == {"st_elevation", "after_confirmed_mi"}


def test_filter_uses_facts_for_rhythm_st_elevation_and_history():
    sinus = [fact("ecg_rhythm", "Normal sinus rhythm")]
    assert "atrial_fibrillation" in tags_of(ccs.filter_passages(ccs.catalog(), NSTEMI, sinus)[1])
    for af in ([fact("ecg_rhythm", "Atrial fibrillation")], [fact("atrial_fibrillation", "AF")], []):
        assert "atrial_fibrillation" in tags_of(ccs.filter_passages(ccs.catalog(), NSTEMI, af)[0])
    no_ecg = ClinicalInput(troponin_ng_l=[50, 90])
    assert "st_elevation" in tags_of(ccs.filter_passages(ccs.catalog(), no_ecg, [fact("ecg_st_elevation", status="absent")])[1])
    assert "primary_prevention" in tags_of(ccs.filter_passages(ccs.catalog(), NSTEMI, [fact("prior_pci")])[1])
    known = ClinicalInput(troponin_ng_l=[185, 342], ecg=NORMAL_ECG, prior_ischemic_heart_disease=True)
    assert "primary_prevention" in tags_of(ccs.filter_passages(ccs.catalog(), known)[1])


def test_retrieve_with_two_positional_arguments(cohere):
    result = ccs.retrieve("Guidelines?", 5)
    assert isinstance(result, EvidenceResponse) and result.query == "Guidelines?"
    assert len(result.passages) == 5 and result.warnings == []
    assert len(cohere.reranked[0]) == 25  # five candidates per passage asked for
    ccs.retrieve("Guidelines?", 1)
    assert len(cohere.reranked[1]) == 12
    known = {p["id"]: p for p in ccs.catalog()}
    assert all(p.text == known[p.id]["text"] and p.url == known[p.id]["url"] for p in result.passages)
    assert len(ccs.retrieve("Guidelines?").passages) == 5


def test_retrieve_filters_before_the_shortlist(cohere):
    result = ccs.retrieve("Guidelines?", 5, model_input=NSTEMI)
    assert not any("STEMI focused update" in doc for doc in cohere.reranked[0])
    assert result.passages and not any("STEMI focused update" in p.title for p in result.passages)
    assert len(result.warnings) == 1 and "no ST elevation" in result.warnings[0]
    ccs.retrieve("Guidelines?", 5, model_input=STEMI)
    assert any("STEMI focused update" in doc for doc in cohere.reranked[1])


def test_floor_can_leave_nothing(cohere):
    cohere.score = ccs.RELEVANCE_FLOOR - 0.01
    result = ccs.retrieve("Guidelines?", 5)
    assert result.passages == [] and "relevance floor" in result.warnings[0]
    assert len(ccs.retrieve("Guidelines?", 5, floor=0).passages) == 5


def test_floor_keeps_only_passages_at_or_above_it(cohere, monkeypatch):
    cohere.score = lambda i: [0.5, 0.1, 0.4, 0.05, 0.3][i]
    result = ccs.retrieve("Guidelines?", 5, floor=0.3)
    assert [p.relevance for p in result.passages] == [0.5, 0.4, 0.3]
    assert "2 passage(s) scored below" in result.warnings[0]
    monkeypatch.setenv("CCS_RELEVANCE_FLOOR", "0.45")
    assert [p.relevance for p in ccs.retrieve("Guidelines?", 5).passages] == [0.5]


def test_query_is_short_and_carries_no_free_text():
    facts = [fact("age", "64 years"), fact("sex", "Mr. Shah"), fact("chief_complaint", "Shortness of breath"),
             fact("home_medication", "Metformin"), fact("heart_rate", "98"), fact("creatinine", "186"),
             fact("troponin", "185"), fact("troponin", "342 ng/L"), fact("diabetes", "Type 2 diabetes mellitus"),
             fact("chest_pain", "denies chest pain", "absent"), fact("ecg_t_wave_inversion", "T-wave inversions"),
             fact("fever", "denies fever", "absent"), fact("ecg_rhythm", "Normal sinus rhythm")]
    terms = ccs.fact_terms(facts)
    assert terms == "troponin 185 then 342 ng/L; diabetes; no chest pain; T-wave inversion"
    assert ccs.fact_terms([]) == ""
    shah = ClinicalInput(troponin_ng_l=[185, 342], comorbidities=["Diabetes"], resp_rate_first=24,
                         ecg={**NORMAL_ECG, "t_inverted": True}, symptoms={"chest_discomfort": False})
    query = ccs.build_query("Which  passages apply?", shah, facts, 0.6159)
    assert query.startswith("Which passages apply?\nPatient findings: rising high-sensitivity troponin (185 to 342 ng/L), ")
    assert query.count("troponin") == 1 and query.count("diabetes") == 1 and query.count("no chest pain") == 1
    assert "Shah" not in query and "64" not in query and "Metformin" not in query and "respiratory rate" not in query
    assert query.endswith("Model probability of MI at presentation: 61.59%.") and len(query) < 300
    assert "Patient findings: unavailable." in ccs.case_query("Guidelines?", "", None)
