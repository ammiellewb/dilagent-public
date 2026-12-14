"""Acceptance checks for the fictional wrong-encounter correction."""

import json
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from backend import assessment
from backend.app import app
from backend.voice_guideline import guideline_collection

CORRECTION = "Withdraw the 342 ng/L troponin result because it belongs to the wrong encounter."


def fact(id, field, value, *, time=None, unit="", status="present", quote="Fictional confirmed note."):
    return {"id": id, "field": field, "value": value, "unit": unit,
            "observed_time": time, "status": status, "source_text": quote}


FACTS = [
    fact("initial", "troponin", "185", time="initial", unit="ng/L", quote="Initial troponin I 185 ng/L."),
    fact("repeat", "troponin", "342", time="3 hours", unit="ng/L", quote="Repeat troponin I 342 ng/L at 3 hours."),
    fact("ecg", "ecg_t_wave_inversion", "T-wave inversions"),
    fact("renal", "ckd", "G3b"),
]
OBSERVATIONS = [
    {"id": id + "-observation", "fact_id": id, "value": value, "unit": "ng/L",
     "taken_at": hour, "available_at": hour, "verification": "clinician_confirmed"}
    for id, value, hour in (("initial", 185, 0), ("repeat", 342, 3))
]


def refresh(client, revision=1, *, facts=None, observations=None, previous=None, change=None):
    return client.post("/assessment/refresh", json={
        "case_id": "shah-demo", "case_revision": revision, "analysis_run_id": f"assessment-{revision}",
        "facts": FACTS if facts is None else facts, "observations": OBSERVATIONS if observations is None else observations,
        "previous": previous, "change": change,
    })


def snapshot(response):
    return {key: response[key] for key in ("case_id", "case_revision", "items",
                                           "collection_version", "domain_fingerprints", "passages")}


def proposal(client, statement):
    return client.post("/voice/propose", json={
        "case_id": "shah-demo", "base_revision": 1, "transcript_version": 1, "turn_id": "retract",
        "request_id": "propose", "facts": FACTS, "transcript": statement, "source_kind": "clinician_typed",
    })


@pytest.fixture
def mock_provider(monkeypatch):
    reference = next(iter(guideline_collection().values()))
    rank = [
        SimpleNamespace(index=0, relevant_spans=[SimpleNamespace(start=0, end=48, text=reference.text[:48])]),
        SimpleNamespace(index=1, relevant_spans=[SimpleNamespace(start=0, end=30, text="not verbatim")]),
    ]
    mock = SimpleNamespace(chat=AsyncMock(), rerank=AsyncMock(return_value=SimpleNamespace(results=rank)))

    async def chat(**kwargs):
        data = json.loads(kwargs["messages"][1]["content"])
        ids = [item["id"] for item in data["facts"] if item["field"] == "troponin"]
        text = "One confirmed measurement remains, so the trend is unavailable." if not data["serial_calculation"] else (
            "Two confirmed troponin measurements are available for review."
        )
        return SimpleNamespace(message=SimpleNamespace(content=[SimpleNamespace(
            type="text", text=json.dumps({"text": text, "fact_ids": ids, "passage_ids": [reference.id]}),
        )]))

    mock.chat.side_effect = chat

    @asynccontextmanager
    async def fake(_request_id):
        yield mock

    monkeypatch.setattr(assessment, "provider", fake)
    return mock


@pytest.fixture
def client():
    with TestClient(app) as instance:
        yield instance


