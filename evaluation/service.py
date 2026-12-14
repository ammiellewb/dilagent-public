"""Instrument production FastAPI routes inside the standalone evaluation process."""

import asyncio
import hashlib
import re
from contextlib import asynccontextmanager, nullcontext
from datetime import datetime, timezone
from time import perf_counter
from types import SimpleNamespace
from unittest.mock import patch

import httpx
from fastapi import HTTPException
from fastapi.testclient import TestClient

from backend import app as api
from backend import assessment, evidence, voice, voice_answer, voice_intent, voice_provider
from backend.app import app
from backend.voice_guideline import guideline_collection

PATHS = {
    "transcribe": "/voice/transcribe", "interpret": "/voice/interpret", "propose": "/voice/propose",
    "answer": "/voice/answer", "assessment": "/assessment/refresh", "predict": "/voice/predict",
}
ERROR_CODE = re.compile(r"[a-z][a-z0-9_]{0,59}\Z")
SAFE_KEY = re.compile(r"authorization|cookie|api[_-]?key|password|private_reasoning|headers", re.I)
SECRET_TEXT = re.compile(
    r"(?i)(?:Bearer\s+\S+|(?:api[_ -]?key|password|secret)\s*[:=]\s*[\x22\x27]?[\w-]{12,})"
)


def sanitize(value, secrets=()):
    if isinstance(value, dict):
        return {key: sanitize(item, secrets) for key, item in value.items() if not SAFE_KEY.search(key)}
    if isinstance(value, list):
        return [sanitize(item, secrets) for item in value]
    if isinstance(value, str):
        for secret in secrets:
            if secret:
                value = value.replace(secret, "[redacted]")
        return SECRET_TEXT.sub("[redacted]", value)
    return value


def usage(reply):
    data = getattr(reply, "usage", None) or getattr(reply, "meta", None)
    measured = {}
    for group in ("tokens", "billed_units"):
        source = getattr(data, group, None)
        units = {name: value for name in ("input_tokens", "output_tokens", "search_units", "classifications")
                 if type(value := getattr(source, name, None)) in (int, float)}
        if units:
            measured[group] = units
    return measured or None


def duration(start):
    return round((perf_counter() - start) * 1000)


def failure(status, payload):
    detail = payload.get("detail")
    code = detail.get("code") if isinstance(detail, dict) else None
    return {"code": code if isinstance(code, str) and ERROR_CODE.fullmatch(code) else
            ("request_validation" if status == 422 else "http_error"),
            "http_status": status, "retryable": bool(isinstance(detail, dict) and detail.get("retryable"))}


