"""/nursing/sbar: cited lines are kept; uncited, unknown-id and invented-percentage lines are dropped."""

import json
from types import SimpleNamespace

import pytest

from backend import nursing
from backend.nursing import SbarRequest


class FakeClient:
    def __init__(self, draft):
        self.draft = draft

    def chat(self, **kw):
        text = json.dumps(self.draft)
        return SimpleNamespace(message=SimpleNamespace(content=[SimpleNamespace(type="text", text=text)]))


REQ = SbarRequest(patient_name="Mr. Shah", items=[
    {"id": "v1", "text": "SpO2 91% on room air at 10:42 (nurse entry)"},
    {"id": "n1", "text": "NEWS2 7 (high)"},
    {"id": "t1", "text": "Troponin 185 ng/L at arrival, 342 ng/L at 3 h"},
])


def test_keeps_cited_lines_with_their_text():
    out = nursing.draft_sbar(REQ, FakeClient({
        "assessment": [{"text": "SpO2 91% on room air; NEWS2 7.", "cites": ["v1", "n1"]}],
        "recommendation": [{"text": "Please review the patient now.", "cites": ["n1"]}]}))
    assert [l.text for l in out.assessment] == ["SpO2 91% on room air; NEWS2 7."]
    assert out.assessment[0].cited_text["v1"].startswith("SpO2 91%")
    assert len(out.recommendation) == 1 and out.dropped == []


def test_drops_uncited_unknown_and_invented_percentage():
    out = nursing.draft_sbar(REQ, FakeClient({
        "assessment": [{"text": "Patient looks unwell.", "cites": []},
                       {"text": "Potassium is 5.9.", "cites": ["k9"]},
                       {"text": "Risk of MI is 62%.", "cites": ["t1"]}],
        "recommendation": [{"text": "Review the troponin rise.", "cites": ["t1"]}]}))
    assert out.assessment == []
    assert len(out.dropped) == 3
    assert any("no citation" in d for d in out.dropped)
    assert any("unknown items" in d for d in out.dropped)
    assert any("percentage" in d for d in out.dropped)
    assert [l.text for l in out.recommendation] == ["Review the troponin rise."]


def test_empty_items_is_an_error():
    with pytest.raises(ValueError):
        nursing.draft_sbar(SbarRequest(patient_name="x", items=[]), FakeClient({}))
