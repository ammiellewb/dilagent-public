"""Pain check-ins by text: scheduling, masking, ratings and flags. Texts go to the log sender; nothing is sent."""

import json

import pytest
from fastapi.testclient import TestClient

from backend import pain_checks as pc
from backend.app import app

client = TestClient(app)


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    monkeypatch.setenv("PAIN_SMS_SENDER", "log")
    monkeypatch.setenv("PUBLIC_BASE_URL", "http://ward.test:8000")
    pc._monitors.clear(); pc._codes.clear(); pc._outbox.clear()
    yield


def test_start_sends_masked_and_schedules():
    s = client.post("/pain-checks/shah-demo", json={"phone": "416 555 0123", "interval_min": 30, "first_name": "Rohan"}).json()
    assert s["active"] and s["phone"] == "•••-•••-0123" and s["sender"] == "log"
    sent = pc._outbox[-1]
    assert sent["to"] == "+14165550123" and sent["body"].startswith("Dil-agent · Hi Rohan, how is your chest pain") and "1-5" in sent["body"]
    assert "http://ward.test:8000/pain.html?c=" in sent["body"] and "call bell" in sent["body"]
    assert "0123" not in str(client.get("/pain-checks").json()).replace("•••-•••-0123", "")
    assert abs(s["next_at"] - (sent["at"] + 30 * 60000)) < 5000


def test_scheduler_sends_when_due_and_stop_halts():
    client.post("/pain-checks/shah-demo", json={"phone": "4165550123", "interval_min": 2, "send_now": False})
    m = pc._monitors["shah-demo"]
    assert pc.tick(m["next_at"] - 1) == 0 and pc.tick(m["next_at"] + 1) == 1 and len(pc._outbox) == 1
    client.post("/pain-checks/shah-demo/stop")
    assert pc.tick(m["next_at"] + 10**7) == 0


def test_log_sender_preserves_unicode_on_legacy_console(monkeypatch):
    import io

    stream = io.TextIOWrapper(io.BytesIO(), encoding="cp1252", errors="strict")
    monkeypatch.setattr(pc.sys, "stdout", stream)
    body = "Dil-agent · Hi शाह"
    assert pc.send_text("+14165550123", body)[0]
    assert pc._outbox[-1]["body"] == body


def test_rating_link_and_flags(monkeypatch):
    client.post("/pain-checks/shah-demo", json={"phone": "4165550123", "first_name": "Rohan"})
    code = pc._outbox[-1]["body"].split("c=")[1].split()[0]
    assert client.get(f"/pain-checks/code/{code}").json()["first_name"] == "Rohan"
    client.post(f"/pain-checks/code/{code}", json={"score": 1})
    assert client.get("/pain-checks").json()[0]["flags"] == []
    client.post(f"/pain-checks/code/{code}", json={"score": 3})
    assert client.get("/pain-checks").json()[0]["flags"] == ["Pain up 2 points by text (1 → 3)"]
    client.post(f"/pain-checks/code/{code}", json={"score": 4})
    assert client.get("/pain-checks").json()[0]["flags"][0] == "Severe chest pain by text (4/5)"
    for bad in (0, 6):
        assert client.post(f"/pain-checks/code/{code}", json={"score": bad}).status_code == 422
    assert client.get("/pain-checks/code/nope").status_code == 404


def test_no_reply_flag_suggests_a_call_until_called():
    client.post("/pain-checks/shah-demo", json={"phone": "4165550123"})
    m = pc._monitors["shah-demo"]
    assert pc.flags_for(m, m["last_sent_at"] + 21 * 60000)[0].startswith("No reply to the")
    assert pc.flags_for(m, m["last_sent_at"] + 5 * 60000) == [] and not pc.call_suggested(m, m["last_sent_at"] + 5 * 60000)
    assert pc.call_suggested(m, m["last_sent_at"] + 21 * 60000)
    m["pain_sent"].append(m["last_sent_at"] + 30 * 60000)
    assert pc.flags_for(m, m["last_sent_at"] + 60 * 60000)[0] == f"No reply to 2 text check-ins since {pc._hm(m['last_sent_at'])}"
    m["pain_sent"] = [m["last_sent_at"] - 25 * 60000]
    s = client.post("/pain-checks/shah-demo/call").json()
    assert s["calls"] and not s["call_suggested"] and pc._outbox[-1]["body"] == "(phone call)"
    assert client.post("/pain-checks/nobody/call").status_code == 404


