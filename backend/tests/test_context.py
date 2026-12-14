"""Offline tests for chart history and the context layer: no Cohere calls. One test starts the MCP server."""

import json
from pathlib import Path
from types import SimpleNamespace

import joblib  # noqa: F401  (same import the API tests rely on)
import pytest
from fastapi.testclient import TestClient

from backend import chart, context, model
from backend.app import app
from backend.schemas import ClinicalInput
from extraction.extract import Fact

FIXTURE = Path(__file__).parent / "fixtures" / "mi_model_rounded.json"
SHAH = {
    "age": 64, "sex": "M",
    "comorbidities": ["Diabetes", "Chronic kidney disease", "Peripheral vascular disease"],
    "prior_ischemic_heart_disease": False,
    "troponin_ng_l": [185, 342],
    "ecg": {"st_elevation": False, "st_depression": False, "t_inverted": True, "q_pathological": True},
    "symptoms": {"chest_discomfort": False, "radiation": False, "sweating": True, "cough_or_fever": False},
    "resp_rate_first": 24,
}
FACTS = [
    Fact(id="f1", field="chest_pain", value="", status="absent", source_text="denies chest pain or pressure"),
    Fact(id="f2", field="troponin", value="185", unit="ng/L", observed_time="initial", status="present", source_text="185 ng/L"),
    Fact(id="f3", field="creatinine", value="186", unit="µmol/L", status="present", source_text="186 µmol/L"),
]


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    monkeypatch.setenv("MODEL_PATH", str(FIXTURE))
    monkeypatch.setenv("CHART_SOURCE", "local")
    chart._cache.clear()


@pytest.fixture
def ctx():
    return context.build(ClinicalInput(**SHAH), FACTS, "shah-demo", model.load_artifact(FIXTURE), FIXTURE.name)


def test_history_through_mcp_matches_local():
    via_mcp = chart.history("shah-demo", source="mcp", use_cache=False)
    local = chart.history("shah-demo", source="local", use_cache=False)
    assert via_mcp.transport == "mcp" and via_mcp.warnings == []
    assert via_mcp.items == local.items and len(local.items) == 11
    assert local.fictional


def test_history_items_are_dated_and_sourced():
    h = chart.history("shah-demo")
    assert all(i.date and i.source and i.id.startswith("h-") for i in h.items)
    trop = next(i for i in h.items if "troponin" in i.label.lower())
    assert (trop.value, trop.unit, trop.date) == (31, "ng/L", "2025-12-02")
    creat = [i.value for i in h.items if i.label == "Creatinine"]
    assert creat == [178, 172, 164]  # newest first


def test_unknown_patient_is_empty_with_warning():
    h = chart.history("nobody")
    assert h.items == [] and "no chart record" in h.warnings[0]


def test_mcp_failure_falls_back_and_says_so(monkeypatch):
    monkeypatch.setattr(chart, "_fetch_mcp", lambda pid: (_ for _ in ()).throw(RuntimeError("server did not start")))
    h = chart.history("shah-demo", source="mcp", use_cache=False)
    assert h.transport == "local" and len(h.items) == 11 and "MCP chart server failed" in h.warnings[0]


def test_cross_check_agrees_for_shah():
    checks = chart.cross_check(chart.history("shah-demo"), ClinicalInput(**SHAH))
    assert {c.topic: c.status for c in checks} == {
        "Diabetes": "agrees", "Chronic kidney disease": "agrees", "Peripheral vascular disease": "agrees",
        "Prior ischemic heart disease": "agrees"}


def test_cross_check_reports_differences_without_changing_input():
    x = ClinicalInput(**{**SHAH, "comorbidities": ["Diabetes", "Dementia"]})
    before = x.model_dump()
    status = {c.topic: c.status for c in chart.cross_check(chart.history("shah-demo"), x)}
    assert status["Chronic kidney disease"] == "chart_only" and status["Peripheral vascular disease"] == "chart_only"
    assert status["Dementia"] == "input_only" and status["Diabetes"] == "agrees"
    assert x.model_dump() == before


def test_history_does_not_change_the_probability(ctx):
    without = context.build(ClinicalInput(**SHAH), FACTS, None, model.load_artifact(FIXTURE), FIXTURE.name)
    assert ctx.prediction.probability == without.prediction.probability == pytest.approx(0.616, abs=0.01)
    assert without.chart is None and not [e for e in without.entries if e.layer in ("chart_history", "then_and_now", "cross_check")]


