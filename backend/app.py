"""API server. Run from the repo root:

    .venv/bin/uvicorn backend.app:app --reload --port 8000

The UI is served at http://localhost:8000/ and the interactive API docs at http://localhost:8000/docs
"""

from __future__ import annotations

import mimetypes
from pickle import UnpicklingError

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from extraction.config import REPO_ROOT, has_live_access
from extraction.extract import extract
from extraction.update import apply_update

from backend import board, chart, confidence, context, evidence, model, nursing, tables, web_search
from backend import ccs_retrieval
from backend.translate import router as translation_router
from backend.patient_view import router as patient_view_router
from backend import pain_checks
from backend.mapping import facts_to_input
from backend.assessment import router as assessment_router
from backend.voice import _origin as voice_origin, router as voice_router
from backend.voice_prediction import predict_snapshot
from backend.voice_schemas import CasePredictionRequest, CasePredictionResponse
from backend.schemas import (BriefResponse, CaseContext, ChartHistory, ClinicalInput, ContextRequest, EvidenceRequest,
                             EvidenceResponse, ExtractRequest, ExtractResponse, Health, PredictResponse, ReviewRequest,
                             ReviewResponse, UpdateRequest, UpdateResponse)

app = FastAPI(title="Dil API", version="0.1.0")
app.include_router(translation_router)
app.include_router(patient_view_router)
app.include_router(pain_checks.router)


@app.on_event("startup")
async def _start_pain_check_scheduler():
    """Sends due text check-ins every 15 s. Off when PAIN_SMS_SENDER=off."""
    import asyncio, os
    if os.environ.get("PAIN_SMS_SENDER", "").lower() != "off":
        asyncio.get_running_loop().create_task(pain_checks.scheduler())
# The frontend is a static file (file:// or any local port), so allow any origin. No cookies are used.
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


def current_model():
    """(artifact, source name), reloaded when the file changes so a new joblib needs no restart."""
    selection = model.selected_model()
    if selection == "unavailable":
        return None, None
    path = model.MOCK_PATH if selection == "mock" else model.model_path()
    if path is None or not path.is_file():
        return None, None
    try:
        stat = path.stat()
        artifact = model.load_selected(path, selection, stat.st_mtime_ns, stat.st_size)
    except (OSError, ValueError, ImportError, EOFError, TypeError, KeyError, UnpicklingError):
        return None, None
    return artifact, path.name if artifact else None


def _cohere(call):
    if not has_live_access():
        raise HTTPException(503, "Cohere is not configured: set COHERE_API_KEY in .env")
    try:
        return call()
    except ValueError as exc:
        raise HTTPException(422, str(exc))
    except Exception as exc:  # API or parsing failure: report it, never invent facts
        raise HTTPException(502, f"External call failed: {type(exc).__name__}: {exc}")


TABLE_FIELDS = ("age", "sex", "comorbidities", "troponin", "ecg", "respiratory_rate")