class Services:
    def __init__(self, live, budget, config):
        self.live = live
        self.budget = budget
        self.config = config
        self.used = 0
        self.client = TestClient(app, raise_server_exceptions=False)
        self.records = []
        self.attempts = []

    def begin_case(self):
        self.records = []

    async def invoke(self, method, operation, request_id, *, model=None, injected=False):
        started = perf_counter()
        attempt = {"method": method, "model": model, "index": len(self.attempts) + 1}
        self.attempts.append(attempt)
        try:
            if injected:
                attempt["status"] = "injected_timeout"
                raise voice_provider.voice_error(504, "injected_timeout", "Injected assessment timeout.",
                                                 request_id, True)
            if not self.live:
                attempt["status"] = "offline"
                raise voice_provider.voice_error(503, "offline", "Provider disabled in the offline runner.",
                                                 request_id)
            if self.used >= self.budget:
                attempt["status"] = "budget_exhausted"
                raise voice_provider.voice_error(503, "budget_exhausted", "The evaluation call budget is exhausted.",
                                                 request_id)
            self.used += 1
            reply = await operation()
            attempt.update(status="ok", usage=usage(reply))
            return reply
        except Exception as exc:
            if "status" not in attempt:
                status = getattr(exc, "status_code", None)
                attempt["status"] = ("timeout" if isinstance(exc, (TimeoutError, httpx.TimeoutException)) else
                                     "provider_rejected" if status in (400, 404, 422) else "provider_failure")
                if type(status) is int:
                    attempt["http_status"] = status
            raise
        except asyncio.CancelledError:
            attempt["status"] = "timeout_or_cancel"
            raise
        finally:
            attempt["duration_ms"] = duration(started)

    def perform(self, call, router, scenario, audio=None):
        stage, body, baseline = call["stage"], call["body"], call["baseline"]
        request_id = body.get("request_id") or body.get("analysis_run_id")
        injected = stage == "assessment" and not baseline and scenario.get("fault") == "assessment_timeout"
        self.attempts = []
        started_utc = datetime.now(timezone.utc).isoformat()
        started = perf_counter()
        asr_name, ranker = self.config["transcription"], self.config["reranker"]
        original_setting = voice._setting
        get_retrieval_client = voice_answer.ccs_retrieval.get_client
        by_text = {ref.text: ref.id for ref in guideline_collection().values()}

        @asynccontextmanager
        async def traced_provider(real_request_id):
            async def chat(**kwargs):
                return await self.invoke("chat", lambda: real.chat(**kwargs), real_request_id,
                                         model=kwargs["model"], injected=injected)

            async def rerank(**kwargs):
                reply = await self.invoke("rerank", lambda: real.rerank(**kwargs), real_request_id,
                                          model=kwargs["model"])
                documents = kwargs["documents"]
                ids = [by_text.get(doc) or "sha256:" + hashlib.sha256(doc.encode()).hexdigest()
                       for doc in documents]
                self.attempts[-1]["ranked_references"] = [ids[r.index] for r in getattr(reply, "results", [])
                                                           if type(r.index) is int and 0 <= r.index < len(ids)]
                return reply

            async def transcribe(**kwargs):
                return await self.invoke("transcribe", lambda: real.audio.transcriptions.create(**kwargs),
                                         real_request_id, model=kwargs["model"])

            async def no_rank(**_):
                self.attempts.append({"method": "rerank", "model": ranker, "status": "injected_skip",
                                      "duration_ms": 0})
                raise RuntimeError("Injected fallback for regeneration failure test")

            proxy = SimpleNamespace(chat=chat, rerank=no_rank if injected else rerank,
                                    audio=SimpleNamespace(transcriptions=SimpleNamespace(create=transcribe)))
            if self.live and not injected:
                async with voice_provider.provider(real_request_id) as real:
                    yield proxy
            else:
                yield proxy

        # CCS retrieval runs in a worker thread. Meter each embed and rerank call.
        def traced_retrieval_client():
            def method(name):
                def measured(**kwargs):
                    async def call():
                        return getattr(get_retrieval_client(), name)(**kwargs)
                    return asyncio.run(self.invoke(name, call, request_id, model=kwargs["model"]))
                return measured
            return SimpleNamespace(embed=method("embed"), rerank=method("rerank"))

        scorer = (patch.object(api, "current_model", return_value=(None, None))
                  if stage == "predict" and self.config["prediction"]["status"] != "ready" else nullcontext())
        with (scorer, patch.object(voice_intent, "router_models", return_value=(router,)),
              patch.object(voice, "provider", traced_provider),
              patch.object(assessment, "provider", traced_provider),
              patch.object(voice, "_setting", side_effect=lambda key, default: asr_name
                           if key == "COHERE_TRANSCRIBE_MODEL" else original_setting(key, default)),
              patch.object(evidence, "rerank_model", return_value=ranker),
              patch.object(assessment, "MODEL", self.config["assessment"]),
              patch.object(voice_answer.ccs_retrieval, "get_client", traced_retrieval_client),
              patch.object(evidence, "exa_configured", return_value=self.config["exa"])):
            if stage == "transcribe":
                if audio is None:
                    result = {"error": {"code": "audio_unavailable", "retryable": False}}
                    self.records.append({"stage": stage, "status": "unavailable", **result,
                                         "request_id": request_id, "started_utc": started_utc,
                                         "duration_ms": duration(started)})
                    return result
                response = self.client.post(PATHS[stage], data=body,
                                            files={"audio": ("fictional.wav", audio, "audio/wav")})
            else:
                response = self.client.post(PATHS[stage], json=body)
        try:
            payload = response.json()
        except ValueError:
            payload = {}
        record = {"stage": stage, "baseline": baseline, "request_id": request_id, "started_utc": started_utc,
                  "duration_ms": duration(started),
                  "http_status": response.status_code, "provider_attempts": self.attempts, "injected": injected}
        if response.is_success:
            record.update(status=payload.get("status", "ok"), result=payload)
            result = {"body": payload}
        else:
            error = failure(response.status_code, payload)
            if error["code"] == "invalid_plan":
                error["origin"] = ("provider_rejected" if any(a["status"] == "provider_rejected"
                                                              for a in self.attempts) else "invalid_model_output")
            unavailable = error["code"] in {"offline", "cohere_unconfigured", "budget_exhausted"}
            record.update(status="unavailable" if unavailable else "error", error=error)
            result = {"error": error}
        self.records.append(record)
        return result