def test_two_missed_survey_reminders_suggest_a_call():
    from backend import patient_view as pv
    from backend.tests.test_patient_view import BRIEF
    pv._links.clear()
    client.post("/patient-view/share", json=BRIEF)
    client.post("/pain-checks/shah-demo/survey", json={"on": True, "phone": "4165550123"})
    m = pc._monitors["shah-demo"]
    t = m["survey_last_sent_at"]
    assert not pc.call_suggested(m, t + 30 * 60000)
    m["survey_sent"].append(t + 60 * 60000)
    assert pc.call_suggested(m, t + 90 * 60000)
    assert f"Missed 2 survey reminders since {pc._hm(t)}" in pc.flags_for(m, t + 90 * 60000)
    pv._links.clear()


@pytest.mark.parametrize("raw", ["123", "abc", "416 555 01234567"])
def test_bad_numbers(raw):
    assert client.post("/pain-checks/x", json={"phone": raw}).status_code == 422


def test_failed_send_is_reported(monkeypatch):
    monkeypatch.setattr(pc, "send_text", lambda phone, body: (False, "Messages refused the text"))
    s = client.post("/pain-checks/shah-demo", json={"phone": "4165550123"}).json()
    assert s["last_send_error"] == "Messages refused the text" and s["last_sent_at"] is None
    assert s["messages"][-1]["outcome"] == "failed"


def test_message_history_is_scoped_redacted_and_keeps_sender_outcome(monkeypatch):
    first = client.post("/pain-checks/shah-demo", json={"phone": "4165550123"}).json()
    event, = first["messages"]
    assert event["kind"] == "pain" and event["outcome"] == "recorded"
    assert "[private visit link]" in event["body"] and "http" not in event["body"]
    assert "4165550123" not in str(event)
    monkeypatch.setattr(pc, "sender_kind", lambda: "messages")
    monkeypatch.setattr(pc, "send_text", lambda phone, body: (True, "submitted"))
    second = client.post("/pain-checks/other-demo", json={"phone": "4165550199"}).json()
    assert [m["outcome"] for m in second["messages"]] == ["submitted"]
    assert client.get("/pain-checks/shah-demo").json()["messages"] == [event]
    assert client.get("/pain-checks/unknown").json() is None
    assert all("messages" not in s for s in client.get("/pain-checks").json())



def test_survey_reminders_text_the_patient_view_and_skip_when_answered():
    from backend import patient_view as pv
    from backend.tests.test_patient_view import BRIEF
    pv._links.clear()
    r = client.post("/pain-checks/shah-demo/survey", json={"on": True, "phone": "4165550123", "first_name": "Rohan"}).json()
    assert r["survey_error"] == "No patient view is open for this patient yet." and not pc._outbox
    assert r["messages"] == []
    token = client.post("/patient-view/share", json=BRIEF).json()["token"]
    r = client.post("/pain-checks/shah-demo/survey", json={"on": True, "every_min": 60}).json()
    assert r["survey_on"] and r["phone"] == "•••-•••-0123" and r["survey_last_sent_at"]
    assert f"http://ward.test:8000/patient.html?t={token}" in pc._outbox[-1]["body"] and pc._outbox[-1]["body"].startswith("Dil-agent · Hi Rohan")
    m = pc._monitors["shah-demo"]
    client.post(f"/patient-view/{token}/survey", json={"feeling": "same", "symptoms": ["none"]})
    sent = len(pc._outbox)
    assert pc.tick(m["survey_next_at"] + 1) == 1 and len(pc._outbox) == sent          # answered within the hour: skipped
    message, = client.get("/pain-checks/shah-demo").json()["messages"]
    assert message["kind"] == "survey" and message["outcome"] == "recorded" and token not in message["body"]
    assert pc.tick(m["survey_next_at"] + 61 * 60000) == 1 and len(pc._outbox) == sent + 1
    client.post("/pain-checks/shah-demo/survey", json={"on": False})
    assert pc.tick(m["survey_next_at"] + 10**8) == 0
    # pain check-ins keep the number already on file
    assert client.post("/pain-checks/shah-demo", json={"phone": "4165550123"}).json()["survey_on"] is False
    pv._links.clear()


