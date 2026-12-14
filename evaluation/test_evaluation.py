import json
import re
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from backend.app import app
from evaluation.__main__ import HERE, ROUTERS, Worker, comparison, configuration, prediction_configuration
from evaluation.report import render
from evaluation.scoring import score, sources_integral
from evaluation.service import Services, failure, sanitize, usage


def test_trace_and_report_never_treat_provider_text_as_markup():
    credential = "fake-synthetic-credential-98765"
    untrusted = "</script><img src=https://example.invalid/onerror> " + credential
    trace = sanitize({"text": untrusted, "authorization": credential, "private_reasoning": "hidden"},
                     (credential,))
    assert trace == {"text": untrusted.replace(credential, "[redacted]")}
    report = render(trace)
    match = re.search(r'<script type="application/json" id="evaluation-data">(.*?)</script>', report, re.S)
    assert match and json.loads(match[1]) == trace
    assert "<img " not in report and credential not in report
    assert "connect-src 'none'" in report
    assert "innerHTML" not in report


def test_only_safe_error_and_aggregate_usage_are_visible():
    result = failure(422, {"detail": [{"msg": "raw provider echo"}]})
    assert result == {"code": "request_validation", "http_status": 422, "retryable": False}
    reply = SimpleNamespace(usage=SimpleNamespace(tokens=SimpleNamespace(input_tokens=5, output_tokens=2,
                                                                         private_reasoning="never record")))
    assert usage(reply) == {"tokens": {"input_tokens": 5, "output_tokens": 2}}
    assert usage(SimpleNamespace()) is None


def test_known_placeholder_is_excluded_from_production_prediction_call(frozen, monkeypatch):
    marker = {"_note": "PLACEHOLDER, with a simulated bootstrap"}
    config = {**configuration(), "prediction": prediction_configuration(marker, "mi_model.json")}
    assert config["prediction"]["reason"] == "placeholder_excluded"
    monkeypatch.setattr("backend.app.current_model", lambda: (marker, "mi_model.json"))
    case = frozen["cases"]["shah"]
    result = Services(live=False, budget=0, config=config).perform(
        {"stage": "predict", "baseline": False, "body": {
            "case_id": case["id"], "case_revision": 1, "analysis_run_id": "prediction-check",
            "facts": case["facts"], "observations": case["observations"],
        }}, ROUTERS["command"], {},
    )
    assert result["body"]["status"] == "pending"
    assert result["body"]["prediction"]["probability"] is None


def test_evidence_references_require_current_facts_and_exact_spans():
    result = {
        "case_revision": 2, "items": [{"case_revision": 2, "supporting_fact_ids": ["initial"],
            "supporting_passage_ids": ["p1"]}],
        "passages": [{"id": "p1", "text": "Exact snippet.", "relevant_span": {"start": 6, "end": 13,
                                                                            "text": "snippet"}}],
    }
    assert sources_integral(result, {"initial"})
    assert not sources_integral(result, {"repeat"})
    result["passages"][0]["relevant_span"]["end"] = 12
    assert not sources_integral(result, {"initial"})


@pytest.fixture(scope="module")
def frozen():
    return json.loads((HERE / "scenarios.json").read_bytes())


def test_isolated_real_reducer_stale_guard_and_injected_failure(frozen):
    scenarios = {item["id"]: item for item in frozen["development"]}
    services = Services(live=False, budget=0, config=configuration())
    records = []
    with Worker() as worker:
        for name in ("refresh-failure", "late-patient-switch"):
            services.begin_case()
            scenario = scenarios[name]
            result = worker.scenario(scenario, frozen["cases"]["shah"], services, ROUTERS["command"], None)
            scores = score(scenario, result)
            assert scores["passed"], scores["checks"]
            assert result["committed"]["revision"] == 2
            assert result["receipt"]["withdrawn_observations"][0]["value"] == 342
            assert result["final"]["revision"] == 2
            worker.send({"type": "replay", "replay": result["replay"], "committed": result["committed"]})
            assert worker.receive()["replay"]["status"] == "verified"
            records.append({**result, "scores": scores, "services": services.records, "scenario_id": name,
                            "requested_model": ROUTERS["command"], "input_kind": "text"})
    assert services.used == 0
    summary = comparison(records)["models"][ROUTERS["command"]]
    assert summary["scenarios_passed"] == 2 and summary["actual_model_handled"] == 0
    assert summary["checks"]["history_preserved"] == {"passed": 2, "total": 2}
    assert summary["failures_by_layer"]["injected_timeout"] == 1


@pytest.mark.parametrize(("text", "expected", "value"), [
    ("Record troponin 410 ng/L collected at 4 hours and reported at 5 hours.", "review", "410"),
    ("Troponin collected at 4 hours was 324, sorry, 342 ng/L, reported at 5 hours.", "review", "342"),
    ("Troponin collected at 3 hours was 324, sorry, 332 ng/L, reported at 5 hours.", "clarify", None),
    ("Record troponin 410 ng/L collected at 4 hours and reported at 2 hours.", "clarify", None),
])
def test_explicit_troponin_statements_use_existing_proposal_validation(frozen, monkeypatch, text, expected, value):
    def unexpected_provider(*_args):
        pytest.fail("A complete statement reached the provider")

    monkeypatch.setattr("backend.voice.provider", unexpected_provider)
    case = frozen["cases"]["shah"]
    reply = TestClient(app).post("/voice/propose", json={
        "case_id": case["id"], "base_revision": 1, "transcript_version": 1, "turn_id": "test",
        "request_id": "known", "source_kind": "clinician_typed", "transcript": text, "facts": case["facts"],
    }).json()
    assert reply["status"] == expected
    if value is None:
        assert reply["operations"] == []
    else:
        operation, = reply["operations"]
        assert operation["after"]["value"] == value
        assert operation["after"]["source_text"] == text
        assert (operation["taken_at"], operation["available_at"]) == (4, 5)