def _from_records(x: ClinicalInput, mapper_notes: list[str], encounter_id, patient_id):
    """Replace what the note gave with what the patient's records hold, and say where each value came from.

    A model input can come from three places. Later ones are used only when the earlier ones have nothing:
      1. coded encounter tables   backend/tables.py reads demo_data/*.csv by encounter_id (age, sex, comorbidities,
                                  troponin, ECG, respiratory rate, and symptoms listed as admission reasons)
      2. patient record           backend/chart.py reads the FHIR Patient resource by patient_id (sex only)
      3. today's note             backend/mapping.py facts_to_input(), from the facts Cohere extracted (everything else)

    Returns three things for the review screen:
      input    the merged ClinicalInput
      notes    messages for the clinician, in this order:
                 table_notes   written by tables.merge(): which inputs the tables supplied or changed
                 record_notes  written here: the note and the patient record disagree on sex
                 mapper_notes  written by facts_to_input(): what it was unsure of in the note
      sources  {field: source} for inputs from 1 or 2; a field that is not listed came from the note
    """
    sources: dict[str, str] = {}

    # 1. coded encounter tables (no rows for this encounter: x is returned unchanged and table_notes is empty)
    x, table_notes = tables.merge(x, encounter_id)
    if table_notes:
        sources = {field: "coded encounter tables" for field in TABLE_FIELDS}

    # 2. patient record, for sex, when the tables did not have this encounter
    record_notes: list[str] = []
    if patient_id and "sex" not in sources:
        try:
            record_sex = chart.history(patient_id).sex
        except Exception:  # sex then stays as read from the note; the past-records panel reports the failure
            record_sex = None
        if record_sex:
            if x.sex and x.sex != record_sex:
                record_notes.append(f"sex in the note ({x.sex}) differs from the patient record ({record_sex}); the patient record was used")
            x = x.model_copy(update={"sex": record_sex})
            sources["sex"] = "patient record (FHIR Patient.gender)"

    # 3. the mapper wrote its notes before steps 1 and 2: drop the ones a record has now answered
    filled = {"age": x.age, "sex": x.sex, "respiratory rate": x.resp_rate_first}
    mapper_notes = [n for n in mapper_notes
                    if not any(value is not None and n.startswith(f"{label} not found") for label, value in filled.items())]
    if "sex" in sources:
        mapper_notes = [n for n in mapper_notes if not n.startswith("sex was not among the extracted facts")]
    return x, table_notes + record_notes + mapper_notes, sources


@app.get("/health", response_model=Health)
def health():
    artifact, source = current_model()
    return Health(model_status="ready" if artifact else "pending", model_source=source,
                  model_selection=model.selected_model(), model_version=artifact.get("_version") if artifact else None,
                  cohere_configured=has_live_access(), exa_configured=evidence.exa_configured(),
                  chart_source=chart.chart_source())


@app.post("/predict", response_model=PredictResponse)
def predict(body: ClinicalInput):
    artifact, source = current_model()
    return model.predict(body, artifact, source or "")


@app.post("/extract", response_model=ExtractResponse)
def extract_note(body: ExtractRequest):
    result = _cohere(lambda: extract(body.note_text))
    model_input, mapper_notes = facts_to_input(result.facts, body.note_text)  # from today's note
    model_input, notes, sources = _from_records(model_input, mapper_notes, body.encounter_id, body.patient_id)
    return ExtractResponse(extraction=result, model_input=model_input, mapping_notes=notes, input_sources=sources)


@app.post("/update", response_model=UpdateResponse)
def update_facts(body: UpdateRequest):
    result = _cohere(lambda: apply_update(body.facts, body.new_note))
    model_input, mapper_notes = facts_to_input(result.facts)  # from the note facts after the update
    model_input, notes, sources = _from_records(model_input, mapper_notes, body.encounter_id, body.patient_id)
    return UpdateResponse(update=result, model_input=model_input, mapping_notes=notes, input_sources=sources)


@app.post("/evidence/search", response_model=EvidenceResponse)
def evidence_search(body: EvidenceRequest):
    """Excerpts from the closed CCS collection. Passages that cannot apply to these findings are removed in code,
    and anything below the relevance floor is not returned, so the list can be empty."""
    probability = None
    if body.model_input is not None:
        score = predict(body.model_input)
        if score.model and score.model.kind == "approved":
            probability = score.probability
    query = ccs_retrieval.build_query(body.question, body.model_input, body.facts, probability)
    return _cohere(lambda: ccs_retrieval.retrieve(query, body.top_n, model_input=body.model_input, facts=body.facts))


@app.post("/evidence/web", response_model=web_search.WebSearchResponse)
def evidence_web(body: web_search.WebSearchRequest):
    """On request only: search allow-listed sites for a question the CCS collection did not answer. The question is
    scrubbed of names, dates and identifiers before it leaves; results are marked external and not reviewed."""
    try:
        return web_search.search_web(body)
    except web_search.WebSearchError as e:
        raise HTTPException(e.http_status, detail={"code": e.code, "message": e.message}) from e