def test_context_has_every_layer_and_all_20_inputs(ctx):
    layers = {e.layer for e in ctx.entries}
    assert layers == {"today_note", "model", "chart_history", "then_and_now", "cross_check"}  # Shah has no gaps
    ids = [e.id for e in ctx.entries]
    assert len(ids) == len(set(ids))
    art = model.load_artifact(FIXTURE)
    assert {f"m-{k}" for k in art["features"]} <= set(ids) and len(art["features"]) == 20
    assert set(art["features"]) <= set(context.FEATURE_LABELS)
    for e in ctx.entries:
        assert f"[{e.id}] {e.text}" in ctx.prompt_text


def test_then_and_now_lines(ctx):
    lines = [e.text for e in ctx.entries if e.layer == "then_and_now"]
    assert any("185 then 342 ng/L" in t and "31 ng/L on 2025-12-02" in t for t in lines)
    assert any("Creatinine today: 186" in t and "178 µmol/L on 2026-09-18" in t for t in lines)
    assert any("T-wave inversion, pathological Q waves" in t and "2025-12-02" in t for t in lines)


def test_gaps_when_tests_not_done():
    x = ClinicalInput(age=64, sex="M")
    c = context.build(x, [], None, model.load_artifact(FIXTURE), FIXTURE.name)
    gaps = " ".join(e.text for e in c.entries if e.layer == "gap")
    assert "No troponin result" in gaps and "No ECG" in gaps and "respiratory rate" in gaps.lower()


def test_no_model_means_no_probability_line():
    c = context.build(ClinicalInput(**SHAH), [], None, None)
    assert [e.id for e in c.entries if e.layer == "model"] == ["m-status"] and "%" not in c.prompt_text


class FakeCohere:
    def __init__(self, draft):
        self.draft, self.calls = draft, []

    def chat(self, **kw):
        self.calls.append(kw)
        return SimpleNamespace(message=SimpleNamespace(content=[SimpleNamespace(type="text", text=json.dumps(self.draft))]))


def test_brief_keeps_supported_and_drops_the_rest(ctx):
    pct = context._pct(ctx.prediction.probability).split(" ")[0]
    fake = FakeCohere({
        "headline": f"The model estimates {pct} against a base rate of {context._pct(ctx.prediction.prevalence).split(' ')[0]}.",
        "points": [
            {"text": "Troponin rose from 185 to 342 ng/L; the last earlier result was 31 ng/L on 2025-12-02.", "cites": ["c1", "h-trop-2025-12"]},
            {"text": "This makes the true risk closer to 90%.", "cites": ["m-probability"]},
            {"text": "He has a prior stent.", "cites": ["h-stent"]},
            {"text": "No citation here.", "cites": []},
        ],
        "open_questions": [{"text": "Are the ECG findings new compared with 2025-12-02?", "cites": ["c3"]}],
    })
    b = context.draft_brief(ctx, client=fake)
    assert [p.cites for p in b.points] == [["c1", "h-trop-2025-12"]]
    assert len(b.open_questions) == 1 and len(b.dropped) == 3
    assert any("90%" in d for d in b.dropped) and any("h-stent" in d for d in b.dropped)
    assert fake.calls[0]["messages"][1]["content"] == ctx.prompt_text


def test_brief_replaces_a_headline_with_an_invented_number(ctx):
    b = context.draft_brief(ctx, client=FakeCohere({"headline": "Risk is 95%.", "points": [], "open_questions": []}))
    assert "95%" not in b.headline and context._pct(ctx.prediction.probability) in b.headline


def test_endpoints():
    client = TestClient(app)
    h = client.get("/chart/history", params={"patient_id": "shah-demo"}).json()
    assert h["transport"] == "local" and len(h["items"]) == 11
    body = {"model_input": SHAH, "facts": [f.model_dump() for f in FACTS], "patient_id": "shah-demo"}
    c = client.post("/context", json=body).json()
    assert c["prediction"]["probability"] == pytest.approx(0.616, abs=0.01)
    assert "## CHART HISTORY" in c["prompt_text"] and "## TODAY" in c["prompt_text"] and "## MODEL" in c["prompt_text"]
    assert client.get("/health").json()["chart_source"] == "local"
