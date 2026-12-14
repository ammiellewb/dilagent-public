"""Bounded Cohere calls shared by the voice endpoints."""

import asyncio
from contextlib import asynccontextmanager
from time import perf_counter

import cohere
import httpx
from fastapi import HTTPException

from backend.evidence import _setting
from extraction.config import MODEL, load_api_key

TIMEOUT = 15
PROVIDER_SLOTS = asyncio.Semaphore(3)


def voice_error(status: int, code: str, message: str, request_id: str | None, retryable: bool = False):
    return HTTPException(status, {
        "code": code, "message": message, "request_id": request_id, "retryable": retryable,
    })


def elapsed(start: float) -> int:
    return round((perf_counter() - start) * 1000)


def provider_status(exc: Exception) -> int | None:
    return getattr(exc, "status_code", None)


@asynccontextmanager
async def provider(request_id: str):
    try:
        key = load_api_key()
    except RuntimeError:
        raise voice_error(503, "cohere_unconfigured", "Configure a Cohere API key on the server.", request_id) from None

    try:
        async with asyncio.timeout(TIMEOUT), PROVIDER_SLOTS, httpx.AsyncClient(timeout=TIMEOUT) as transport:
            yield cohere.AsyncClientV2(
                api_key=key, httpx_client=transport, timeout=TIMEOUT, max_retries=0,
            )
    except (TimeoutError, httpx.TimeoutException):
        raise voice_error(504, "provider_timeout", "Cohere did not respond in time. Retry this step.",
                          request_id, True) from None
    except (HTTPException, asyncio.CancelledError):
        raise
    except Exception as exc:
        status = provider_status(exc)
        if status in (401, 403):
            raise voice_error(503, "provider_access", "Check Cohere access for the configured model.",
                              request_id) from None
        if status == 429:
            headers = getattr(exc, "headers", None) or {}
            delay = headers.get("retry-after", "")
            error = voice_error(429, "provider_rate_limit", "Cohere is rate limited. Wait and retry.",
                                request_id, True)
            if delay:
                error.headers = {"Retry-After": delay}
            raise error from None
        raise voice_error(502, "provider_failure", "Cohere could not complete this step.",
                          request_id, status is None or status >= 500) from None


def router_models() -> tuple[str, ...]:
    fallback = _setting("COHERE_VOICE_ROUTER_FALLBACK_MODEL", MODEL)
    primary = _setting("COHERE_VOICE_ROUTER_MODEL", fallback)
    return tuple(dict.fromkeys((primary, fallback)))
