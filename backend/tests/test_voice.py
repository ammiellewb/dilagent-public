"""Offline acceptance tests for the voice API. Network calls are substituted."""

import io
import json
import math
import struct
import wave
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import cohere
import httpx
import pytest
from fastapi.testclient import TestClient

from backend import voice, voice_answer, voice_intent
from backend.app import app
from backend.voice_audio import MAX_FILE_BYTES, MAX_MULTIPART_BYTES

TURN = dict(case_id="shah-demo", base_revision=4, transcript_version=1, turn_id="turn-1", request_id="req-1")
HEADERS = {"x-voice-request-id": "req-1"}
COMPARISON = ("We retrieved an ECG from twelve months ago. "
              "The same T-wave inversions and Q waves were already present.")
FIXTURE = Path(__file__).parent / "fixtures" / "mi_model_rounded.json"


class ProviderError(Exception):
    def __init__(self, status_code):
        self.status_code = status_code


def wav(*, seconds=0.1, rate=16_000, channels=1, width=2):
    buf = io.BytesIO()
    with wave.open(buf, "wb") as out:
        out.setparams((channels, width, rate, 0, "NONE", "not compressed"))
        out.writeframes(b"\0" * (int(seconds * rate) * channels * width))
    return buf.getvalue()


def upload(client, data):
    return client.post("/voice/transcribe", headers=HEADERS,
                       data={"turn_id": "turn-1", "request_id": "req-1"},
                       files={"audio": ("capture.wav", data, "audio/wav")})


def reply(payload):
    return SimpleNamespace(message=SimpleNamespace(content=[
        SimpleNamespace(type="thinking"),
        SimpleNamespace(type="text", text=json.dumps(payload)),
    ]))


def fact(identifier, field, value, *, unit="", time=None, status="present", quote="Fixture observation"):
    return dict(id=identifier, field=field, value=value, unit=unit,
                observed_time=time, status=status, source_text=quote)


def draft(field, value, quote, *, unit="", time="", status="present"):
    return dict(field=field, value=value, unit=unit, observed_time=time, status=status, source_text=quote)


@pytest.fixture
def client():
    with TestClient(app) as value:
        yield value


@pytest.fixture
def fake(monkeypatch):
    calls = SimpleNamespace(
        chat=AsyncMock(), rerank=AsyncMock(),
        audio=SimpleNamespace(transcriptions=SimpleNamespace(create=AsyncMock())),
    )

    @asynccontextmanager
    async def mocked_provider(_request_id):
        yield calls

    monkeypatch.setattr(voice, "provider", mocked_provider)
    return calls


@pytest.mark.parametrize("data", [
    b"webm renamed to WAV", wav()[:-2], wav(rate=44_100), wav(channels=2), wav(width=1),
    wav(seconds=0), wav(seconds=45.2),
    wav()[:28] + struct.pack("<I", 99_999) + wav()[32:],
    wav()[:40] + struct.pack("<I", 4_000) + wav()[44:],
])
def test_invalid_wav_never_calls_provider(client, fake, data):
    res = upload(client, data)
    assert res.status_code == 422
    assert res.json()["detail"]["code"] == "invalid_wav"
    assert res.json()["detail"]["request_id"] == "req-1"
    fake.audio.transcriptions.create.assert_not_awaited()