def test_retraction_rebuilds_only_affected_items_and_removes_the_old_rise(client, mock_provider):
    baseline = refresh(client)
    assert baseline.status_code == 200
    base = baseline.json()
    base_items = {item["id"]: item for item in base["items"]}
    assert base_items["troponin-trend"]["kind"] == "calculation"
    assert "+157" in base_items["troponin-trend"]["text"]
    assert base_items["ecg-observations"]["kind"] == "observation"
    assert base_items[assessment.INTERPRETATION]["authored_by"] == "cohere"
    assert base["passages"][0]["relevant_span"]["text"] == base["passages"][0]["text"][:48]
    p = proposal(client, CORRECTION)
    assert p.status_code == 200 and p.json()["status"] == "review"
    proposed = p.json()
    operation = proposed["operations"][0]
    assert operation == {"kind": "retract_observation", "fact_id": "repeat", "before": FACTS[1],
                         "source_quote": CORRECTION, "reason": "it belongs to the wrong encounter"}
    assert proposed["assessment_impact"] == {"domains": ["troponin"], "fact_ids": ["repeat"], "full_review": False}

    changed = refresh(client, 2, facts=[f for f in FACTS if f["id"] != "repeat"], observations=OBSERVATIONS[:1],
                      previous=snapshot(base), change={"from_revision": 1, "proposal_id": proposed["proposal_id"],
                      "impact": proposed["assessment_impact"], "reason": operation["reason"]})
    assert changed.status_code == 200
    answer = changed.json()
    items = {item["id"]: item for item in answer["items"]}
    assert answer["status"] == "ready" and answer["case_revision"] == 2
    assert answer["diff"]["affected_domains"] == ["troponin"] and not answer["diff"]["full_review"]
    assert answer["diff"]["still_supported"] == ["ecg-observations", "renal-observations"]
    assert "troponin-trend" in answer["diff"]["requiring_review"] and "troponin-trend" not in items
    old_trend = next(item for item in answer["diff"]["changed_items"] if item["item_id"] == "troponin-trend")
    assert old_trend["after"] is None and old_trend["before"]["supporting_fact_ids"] == ["initial", "repeat"]
    assert items["troponin-observations"]["supporting_fact_ids"] == ["initial"]
    assert items[assessment.INTERPRETATION]["supporting_passage_ids"]
    assert assessment.NO_MI_CONCLUSION in answer["diff"]["unresolved_information"]
    assert answer["diff"]["confirmed_correction"] == operation["reason"]
    payload = mock_provider.chat.await_args.kwargs["messages"][1]["content"]
    assert "342" not in payload and "wrong encounter" not in payload
    assert base_items[assessment.INTERPRETATION]["text"] not in payload


def test_unrelated_edit_keeps_review_and_does_not_regenerate(client, mock_provider):
    first = refresh(client).json()
    for item in first["items"]:
        item["review_status"] = "clinician_reviewed"
    response = refresh(client, 2, facts=[*FACTS, fact("language", "preferred_language", "English")],
                       previous=snapshot(first)).json()
    assert response["diff"]["affected_domains"] == ["administrative"]
    assert sorted(response["diff"]["still_supported"]) == sorted(item["id"] for item in first["items"])
    assert response["diff"]["changed_items"] == []
    assert response["passages"] == first["passages"]
    assert {item["review_status"] for item in response["items"]} == {"clinician_reviewed"}
    assert mock_provider.chat.await_count == mock_provider.rerank.await_count == 1


def test_same_collection_time_does_not_produce_a_serial_change(client, mock_provider):
    observations = [OBSERVATIONS[0], {**OBSERVATIONS[1], "taken_at": 0}]
    response = refresh(client, observations=observations).json()
    assert "troponin-trend" not in {item["id"] for item in response["items"]}
    assert assessment.MISSING_REPEAT in response["diff"]["unresolved_information"]


@pytest.mark.parametrize("statement", [
    "Withdraw the troponin because it belongs to the wrong encounter.",
    "Withdraw the 342 ng/L troponin result.",
    "Withdraw the 342 ng/L troponin from initial presentation because it was entered in error.",
])
def test_ambiguous_or_unexplained_retraction_stays_read_only(client, statement):
    result = proposal(client, statement)
    assert result.status_code == 200
    assert result.json()["status"] == "clarify"
    assert result.json()["operations"] == []