class _FakeCohere:
    def __init__(self, reply): self.reply = reply
    def chat(self, **kw):
        self.kw = kw
        return type("R", (), {"message": type("M", (), {"content": [type("C", (), {"text": json.dumps(self.reply)})()]})()})()


def test_voice_answer_is_read_then_confirmed_by_tap(monkeypatch):
    import json as _json  # noqa: F401
    client.post("/pain-checks/shah-demo", json={"phone": "4165550123", "first_name": "Rohan"})
    code = pc._outbox[-1]["body"].split("c=")[1].split()[0]
    out = pc.read_voice("it's about a four and it's going down my left arm", client=_FakeCohere({"score": 4, "signs": ["spreading", "spreading"]}))
    assert out.score == 4 and out.signs == ["spreading"] and out.urgent
    assert pc.read_voice("maybe seven out of ten", client=_FakeCohere({"score": 7, "signs": []})).score is None
    r = client.post(f"/pain-checks/code/{code}", json={"score": 3, "via": "voice", "said": "a three, and it's hard to breathe", "signs": ["breathless"]}).json()
    assert r["severe"]
    s = client.get("/pain-checks").json()[0]
    assert s["ratings"][-1]["said"].startswith("a three") and s["flags"][0] == "Said by voice: trouble breathing"
    monkeypatch.setattr(pc, "has_live_access", lambda: False)
    assert client.post(f"/pain-checks/code/{code}/voice", json={"text": "three"}).status_code == 503


def test_notes_with_or_without_a_rating_show_on_the_patient_page(monkeypatch):
    from backend import patient_view as pv
    from backend.tests.test_patient_view import BRIEF
    pv._links.clear()
    token = client.post("/patient-view/share", json=BRIEF).json()["token"]
    client.post("/pain-checks/shah-demo", json={"phone": "4165550123", "first_name": "Rohan"})
    code = pc._outbox[-1]["body"].split("c=")[1].split()[0]
    assert client.get(f"/pain-checks/code/{code}").json()["visit_path"] == f"/patient.html?t={token}"
    monkeypatch.setattr(pc, "has_live_access", lambda: True)
    monkeypatch.setattr(pc, "note_signs", lambda text: ["breathless"] if "breath" in text else [])
    r = client.post(f"/pain-checks/code/{code}", json={"score": 2, "note": "Could I get some water?"}).json()
    assert not r["severe"] and r["history"][-1]["note"] == "Could I get some water?"
    r = client.post(f"/pain-checks/code/{code}", json={"note": "Feeling short of breath now"}).json()
    assert r["severe"] and r["history"][-1]["score"] is None
    assert client.post(f"/pain-checks/code/{code}", json={"note": "  "}).status_code == 422
    st = client.get("/pain-checks").json()[0]
    assert st["flags"][0] == "In their note: trouble breathing" and not st["call_suggested"]
    mine = client.get(f"/pain-checks/patient/{token}").json()
    assert [h["score"] for h in mine["history"]] == [2, None] and "phone" not in str(mine)
    assert client.get("/pain-checks/patient/nope").status_code == 404
    pv._links.clear()