def test_audio_and_total_chunked_limits(client, fake):
    assert upload(client, b"x" * (MAX_FILE_BYTES + 1)).status_code == 413
    chunks = (b"x" * 16_384 for _ in range(MAX_MULTIPART_BYTES // 16_384 + 1))
    res = client.post("/voice/transcribe", content=chunks,
                      headers={**HEADERS, "content-type": "multipart/form-data; boundary=unit-test"})
    assert res.status_code == 413 and res.json()["detail"]["code"] == "request_too_large"
    fake.audio.transcriptions.create.assert_not_awaited()


def test_native_cohere_multipart_contract_over_mock_transport(client, monkeypatch):
    audio = wav()
    transcript = "Three twenty-four — sorry, three forty-two."
    requests = []

    async def transport(request):
        requests.append(request)
        envelope = await request.aread()
        assert request.url.path == "/v2/audio/transcriptions"
        assert request.headers["content-type"].startswith("multipart/form-data; boundary=")
        assert b'filename="voice.wav"' in envelope and audio in envelope
        assert b"cohere-transcribe-03-2026" in envelope and b'\r\nen\r\n' in envelope
        return httpx.Response(200, json={"text": transcript})

    @asynccontextmanager
    async def native(_request_id):
        async with httpx.AsyncClient(transport=httpx.MockTransport(transport)) as http:
            yield cohere.AsyncClientV2(api_key="offline-test-only", httpx_client=http, max_retries=0)

    monkeypatch.setattr(voice, "provider", native)
    monkeypatch.setattr(voice, "_setting", lambda _, default: default)
    res = upload(client, audio)
    assert res.status_code == 200
    assert res.json()["text"] == transcript
    assert res.json()["duration_seconds"] == 0.1
    assert res.json()["request_id"] == "req-1" and len(requests) == 1


def test_blank_speech_and_cross_origin_fail_closed(client, fake):
    fake.audio.transcriptions.create.return_value = SimpleNamespace(text="  ")
    res = upload(client, wav())
    assert res.status_code == 422 and res.json()["detail"]["code"] == "no_speech"
    res = client.post("/voice/interpret", json={**TURN, "transcript": "Open the ECG evidence"},
                      headers={"origin": "https://example.test"})
    assert res.status_code == 403
    fake.chat.assert_not_awaited()


def test_private_router_schema_falls_back_once(client, fake, monkeypatch):
    monkeypatch.setattr(voice_intent, "router_models", lambda: ("north-internal-experimental", "command-a-plus-05-2026"))
    fake.chat.side_effect = [
        reply({"action": "navigate", "target": "arbitrary_dom_selector"}),
        reply({"action": "navigate", "target": "troponin_trend"}),
    ]
    res = client.post("/voice/interpret", json={**TURN, "transcript": "Pull up how the troponin changed"})
    body = res.json()
    assert res.status_code == 200
    assert body["plan"] == {"action": "navigate", "target": "troponin_trend"}
    assert body["model"] == "command-a-plus-05-2026" and body["fallback"] is True
    assert "thinking" not in fake.chat.await_args_list[0].kwargs
    assert fake.chat.await_count == 2


def test_command_annotations_do_not_expand_the_plan(client, fake):
    fake.chat.return_value = reply({"action": "navigate", "target": "troponin_trend",
                                    "focus": "troponin_trend", "reason": "Unused annotation."})
    result = client.post("/voice/interpret", json={**TURN, "transcript": "Show the troponin trend."}).json()
    assert result["plan"] == {"action": "navigate", "target": "troponin_trend"}
    fake.chat.return_value = reply({"action": "navigate", "target": "troponin_trend", "execute": "other"})
    assert client.post("/voice/interpret", json={**TURN, "transcript": "Show the troponin trend."}).status_code == 502


def test_router_supplies_original_clinical_text_without_model_echo(client, fake):
    text = "Correction: repeat troponin was 324 ng/L, sorry, 342 ng/L."
    fake.chat.return_value = reply({"action": "clinical_update", "focus": "troponin_trend",
                                  "target": "troponin_trend", "question": "", "candidate_ids": []})
    result = client.post("/voice/interpret", json={**TURN, "transcript": text}).json()
    assert result["plan"] == {"action": "clinical_update", "exact_update_text": text, "focus": "troponin_trend"}
    text = "Could his kidney disease explain the troponin?"
    fake.chat.return_value = reply({"action": "clinical_question", "reason": "Question about existing findings.",
                                  "target": "overview"})
    result = client.post("/voice/interpret", json={**TURN, "transcript": text}).json()
    assert result["plan"] == {"action": "clinical_question", "question": text, "focus": None}


@pytest.mark.parametrize("utterance", [
    "What if his repeat troponin were normal", "Could his kidney disease explain the elevated troponin?",
])
def test_misclassified_question_is_read_only(client, fake, utterance):
    fake.chat.return_value = reply({"action": "clinical_update", "exact_update_text": utterance})
    result = client.post("/voice/interpret", json={**TURN, "transcript": utterance}).json()
    assert result["plan"]["action"] == "clinical_question"
    res = client.post("/voice/propose", json={**TURN, "transcript": utterance, "facts": [],
                                              "source_kind": "clinician_typed"})
    assert res.status_code == 422
    assert fake.chat.await_count == (0 if utterance.startswith("What if") else 1)


def test_changes_require_exact_text_and_ambiguous_references_require_selection(client, fake):
    fake.chat.return_value = reply({"action": "clinical_update", "exact_update_text": "His repeat was 342"})
    res = client.post("/voice/interpret", json={**TURN, "transcript": "His repeat was 324"})
    assert res.json()["plan"]["action"] == "clarify"
    fake.chat.return_value = reply({"action": "clinical_update", "exact_update_text": "Change that to 324"})
    res = client.post("/voice/interpret", json={**TURN, "transcript": "Change that to 324",
                                               "observations": [{"id": "lab-1", "label": "Repeat troponin"}]})
    assert res.json()["plan"]["candidate_ids"] == ["lab-1"]
    assert res.json()["model"] is None
    fake.chat.assert_awaited_once()


def test_orders_cannot_become_chart_mutations(client, fake):
    utterance = "Please order another ECG"
    fake.chat.return_value = reply({"action": "clinical_update", "exact_update_text": utterance})
    assert client.post("/voice/interpret", json={**TURN, "transcript": utterance}).json()["plan"]["action"] == "unsupported"


def test_provider_access_has_no_fallback_and_error_omits_provider_detail(client, monkeypatch):
    from backend import voice_provider
    calls = AsyncMock(side_effect=ProviderError(403))
    monkeypatch.setattr(voice_provider, "load_api_key", lambda: "offline-test-only")
    monkeypatch.setattr(cohere, "AsyncClientV2", lambda **_: SimpleNamespace(chat=calls))
    monkeypatch.setattr(voice_intent, "router_models", lambda: ("north-internal-experimental", "fallback"))
    result = client.post("/voice/interpret", json={**TURN, "transcript": "Show me the ECG"})
    assert result.status_code == 503
    assert result.json()["detail"]["code"] == "provider_access"
    assert calls.await_count == 1


def proposal(client, fake, transcript, drafts, facts=(), **extra):
    fake.chat.return_value = reply({"facts": drafts})
    return client.post("/voice/propose", json={
        **TURN, "facts": list(facts), "transcript": transcript, "source_kind": "clinician_typed", **extra,
    })


def test_fictional_prior_ecg_changes_only_the_comparison(client, fake):
    old = fact("f1", "ecg_change_chronicity", "unknown if new", status="unknown")
    q = "The same T-wave inversions and Q waves were already present."
    response = proposal(client, fake, COMPARISON, [
        draft("ecg_change_chronicity", "pre-existing", q),
        draft("ecg_q_waves", "", q),
    ], [old, fact("f2", "ecg_t_wave_inversion", "")]).json()
    assert response["status"] == "review"
    assert len(response["operations"]) == 1
    op = response["operations"][0]
    assert op["kind"] == "replace_fact" and op["fact_id"] == old["id"]
    assert op["before"] == old and op["after"]["value"] == "pre-existing"
    assert op["after"]["source_text"] == q


def test_duplicate_lab_and_conflicting_lab_require_distinct_handling(client, fake):
    old = fact("lab-1", "troponin", "342", unit="ng/L", time="3 h")
    same = "Repeat troponin was 342 ng/L at three hours."
    res = proposal(client, fake, same, [draft("troponin", "342", same, unit="ng/L", time="3 hours")], [old])
    assert res.json()["status"] == "no_change" and res.json()["operations"] == []
    changed = "Repeat troponin was 324 ng/L at three hours."
    res = proposal(client, fake, changed, [draft("troponin", "324", changed, unit="ng/L", time="3 hours")], [old])
    assert res.json()["status"] == "clarify"
    corrected = "Correction: repeat troponin was 324 ng/L at three hours."
    res = proposal(client, fake, corrected, [draft("troponin", "324", corrected, unit="ng/L", time="3 hours")], [old])
    assert res.json()["operations"][0]["before"]["id"] == old["id"]


def test_quote_number_and_negation_validation(client, fake):
    quote = "Troponin collected at 2 hours was 1850 ng/L and reported at 3 hours."
    res = proposal(client, fake, quote, [draft("troponin", "185", quote, unit="ng/L", time="2 h")])
    assert res.json()["status"] == "clarify" and res.json()["operations"] == []
    negation = "He denies chest pain."
    res = proposal(client, fake, negation, [draft("chest_pain", "", negation)])
    assert res.json()["status"] == "clarify"
    res = proposal(client, fake, negation, [draft("chest_pain", "", negation, status="absent")])
    assert res.json()["operations"][0]["after"]["status"] == "absent"
    unknown = "Chest pain was not documented."
    res = proposal(client, fake, unknown, [draft("chest_pain", "", unknown, status="unknown")])
    assert res.json()["operations"][0]["after"]["status"] == "unknown"


def test_recorded_availability_not_inferred_from_collection(client, fake):
    transcript = "Troponin collected at 2 hours was 185 ng/L."
    res = proposal(client, fake, transcript, [draft("troponin", "185", transcript, unit="ng/L", time="2 h")])
    op = res.json()["operations"][0]
    assert op["taken_at"] == 2 and op["available_at"] is None


def test_number_only_correction_requires_and_uses_the_selected_observation(client, fake):
    target = fact("lab-1", "troponin", "342", unit="ng/L", time="3 h")
    utterance = "Change that to 324"
    res = proposal(client, fake, utterance, [], [target], selected_observation_id="lab-1")
    op = res.json()["operations"][0]
    assert op["before"] == target
    assert (op["after"]["value"], op["after"]["unit"], op["after"]["observed_time"]) == ("324", "ng/L", "3 h")
    assert op["after"]["source_text"] == utterance
    fake.chat.assert_not_awaited()


def test_self_correction_preserves_the_final_spoken_value(client, fake):
    old = fact("lab-1", "troponin", "360", unit="ng/L", time="3 h")
    note = "Correction: repeat troponin at three hours was 324 ng/L, sorry, 342 ng/L."
    first = proposal(client, fake, note, [draft("troponin", "324", note, unit="ng/L", time="3 hours")], [old])
    assert first.json()["status"] == "clarify"
    final = proposal(client, fake, note, [draft("troponin", "342", note, unit="ng/L", time="3 hours")], [old])
    assert final.json()["operations"][0]["after"]["source_text"] == note
    assert final.json()["operations"][0]["after"]["value"] == "342"


def test_prediction_preserves_middle_peak_and_ignores_late_results(client, monkeypatch):
    monkeypatch.setenv("MODEL_PATH", str(FIXTURE))
    observations = []
    facts = []
    for i, value, taken, available in [(1, 100, 0, 0), (2, 900, 2, 2.5), (3, 120, 5, 6), (4, 9000, 4, 8)]:
        facts.append(fact(f"f{i}", "troponin", str(value), unit="ng/L", time=f"{taken} h"))
        observations.append({"id": f"lab-{i}", "fact_id": f"f{i}", "value": value, "unit": "ng/L",
                             "taken_at": taken, "available_at": available, "verification": "clinician_confirmed"})
    body = {"case_id": "shah-demo", "case_revision": 1, "analysis_run_id": "prediction1",
            "facts": facts, "observations": observations,
            "model_overrides": {"age": 65, "troponin_ng_l": [999999]}}
    first = client.post("/voice/predict", json=body).json()
    assert first["status"] == "ready" and first["prediction"]["features"]["trop_log_max"] == pytest.approx(2.95424)
    assert first["prediction"]["features"]["trop_abs_log_change"] == pytest.approx(math.log10(120 / 100))
    assert first["model_input"]["age"] == 65 and first["model_input"]["troponin_ng_l"] == [100, 900, 120]
    second = client.post("/voice/predict", json={**body, "case_revision": 2, "analysis_run_id": "prediction2",
                                                "facts": facts + [fact("f8", "ecg_change_chronicity", "pre-existing")]}).json()
    assert second["fingerprint"] == first["fingerprint"] and second["reused"]
    assert second["prediction"] == first["prediction"] and second["case_revision"] == 2


def test_pending_model_is_honest(client, monkeypatch, tmp_path):
    monkeypatch.setenv("MODEL_PATH", str(tmp_path / "missing.json"))
    res = client.post("/voice/predict", json={"case_id": "shah-demo", "case_revision": 1,
                                              "analysis_run_id": "p1", "facts": [], "observations": []})
    assert res.json()["status"] == "pending" and res.json()["prediction"]["probability"] is None


def test_answer_uses_topic_query_and_real_retrieved_ids(client, fake, monkeypatch):
    from unittest.mock import Mock
    from backend import ccs_retrieval as ccs
    from backend.schemas import EvidenceResponse, Passage
    page = next(p for p in ccs.catalog() if p["url"].startswith(ccs.SOURCES["classification"][1]))
    pid = page["id"]
    retrieve = Mock(return_value=EvidenceResponse(query="demo", passages=[Passage(**page, relevance=0.9)]))
    monkeypatch.setattr(ccs, "retrieve", retrieve)
    fake.chat.return_value = reply({"items": [
        {"kind": "answer", "text": "Fictional grounded response", "fact_ids": ["ckd"], "passage_ids": [pid]},
        {"kind": "clinician_review", "text": "Unknown citation", "fact_ids": [], "passage_ids": ["fake"]},
        {"kind": "uncertainty", "text": "There is a 20% risk.", "fact_ids": ["ckd"], "passage_ids": [pid]},
    ]})
    res = client.post("/voice/answer", json={**TURN, "facts": [fact("ckd", "ckd", "CKD")],
                                            "question": "Could PATIENT_IDENTIFIER's kidney disease explain the troponin?"})
    assert res.status_code == 200
    assert "PATIENT_IDENTIFIER" not in retrieve.call_args.args[0]
    assert [p["url"] for p in res.json()["passages"]] == [page["url"]]
    assert len(res.json()["items"]) == 1
    assert res.json()["status"] == "draft_for_clinician_review"
    assert res.json()["retrieval_mode"] == "ccs_with_acc_kidney_context"
    prompt = fake.chat.call_args.kwargs["messages"][-1]["content"]
    assert "Patients with chronic kidney disease" in prompt


def test_reperfusion_population_check_uses_current_facts(client, fake, monkeypatch):
    from backend import ccs_retrieval as ccs
    from backend.schemas import EvidenceResponse, Passage
    source = Passage(**ccs.catalog()[0], relevance=0.9)
    monkeypatch.setattr(ccs, "retrieve", lambda *args: EvidenceResponse(query="STEMI", passages=[source]))
    question = "Does the STEMI reperfusion passage apply to this patient?"
    for status, phrase in [("absent", "no ST-segment elevation"), ("present", "documents ST-segment elevation"),
                           ("unknown", "does not establish a consistent")]:
        finding = {**fact("st", "ecg_st_elevation", ""), "status": status}
        res = client.post("/voice/answer", json={**TURN, "question": question, "facts": [finding]})
        assert res.status_code == 200
        item, = res.json()["items"]
        assert phrase in item["text"] and "unestablished" in item["text"]
        assert item["fact_ids"] == ["st"] and item["passage_ids"] == [source.id]
    res = client.post("/voice/answer", json={**TURN, "question": "What investigations are relevant?", "facts": []})
    assert res.status_code == 422 and res.json()["detail"]["code"] == "no_evidence"
    fake.chat.assert_not_awaited()


def test_voice_retrieval_failure_is_explicit(client, fake, monkeypatch):
    from unittest.mock import Mock
    from backend import ccs_retrieval
    monkeypatch.setattr(ccs_retrieval, "retrieve", Mock(side_effect=RuntimeError("offline")))
    response = client.post("/voice/answer", json={**TURN, "question":"Review these findings", "facts":[]})
    assert response.status_code == 502
    assert response.json()["detail"]["code"] == "evidence_unavailable"
    fake.chat.assert_not_awaited()
