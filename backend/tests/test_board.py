"""Board handoff and ask-the-board, with a fake Cohere client (no network)."""

import json
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from backend import board
from backend.app import app


def _patients():
    return [
        board.BoardPatient(id="shah-demo", name="Rohan Shah", bed="ED · Bed 12", concern="Shortness of breath", age=64, sex="M",
                           minutes_since_arrival=190, chart_pulled=True, chart_confirmed=True, probability=0.62,
                           previous_probability=0.47, troponins=[{"value": 185, "hours": 0}, {"value": 342, "hours": 3}],
                           repeat_troponin={"state": "done"}, ecg={"st_elevation": False, "t_inverted": True, "q_pathological": True},
                           symptoms={"chest_discomfort": False, "radiation": False, "sweating": True, "cough_or_fever": False},
                           comorbidities=["Diabetes", "Chronic kidney disease"], flag="New troponin 342 ng/L · score 47% → 62% · not yet seen",
                           next_action="Review new result", next_action_urgency="now"),
        board.BoardPatient(id="demo0004", name="Minh Nguyen", bed="ED · Bed 15", concern="Sharp chest pain after exercise",
                           minutes_since_arrival=330, repeat_troponin={"state": "overdue", "due_in_min": -150, "estimate": True},
                           next_action="Pull chart", next_action_urgency="now"),
        board.BoardPatient(id="demo0003", name="Simran Kaur", bed="ED · Bed 04", age=72, sex="F", minutes_since_arrival=100,
                           chart_pulled=True, chart_confirmed=True, probability=0.18,
                           symptoms={"chest_discomfort": False, "radiation": False, "sweating": False, "cough_or_fever": False},
                           repeat_troponin={"state": "due", "due_in_min": 25}, next_action="Draw repeat troponin · 25 min", next_action_urgency="soon"),
    ]


def _resp(text=None, tool_calls=None):
    content = [SimpleNamespace(type="thinking", thinking="looking at the board")] + ([SimpleNamespace(type="text", text=text)] if text else [])
    msg = SimpleNamespace(content=content, tool_calls=tool_calls, tool_plan=None)
    msg.model_dump = lambda exclude_none=True: {"role": "assistant", "tool_calls": [{"id": t.id} for t in (tool_calls or [])]}
    return SimpleNamespace(message=msg)


class FakeClient:
    def __init__(self, replies):
        self.replies, self.calls = list(replies), []

    def chat(self, **kwargs):
        self.calls.append(kwargs)
        return self.replies.pop(0)


def test_items_are_grounded_and_numbered():
    items = dict(board.patient_items(_patients()[0]))
    assert items["shah-demo.1"].startswith("Rohan Shah (64 y, male)")
    assert any("62%" in t and "47%" in t for t in items.values())
    assert any("185 ng/L at 0 h, 342 ng/L at 3 h" in t for t in items.values())


def test_handoff_keeps_cited_points_and_drops_ungrounded_ones():
    draft = {
        "headline": "Two patients need action now.",
        "act_now": [
            {"patient_id": "shah-demo", "text": "Troponin rose 185 to 342 ng/L; estimate 47% to 62%, not yet reviewed.", "cites": ["shah-demo.4", "shah-demo.5"]},
            {"patient_id": "demo0004", "text": "Estimate 30%, repeat overdue.", "cites": ["demo0004.4"]},  # 30% is not on the board
        ],
        "due_soon": [{"patient_id": "demo0003", "text": "Repeat troponin due in 25 min.", "cites": ["shah-demo.1"]}],  # wrong patient's item
        "watch": [],
    }
    fake = FakeClient([_resp(json.dumps(draft))])
    out = board.handoff(board.BoardRequest(patients=_patients(), as_of="02:50"), client=fake)
    assert [p.patient_id for p in out.act_now] == ["shah-demo"]
    assert out.act_now[0].patient_name == "Rohan Shah" and "shah-demo.4" in out.act_now[0].cited_text
    assert out.due_soon == [] and out.watch == []
    assert any("30%" in d for d in out.dropped) and any("outside this patient" in d for d in out.dropped)
    assert any("Not covered" in d and "Minh Nguyen" in d for d in out.dropped)
    assert fake.calls[0]["model"] == board.MODEL