@app.post("/review/draft", response_model=ReviewResponse)
def review_draft(body: ReviewRequest):
    """Cohere drafts review items from the whole case context and the given CCS passages. Each item must quote its
    passage word for word; items that fail the quote, citation or wording checks are dropped and listed."""
    if body.model_input is None:
        raise HTTPException(422, "Review drafts need the confirmed model input.")
    known = {p["id"]: p for p in ccs_retrieval.catalog()}
    passages = []
    for submitted in body.passages:
        row = known.get(submitted.id)
        if row is None or submitted.text != row["text"] or submitted.url != row["url"]:
            raise HTTPException(422, "Review drafts require passages retrieved from the CCS collection.")
        passages.append(submitted.model_copy(update=row))
    artifact, source = current_model()
    ctx = context.build(body.model_input, body.facts, body.patient_id, artifact, source or "")
    if not passages:
        return evidence.draft_from_context(ctx, passages, model_input=body.model_input)
    return _cohere(lambda: evidence.draft_from_context(ctx, passages, model_input=body.model_input))


@app.get("/chart/history", response_model=ChartHistory)
def chart_history(patient_id: str):
    """Past records for a patient, fetched as FHIR resources through the chart MCP server. Display and context only."""
    return chart.history(patient_id)


def _build_context(body: ContextRequest) -> CaseContext:
    artifact, source = current_model()
    return context.build(body.model_input, body.facts, body.patient_id, artifact, source or "")


@app.post("/context", response_model=CaseContext)
def case_context(body: ContextRequest):
    """Today's note facts, the model's output and inputs, and chart history in one id-tagged package. No Cohere call."""
    return _build_context(body)


@app.post("/context/brief", response_model=BriefResponse)
def context_brief(body: ContextRequest):
    """Cohere drafts a cited handover brief from the context package; uncited or unsupported sentences are dropped."""
    ctx = _build_context(body)
    return _cohere(lambda: context.draft_brief(ctx))


@app.post("/confidence/rate", response_model=confidence.RateResponse)
def confidence_rate(body: confidence.RateRequest):
    """Cohere rates 0-100 how sure it is each drafted statement is correct. Not calibrated; never a risk of disease."""
    return _cohere(lambda: confidence.rate(body))


@app.post("/nursing/sbar", response_model=nursing.SbarResponse, tags=["nursing"])
def nursing_sbar(body: nursing.SbarRequest):
    """Cohere drafts the SBAR assessment and recommendation from cited chart items; uncited lines are dropped."""
    return _cohere(lambda: nursing.draft_sbar(body))


@app.post("/board/handoff", response_model=board.HandoffResponse, tags=["board"])
def board_handoff(body: board.BoardRequest):
    """Cohere drafts a cited shift handoff for the whole ED board; uncited or ungrounded points are dropped."""
    return _cohere(lambda: board.handoff(body))


@app.post("/board/ask", response_model=board.AskResponse, tags=["board"])
def board_ask(body: board.AskRequest):
    """A fast Cohere model answers a question about the board by calling filter and lookup tools over it."""
    return _cohere(lambda: board.ask(body))


@app.post("/board/watch", response_model=board.ChangeResponse, tags=["board"])
def board_watch(body: board.BoardPatient):
    """Runs when a new result reaches the board: a cited one-line explanation and, if needed, a status proposal."""
    return _cohere(lambda: board.watch(body))


@app.post("/voice/predict", response_model=CasePredictionResponse, tags=["voice"])
def voice_prediction(body: CasePredictionRequest, request: Request) -> CasePredictionResponse:
    voice_origin(request, body.analysis_run_id)
    try:
        artifact, source = current_model()
    except (EOFError, ImportError, KeyError, OSError, TypeError, ValueError):
        return CasePredictionResponse(case_id=body.case_id, case_revision=body.case_revision,
                                      analysis_run_id=body.analysis_run_id, status="error",
                                      error="The model artifact could not be loaded.")
    return predict_snapshot(body, artifact, source)


# Last, so the API routes above win. Serves frontend/index.html at "/".
app.include_router(voice_router)
app.include_router(assessment_router)
# Windows may register .mjs as plain text, which browsers reject for module imports.
mimetypes.add_type("text/javascript", ".mjs")
app.mount("/", StaticFiles(directory=REPO_ROOT / "frontend", html=True), name="frontend")
