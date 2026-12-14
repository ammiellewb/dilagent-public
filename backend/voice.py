"""Stateless voice API. Interpretation and proposals have no write endpoint."""

from time import perf_counter

from fastapi import APIRouter, Request
from pydantic import TypeAdapter, ValidationError
from starlette.datastructures import UploadFile
from starlette.exceptions import HTTPException

from backend.evidence import _setting
from backend.voice_answer import answer
from backend.voice_audio import MAX_FILE_BYTES, MAX_MULTIPART_BYTES, MAX_SECONDS, wav_duration
from backend.voice_intent import interpret
from backend.voice_provider import elapsed, provider, voice_error
from backend.voice_schemas import (
    AnswerRequest, AnswerResponse, Identifier, InterpretRequest, InterpretResponse, Proposal, ProposalRequest,
    TranscribeResponse,
)
from backend.voice_updates import dated_troponin_proposal, extract_proposal, retraction_proposal

router = APIRouter(prefix="/voice", tags=["voice"])
identifier = TypeAdapter(Identifier)
TRANSCRIBE_MODEL = "cohere-transcribe-03-2026"


def _origin(request: Request, request_id: str | None) -> None:
    origin = request.headers.get("origin")
    if origin is not None and origin != f"{request.url.scheme}://{request.url.netloc}":
        raise voice_error(403, "cross_origin", "Open the clinician workspace from its own server.",
                          request_id)


def _header_id(request: Request) -> str | None:
    try:
        return identifier.validate_python(request.headers.get("x-voice-request-id"))
    except ValidationError:
        return None


def recording_limit() -> int:
    try:
        return min(MAX_SECONDS, max(1, int(_setting("VOICE_MAX_SECONDS", str(MAX_SECONDS)))))
    except ValueError:
        return MAX_SECONDS


@router.get("/config")
async def voice_config(request: Request):
    _origin(request, None)
    return {"max_seconds": recording_limit()}


async def _bounded_form(request: Request, request_id: str | None) -> Request:
    """Cap bytes from ASGI events before handing the body to the multipart parser."""
    if request.headers.get("content-type", "").split(";", 1)[0].lower() != "multipart/form-data":
        raise voice_error(415, "unsupported_media", "Send one WAV file as multipart form data.", request_id)
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > MAX_MULTIPART_BYTES:
            raise voice_error(413, "request_too_large", "The multipart request exceeds 3 MiB.", request_id)
        raw.extend(chunk)

    async def receive():
        return {"type": "http.request", "body": bytes(raw), "more_body": False}

    return Request(request.scope, receive)


@router.post("/transcribe", response_model=TranscribeResponse)
async def transcribe(request: Request) -> TranscribeResponse:
    started = perf_counter()
    request_id = _header_id(request)
    _origin(request, request_id)
    bounded = await _bounded_form(request, request_id)
    try:
        async with bounded.form(max_files=1, max_fields=3, max_part_size=256) as form:
            try:
                submitted_id = identifier.validate_python(form.get("request_id"))
                turn_id = identifier.validate_python(form.get("turn_id"))
            except ValidationError:
                raise voice_error(422, "invalid_identifiers", "Supply a valid request and turn identifier.",
                                  request_id) from None
            if request_id is not None and request_id != submitted_id:
                raise voice_error(422, "invalid_identifiers", "Request identifiers do not match.", request_id)
            request_id = submitted_id
            audio = form.get("audio")
            language = form.get("language", "en")
            if not isinstance(language, str) or language not in {"en", "fr", "es"}:
                raise voice_error(422, "unsupported_language", "Unsupported transcription language.", request_id)
            expected = ["audio", "request_id", "turn_id"]
            if "language" in form:
                expected.append("language")
            if not isinstance(audio, UploadFile) or sorted(key for key, _ in form.multi_items()) != sorted(expected):
                raise voice_error(422, "invalid_upload", "Send one WAV, a request ID and a turn ID.", request_id)
            data = await audio.read(MAX_FILE_BYTES + 1)
            if len(data) > MAX_FILE_BYTES:
                raise voice_error(413, "audio_too_large", "The audio file exceeds 2 MiB.", request_id)
            try:
                duration = wav_duration(data, recording_limit())
            except ValueError as exc:
                raise voice_error(422, "invalid_wav", str(exc), request_id) from None
    except HTTPException as exc:
        if exc.status_code == 400:
            raise voice_error(400, "invalid_multipart", "The multipart upload is malformed.", request_id) from None
        raise

    model = _setting("COHERE_TRANSCRIBE_MODEL", TRANSCRIBE_MODEL)
    async with provider(request_id) as client:
        result = await client.audio.transcriptions.create(
            model=model, language=language, file=("voice.wav", data, "audio/wav"),
        )
    text = getattr(result, "text", None)
    if not isinstance(text, str) or not text.strip():
        raise voice_error(422, "no_speech", "No usable speech was transcribed. Record again or type.",
                          request_id)
    if len(text) > 4000:
        raise voice_error(422, "transcript_too_long", "Record one shorter utterance.", request_id)
    return TranscribeResponse(request_id=request_id, turn_id=turn_id, text=text, model=model,
                              duration_seconds=duration, elapsed_ms=elapsed(started))


@router.post("/interpret", response_model=InterpretResponse)
async def interpret_route(body: InterpretRequest, request: Request) -> InterpretResponse:
    started = perf_counter()
    _origin(request, body.request_id)
    async with provider(body.request_id) as client:
        plan, model, fallback = await interpret(body, client)
    return InterpretResponse(
        **body.model_dump(include={"case_id", "base_revision", "transcript_version", "turn_id", "request_id"}),
        plan=plan, model=model, fallback=fallback, elapsed_ms=elapsed(started),
    )


@router.post("/propose", response_model=Proposal)
async def proposal_route(body: ProposalRequest, request: Request) -> Proposal:
    started = perf_counter()
    _origin(request, body.request_id)
    local = retraction_proposal(body, started) or dated_troponin_proposal(body, started)
    if local is not None:
        return local
    async with provider(body.request_id) as client:
        return await extract_proposal(body, client, started)


@router.post("/answer", response_model=AnswerResponse)
async def answer_route(body: AnswerRequest, request: Request) -> AnswerResponse:
    started = perf_counter()
    _origin(request, body.request_id)
    async with provider(body.request_id) as client:
        return await answer(body, client, started)
