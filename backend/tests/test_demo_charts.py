"""Offline tests for the invented chart records of the demo_data cases (chart/data/demo_cases_bundle.json)."""

import csv
from pathlib import Path

import pytest

from backend import chart, context
from backend.schemas import ClinicalInput

REPO = Path(__file__).resolve().parents[2]
T0 = {r["encounter_num"]: r["presentation_time"][:10] for r in csv.DictReader(open(REPO / "demo_data" / "encounters.csv"))}
WITH_CHART = sorted(set(T0) - {"DEMO0004"})


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    monkeypatch.setenv("CHART_SOURCE", "local")
    chart._cache.clear()


def _input(**kw):
    base = dict(age=60, sex="M", comorbidities=[], prior_ischemic_heart_disease=False, troponin_ng_l=[],
                ecg={"st_elevation": False, "st_depression": False, "t_inverted": False, "q_pathological": False},
                symptoms={"chest_discomfort": False, "radiation": False, "sweating": False, "cough_or_fever": False}, resp_rate_first=18)
    return ClinicalInput(**{**base, **kw})


@pytest.mark.parametrize("pid", WITH_CHART)
def test_every_case_has_dated_fictional_history_before_the_encounter(pid):
    h = chart.history(pid)
    assert h.items and h.fictional and not h.warnings
    assert all(i.date and i.date < T0[pid] for i in h.items)


def test_demo0001_is_mr_shah():
    assert chart.history("DEMO0001").items == chart.history("shah-demo", use_cache=False).items


def test_demo0004_has_no_chart_record():
    h = chart.history("DEMO0004")
    assert h.items == [] and "no chart record" in h.warnings[0]


def test_demo0006_troponin_baseline_is_shown():
    x = _input(comorbidities=["Chronic kidney disease", "Congestive heart failure", "Diabetes", "Peripheral vascular disease"], troponin_ng_l=[61, 64])
    lines = context._then_and_now(x, [], chart.history("DEMO0006"))
    assert "61 then 64 ng/L" in lines[0] and "58 ng/L on 2026-08-19" in lines[0]
    assert {c.status for c in chart.cross_check(chart.history("DEMO0006"), x)} <= {"agrees"}


def test_demo0008_prior_heart_disease_and_old_q_waves():
    h = chart.history("DEMO0008")
    x = _input(comorbidities=["Peptic ulcer disease"], prior_ischemic_heart_disease=True, troponin_ng_l=[6, 7],
               ecg={"st_elevation": False, "st_depression": False, "t_inverted": False, "q_pathological": True})
    ihd = next(c for c in chart.cross_check(h, x) if c.topic == "Prior ischemic heart disease")
    assert ihd.status == "agrees" and ihd.chart_item_ids
    ecg_line = context._then_and_now(x, [], h)[-1]
    assert "pathological Q waves" in ecg_line and "unchanged since 2022" in ecg_line and "2025-11-12" in ecg_line


def test_demo0007_chart_lists_diabetes_that_today_does_not():
    checks = chart.cross_check(chart.history("DEMO0007"), _input(sex="F", comorbidities=["Dementia", "Cerebrovascular disease"]))
    assert {c.topic: c.status for c in checks}["Diabetes"] == "chart_only"