def test_an_older_revision_cannot_claim_a_newer_assessment(client, mock_provider):
    newer = refresh(client, 2).json()
    stale = refresh(client, 1, previous=snapshot(newer))
    assert stale.status_code == 409
    assert stale.json()["detail"]["code"] == "stale_assessment"
    mock_provider.chat.assert_awaited_once()


def test_provider_failure_quarantines_only_affected_interpretation(client, mock_provider):
    first = refresh(client).json()
    mock_provider.chat.side_effect = HTTPException(503, {"message": "Synthetic provider outage."})
    response = refresh(client, 2, facts=[f for f in FACTS if f["id"] != "repeat"], observations=OBSERVATIONS[:1],
                       previous=snapshot(first)).json()
    assert response["status"] == "awaiting_review"
    assert response["error"] == "Synthetic provider outage."
    assert set(response["diff"]["requiring_review"]) == {"troponin-trend", "troponin-interpretation"}
    assert response["diff"]["still_supported"] == ["ecg-observations", "renal-observations"]
    assert next(i for i in response["items"] if i["id"] == assessment.INTERPRETATION)["supporting_fact_ids"] == []


def test_unknown_dependency_forces_full_review_and_rerank_failure_uses_passages(client, mock_provider):
    first = refresh(client).json()
    mock_provider.rerank.side_effect = RuntimeError("Synthetic reranker outage")
    response = refresh(client, 2, facts=[*FACTS, fact("unknown", "unmapped_clinical_field", "new")],
                       previous=snapshot(first)).json()
    assert response["diff"]["full_review"] and response["diff"]["still_supported"] == []
    assert response["retrieval_mode"] == "curated_passages"
    assert response["status"] == "ready"
    registered = guideline_collection()
    assert all(p["text"] == registered[p["id"]].text for p in response["passages"])


def test_prediction_recomputes_for_withdrawal_but_reuses_identical_model_inputs(client, monkeypatch):
    monkeypatch.setenv("MODEL_PATH", str(Path(__file__).parent / "fixtures" / "mi_model_rounded.json"))
    data = {"case_id": "shah-demo", "case_revision": 1, "analysis_run_id": "before", "facts": FACTS,
            "observations": OBSERVATIONS, "model_overrides": {"age": 67}}
    before = client.post("/voice/predict", json=data).json()
    active = [f for f in FACTS if f["id"] != "repeat"]
    corrected = {**data, "facts": active, "observations": OBSERVATIONS[:1], "case_revision": 2,
                 "analysis_run_id": "withdrawn"}
    after = client.post("/voice/predict", json=corrected).json()
    unrelated = client.post("/voice/predict", json={**corrected, "case_revision": 3, "analysis_run_id": "unrelated",
                             "facts": [*active, fact("language", "preferred_language", "English")]}).json()
    assert before["status"] == after["status"] == unrelated["status"] == "ready"
    assert before["fingerprint"] != after["fingerprint"] == unrelated["fingerprint"]
    assert after["model_input"]["troponin_ng_l"] == [185]
    assert unrelated["reused"] and unrelated["prediction"] == after["prediction"]


def test_voice_rescore_preserves_confirmed_chart_inputs_and_updates_edited_fields(client):
    from backend.tests.test_api import SHAH

    reviewed = dict(SHAH, resp_rate_first=26)
    facts = [fact("age", "age", "70"), fact("sugar", "diabetes", "diabetes"),
             fact("history", "ecg_change_chronicity", "pre-existing")]
    request = dict(case_id="shah-demo", case_revision=2, analysis_run_id="confirmed-inputs",
                   facts=facts, observations=[], reviewed_input=reviewed, edited_fact_ids=["history"])
    answer = client.post("/voice/predict", json=request).json()
    assert answer["model_input"] == {**reviewed, "troponin_ng_l": []}
    answer = client.post("/voice/predict", json={**request, "edited_fact_ids": ["age"]}).json()
    assert answer["model_input"] == {**reviewed, "troponin_ng_l": [], "age": 70}
