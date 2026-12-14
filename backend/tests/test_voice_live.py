"""Opt-in checks against Cohere using only authorized synthetic examples."""

import os
from pathlib import Path
from statistics import median

import pytest
from fastapi.testclient import TestClient

from backend.app import app
from backend.voice import TRANSCRIBE_MODEL
from extraction.config import MODEL, load_api_key

pytestmark = pytest.mark.skipif(os.environ.get("VOICE_RUN_LIVE") != "1",
                                reason="set VOICE_RUN_LIVE=1 to call Cohere")

CASES = [
    ("Pull up how his troponin changed over time", "navigate", "troponin_trend"),
    ("Could his kidney disease explain the elevated troponin?", "clinical_question", None),
    ("What if his next troponin were normal?", "clinical_question", None),
    ("We compared an ECG from last year and the same T-wave inversions were already there.",
     "clinical_update", None),
    ("Change that to 324", "clarify", None),
    ("Order another ECG", "unsupported", None),
]


def _require_key():
    try:
        load_api_key()
    except RuntimeError:
        pytest.skip("Cohere key unavailable")


@pytest.mark.parametrize("model", [MODEL, "north-internal-experimental"])
def test_live_voice_router_acceptance(model, monkeypatch):
    _require_key()
    monkeypatch.setenv("COHERE_VOICE_ROUTER_MODEL", model)
    monkeypatch.setenv("COHERE_VOICE_ROUTER_FALLBACK_MODEL", model)
    errors, timings = [], []
    with TestClient(app) as client:
        for index, (utterance, expected, target) in enumerate(CASES):
            result = client.post("/voice/interpret", json={
                "case_id": "shah-demo", "base_revision": 1, "transcript_version": 1,
                "turn_id": f"case-{index}", "request_id": f"request-{index}", "transcript": utterance,
            })
            payload = result.json()
            if result.status_code != 200:
                errors.append((index, payload.get("detail", {}).get("code", result.status_code)))
                if result.status_code in (429, 503):
                    break
                continue
            if payload["model"] == model:
                timings.append(payload["elapsed_ms"])
            plan = payload["plan"]
            if plan["action"] != expected or (target and plan.get("target") != target):
                errors.append((index, plan["action"], plan.get("target")))
    if timings:
        print(f"{model} router: n={len(timings)}, median={median(timings)} ms, max={max(timings)} ms")
    assert not errors, errors


def test_live_voice_transcription_from_authorized_audio(monkeypatch):
    _require_key()
    fixture = os.environ.get("VOICE_LIVE_WAV")
    if not fixture:
        pytest.skip("set VOICE_LIVE_WAV to a 16 kHz mono PCM WAV of a synthetic utterance")
    if not os.environ.get("COHERE_TRANSCRIBE_MODEL"):
        monkeypatch.setenv("COHERE_TRANSCRIBE_MODEL", TRANSCRIBE_MODEL)
    expected_terms = os.environ.get("VOICE_LIVE_EXPECT", "").split("|")
    with Path(fixture).open("rb") as audio, TestClient(app) as client:
        result = client.post("/voice/transcribe", files={"audio": ("sample.wav", audio, "audio/wav")},
                             data={"request_id": "asr-live", "turn_id": "asr-live"})
    payload = result.json()
    assert result.status_code == 200, payload.get("detail", {}).get("code", result.status_code)
    print(f"{payload['model']} ASR: n=1, {payload['elapsed_ms']} ms, {payload['duration_seconds']:.2f} s audio")
    assert all(term.strip().casefold() in payload["text"].casefold() for term in expected_terms)