def test_filter_patients():
    ps = _patients()
    f = lambda **kw: [p.id for p in board.filter_patients(ps, board.FilterArgs(**kw))]
    assert f(sex="F", symptoms_absent=["chest_discomfort"]) == ["demo0003"]
    assert f(repeat_troponin_due_within_min=60) == ["demo0004", "demo0003"]
    assert f(scored_only=True, sort_by="probability") == ["shah-demo", "demo0003"]
    assert f(needs_action_now=True) == ["shah-demo", "demo0004"]
    assert f(new_result_unseen=True) == ["shah-demo"]


def test_ask_runs_tools_and_checks_ids():
    call = SimpleNamespace(id="c1", function=SimpleNamespace(name="filter_patients", arguments=json.dumps({"repeat_troponin_due_within_min": 60})))
    final = {"answer": "Minh Nguyen's repeat troponin is overdue and Simran Kaur's is due in 25 min.", "patient_ids": ["demo0004", "demo0003", "ghost"], "open_patient_id": ""}
    fake = FakeClient([_resp(tool_calls=[call]), _resp(text="done"), _resp(json.dumps(final))])
    out = board.ask(board.AskRequest(patients=_patients(), question="Who needs a troponin in the next hour?"), client=fake)
    assert out.patient_ids == ["demo0004", "demo0003"]
    assert out.open_patient_id is None
    assert out.tool_calls and out.tool_calls[0].startswith("filter_patients")
    assert "unknown patient id ghost" in out.dropped
    tool_msg = fake.calls[1]["messages"][-1]
    assert tool_msg["role"] == "tool" and "demo0004" in tool_msg["content"][0]["document"]["data"]
    assert "tools" not in fake.calls[-1] and fake.calls[-1]["model"] == board.AGENT_MODEL


def test_ask_rejects_made_up_percentages():
    final = {"answer": "Simran Kaur is at 55%.", "patient_ids": ["demo0003"], "open_patient_id": "demo0003"}
    fake = FakeClient([_resp(text="no tools"), _resp(json.dumps(final))])
    out = board.ask(board.AskRequest(patients=_patients(), question="open the woman"), client=fake)
    assert "55%" not in out.answer and out.open_patient_id == "demo0003"


def test_endpoints_need_cohere(monkeypatch):
    monkeypatch.setattr("backend.app.has_live_access", lambda: False)
    body = {"patients": [p.model_dump() for p in _patients()]}
    c = TestClient(app)
    assert c.post("/board/handoff", json=body).status_code == 503
    assert c.post("/board/ask", json={**body, "question": "who is overdue?"}).status_code == 503


@pytest.mark.parametrize("path", ["/board/handoff", "/board/ask"])
def test_endpoints_with_fake_client(monkeypatch, path):
    monkeypatch.setattr("backend.app.has_live_access", lambda: True)
    replies = {"/board/handoff": [_resp(json.dumps({"headline": "Board steady.", "act_now": [], "due_soon": [], "watch": []}))],
               "/board/ask": [_resp(text="none"), _resp(json.dumps({"answer": "No one.", "patient_ids": [], "open_patient_id": ""}))]}[path]
    monkeypatch.setattr(board, "get_client", lambda: FakeClient(replies))
    body = {"patients": [p.model_dump() for p in _patients()], **({"question": "anyone?"} if path.endswith("ask") else {})}
    r = TestClient(app).post(path, json=body)
    assert r.status_code == 200, r.text


def test_ask_falls_back_to_command_a_plus():
    final = {"answer": "No one is overdue.", "patient_ids": [], "open_patient_id": ""}

    class Flaky(FakeClient):
        def chat(self, **kwargs):
            if kwargs["model"] == board.AGENT_MODEL:
                raise RuntimeError("model unavailable")
            return super().chat(**kwargs)

    fake = Flaky([_resp(text="none"), _resp(json.dumps(final))])
    out = board.ask(board.AskRequest(patients=_patients(), question="anyone overdue?"), client=fake)
    assert out.model == board.MODEL and out.answer == "No one is overdue."


def test_care_status_is_on_the_board_and_filterable():
    ps = _patients()
    ps[0].care_status, ps[0].care_status_set_by_team = "In review", True
    ps[1].care_status = "In assessment"
    text = " ".join(t for _, t in board.patient_items(ps[0]))
    assert "Care status: In review (set by the care team)." in text
    hits = board.filter_patients(ps, board.FilterArgs(care_status="in review"))
    assert [p.id for p in hits] == ["shah-demo"]
    assert "In review" in board.FILTER_SCHEMA["properties"]["care_status"]["enum"]


