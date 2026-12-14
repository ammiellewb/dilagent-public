"""Patient view: shared brief, survey and how answers map to model inputs. No network."""

import json
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from backend import patient_view as pv
from backend.app import app

client = TestClient(app)
BRIEF = {"patient_id": "shah-demo", "first_name": "Rohan", "bed": "ED · Bed 12", "arrived_at": 1_700_000_000_000,
         "tests": [{"key": "troponin", "name": "Heart blood test (troponin)", "status": "done", "when": "at arrival"},
                   {"key": "troponin_repeat", "name": "Repeat heart blood test", "status": "due", "when": "in about 20 minutes"}],
         "next_steps": ["A second blood test in about 20 minutes."]}


class Fake:
    def __init__(self, payload):
        self.payload, self.calls = payload, []

    def chat(self, **kw):
        self.calls.append(kw)
        text = self.payload if isinstance(self.payload, str) else json.dumps(self.payload)
        return SimpleNamespace(message=SimpleNamespace(content=[SimpleNamespace(type="text", text=text)]))


@pytest.fixture(autouse=True)
def clean():
    pv._links.clear(); pv._translations.clear()
    yield


def test_share_read_update_and_expire(monkeypatch):
    r = client.post("/patient-view/share", json=BRIEF).json()
    assert r["path"] == f"/patient.html?t={r['token']}" and len(r["token"]) >= 12
    got = client.get(f"/patient-view/{r['token']}").json()
    assert got["first_name"] == "Rohan" and got["tests"][1]["status"] == "due" and "probability" not in json.dumps(got)
    again = client.post("/patient-view/share", json={**BRIEF, "token": r["token"], "bed": "ED · Bed 3"}).json()
    assert again["token"] == r["token"] and client.get(f"/patient-view/{r['token']}").json()["bed"] == "ED · Bed 3"
    other = client.post("/patient-view/share", json={**BRIEF, "patient_id": "demo0003", "token": r["token"]}).json()
    assert other["token"] != r["token"]                     # a token can't be moved to another patient
    assert client.post("/patient-view/share", json=BRIEF).json()["token"] == r["token"]   # one link per patient
    assert client.get("/patient-view/by-patient/shah-demo").json()["token"] == r["token"]
    assert client.get("/patient-view/by-patient/nobody").status_code == 404
    assert {l["patient_id"] for l in client.get("/patient-view/links").json()} == {"shah-demo", "demo0003"}
    monkeypatch.setattr(pv, "_now", lambda: 10**12)
    assert client.get(f"/patient-view/{r['token']}").status_code == 404


def test_survey_maps_to_model_inputs_and_flags():
    t = client.post("/patient-view/share", json=BRIEF).json()["token"]
    s = client.post(f"/patient-view/{t}/survey", json={"feeling": "worse", "symptoms": ["chest_pain", "sweating"], "pain_score": 6, "health_today": 40}).json()
    assert s["model_inputs"] == {"chest_discomfort": True, "radiation": False, "sweating": True, "cough_or_fever": False}
    assert s["flags"] == ["Feels worse than on arrival", "Chest pain now (6/10)"]
    none = client.post(f"/patient-view/{t}/survey", json={"symptoms": ["none", "sweating"]}).json()
    assert none["symptoms"] == ["none"] and not any(none["model_inputs"].values())
    skipped = client.post(f"/patient-view/{t}/survey", json={"feeling": "better"}).json()
    assert skipped["model_inputs"] == {}                    # unanswered symptoms question proposes nothing
    assert len(client.get(f"/patient-view/{t}/survey").json()) == 3


def test_bad_input_is_refused():
    t = client.post("/patient-view/share", json=BRIEF).json()["token"]
    assert client.post(f"/patient-view/{t}/survey", json={"pain_score": 11}).status_code == 422
    assert client.post(f"/patient-view/{t}/survey", json={"symptoms": ["telepathy"]}).status_code == 422
    assert client.get("/patient-view/not-a-token").status_code == 404


def test_interpret_keeps_denials_apart():
    reading = {"feeling": "worse", "symptoms_present": ["chest_pain", "sweating", "breathless"], "symptoms_denied": ["breathless", "cough_or_fever"],
               "pain_score": 7, "health_today": -1, "other": "Worried about my daughter waiting outside."}
    out = pv.interpret("My chest feels tight, 7 out of 10, sweaty, no cough, breathing is fine", "en", client=Fake(reading))
    assert out.answers.symptoms == ["chest_pain", "sweating"] and out.denied == ["breathless", "cough_or_fever"]
    assert out.answers.pain_score == 7 and out.answers.health_today is None and out.answers.feeling == "worse"


def test_translation_is_cached():
    fake = Fake(["Prueba de sangre del corazón", "Su próximo paso"])
    assert pv.translate_many(["Heart blood test", "Your next step"], "es", client=fake) == ["Prueba de sangre del corazón", "Su próximo paso"]
    assert pv.translate_many(["Heart blood test"], "es", client=fake) == ["Prueba de sangre del corazón"] and len(fake.calls) == 1
    assert pv.translate_many(["x"], "en") == ["x"]


def test_translation_needs_cohere(monkeypatch):
    t = client.post("/patient-view/share", json=BRIEF).json()["token"]
    monkeypatch.setattr("backend.patient_view.has_live_access", lambda: False)
    assert client.post(f"/patient-view/{t}/translate", json={"lang": "hi", "texts": ["hello"]}).status_code == 503
    assert client.post(f"/patient-view/{t}/translate", json={"lang": "en", "texts": ["hello"]}).json()["texts"] == ["hello"]


def test_results_only_travel_with_the_brief_and_no_estimate():
    t = client.post("/patient-view/share", json={**BRIEF, "results_confirmed": True, "troponins": [{"hours": 0, "value": 185}, {"hours": 3, "value": 342}],
                                                   "ecg_documented": True, "conditions": ["Diabetes", "Chronic kidney disease"], "sex": "M"}).json()["token"]
    got = client.get(f"/patient-view/{t}").json()
    assert got["troponins"][1]["value"] == 342 and got["conditions"] == ["Diabetes", "Chronic kidney disease"]
    assert not any(k in got for k in ("probability", "estimate", "risk"))
    assert client.post("/patient-view/share", json={**BRIEF, "troponins": [{"hours": 9, "value": 1}]}).status_code == 422
