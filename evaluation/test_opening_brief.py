import base64
import hashlib
import json
import pytest

from backend.ccs_retrieval import catalog
from evaluation.clinician_exercise import session_result, summarize
from evaluation.model_handoff import slide
from evaluation.scoring import stemi_scope_supported


def test_only_qualified_case_fit_passes():
    source = catalog()[0]
    facts = {"st": {"field": "ecg_st_elevation", "status": "absent"}}
    item = {"kind": "answer", "fact_ids": ["st"], "passage_ids": [source["id"]],
            "text": "This reperfusion passage addresses patients with STEMI. The chart documents no ST-segment elevation. Applicability to this encounter is unestablished from these findings alone."}
    result = {"items": [item], "passages": [source]}
    assert stemi_scope_supported(result, facts)
    assert not stemi_scope_supported(result, {})
    assert not stemi_scope_supported({**result, "items": []}, facts)
    assert not stemi_scope_supported({**result, "items": [item, {**item, "text": "Proceed with reperfusion."}]}, facts)
    item["text"] += " Start reperfusion immediately."
    assert not stemi_scope_supported(result, facts)


def test_evaluation_slide_requires_matched_approved_assets():
    png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNSEAAAAASUVORK5CYII=")
    version = "b" * 64
    health = {"model_selection":"approved", "model_status":"ready", "model_version":version}
    score = {"model":{"kind":"approved", "version":version}, "model_status":"ready", "probability":0.125}
    manifest = {"artifact_sha256":version, "png_sha256":hashlib.sha256(png).hexdigest(),
                "official_evaluation_reference":"test fixture"}
    assert "12.5%" in slide(health, score, manifest, png)
    for mismatch in [{"kind":"mock","version":version}, {"kind":"approved","version":"c"*64}]:
        with pytest.raises(ValueError):
            slide(health, {**score,"model":mismatch}, manifest, png)
    with pytest.raises(ValueError):
        slide(health, score, manifest, png+b"modified")


def test_usability_summary_counts_unobserved_outcomes(tmp_path):
    assert summarize(tmp_path)["copilot"]["median_seconds_to_source_among_observed"] is None
    for i, events in enumerate(([], [{"event":"source", "seconds":4}])):
        (tmp_path / f"{i}.json").write_text(json.dumps(session_result("chart",events,10)), encoding="utf8")
    chart = summarize(tmp_path)["chart"]
    assert (chart["sessions"], chart["source_unobserved"], chart["median_seconds_to_source_among_observed"]) == (2,1,4)