def _call(cid, name, args):
    return SimpleNamespace(id=cid, function=SimpleNamespace(name=name, arguments=json.dumps(args)))


def test_ask_proposes_actions_without_changing_anything():
    ps = _patients()
    steps = [
        _resp(tool_calls=[_call("c1", "get_patient", {"patient_id": "shah-demo"})]),
        _resp(tool_calls=[
            _call("c2", "propose_status_change", {"patient_id": "shah-demo", "status": "In review", "reason": "Troponin rose to 342 ng/L."}),
            _call("c3", "propose_note", {"patient_id": "shah-demo", "text": "hs-troponin I 185 then 342 ng/L. Model estimate 62%. Review requested."}),
            _call("c4", "propose_status_change", {"patient_id": "ghost", "status": "Stable", "reason": "x"}),
            _call("c5", "propose_note", {"patient_id": "demo0003", "text": "Stable."}),
        ]),
        _resp(text="done"),
        _resp(json.dumps({"answer": "Proposed a cardiology consult status and a note for Rohan Shah; both wait for your approval.", "patient_ids": [], "open_patient_id": ""})),
    ]
    out = board.ask(board.AskRequest(patients=ps, question="Put Rohan Shah down for a cardiology consult and draft a note"), client=FakeClient(steps))
    assert [(a.type, a.patient_id, a.status) for a in out.actions] == [("set_status", "shah-demo", "In review"), ("draft_note", "shah-demo", None)]
    assert out.patient_ids == ["shah-demo"]
    assert any("refused: no such patient" in c for c in out.tool_calls)
    assert any("refused: read this patient" in c for c in out.tool_calls)   # note for a patient it never read
    assert ps[0].care_status is None                                           # the board itself is untouched


def test_proposals_are_checked():
    ps = _patients()
    ps[0].care_status, ps[0].care_status_set_by_team = "In review", True
    props = {}
    assert "already set" in board._propose(ps, "propose_status_change", {"patient_id": "shah-demo", "status": "In review", "reason": ""}, set(), props)["error"]
    assert "already automatic" in board._propose(ps, "propose_status_change", {"patient_id": "demo0004", "status": "Automatic", "reason": ""}, set(), props)["error"]
    assert "percentage" in board._propose(ps, "propose_note", {"patient_id": "shah-demo", "text": "Risk 90%."}, {"shah-demo"}, props)["error"]
    assert "must be one of" in board._propose(ps, "propose_status_change", {"patient_id": "shah-demo", "status": "Discharged home", "reason": ""}, set(), props)["error"]
    ok = board._propose(ps, "propose_status_change", {"patient_id": "shah-demo", "status": "Automatic", "reason": "Back to the board"}, set(), props)
    assert ok["proposed"] and not props == {}


def test_watch_explains_change_and_checks_it():
    shah = _patients()[0]
    good = {"line": "Troponin rose from 185 to 342 ng/L; estimate 47% to 62%.", "cites": ["shah-demo.5", "shah-demo.4"],
            "proposed_status": "In review", "status_reason": "Rising troponin."}
    out = board.watch(shah, client=FakeClient([_resp(json.dumps(good))]))
    assert out.line.startswith("Troponin rose") and set(out.cited_text) == {"shah-demo.5", "shah-demo.4"}
    assert out.proposed_status == "In review"

    bad = {"line": "Risk now 90%.", "cites": ["shah-demo.4"], "proposed_status": "Cath lab activated", "status_reason": ""}
    out = board.watch(shah, client=FakeClient([_resp(json.dumps(bad))]))
    assert out.line is None and out.proposed_status is None and len(out.dropped) == 2

    shah.care_status = "In review"
    same = {"line": "Troponin rose to 342 ng/L.", "cites": ["shah-demo.5"], "proposed_status": "In review", "status_reason": ""}
    assert board.watch(shah, client=FakeClient([_resp(json.dumps(same))])).proposed_status is None


def test_watch_endpoint_needs_cohere(monkeypatch):
    monkeypatch.setattr("backend.app.has_live_access", lambda: False)
    r = TestClient(app).post("/board/watch", json=_patients()[0].model_dump())
    assert r.status_code == 503
