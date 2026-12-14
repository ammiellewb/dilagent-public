"""Patient view: what a patient sees on their phone after scanning the QR code at the bedside.

The clinician app shares a plain-language brief (first name, bed, which tests are done or pending, what happens next).
The patient reads it in their language and answers a five-question survey, by tapping or in their own words. Survey
answers come back to the clinician app, where symptom answers that match model inputs are shown as suggestions a
clinician must approve. The patient never sees a risk estimate.

Storage is in memory only: a restart clears everything. Links use an unguessable token and expire after 12 hours.
Fictional demo patients only.
"""

from __future__ import annotations

import json
import secrets
import socket
import time
from typing import Literal, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from extraction.config import MODEL, get_client, has_live_access, response_text
from extraction.extract import _inline_schema

router = APIRouter(prefix="/patient-view", tags=["patient view"])

TTL_SECONDS = 12 * 3600
MAX_LINKS = 200
LANGUAGES = {"en": "English", "fr": "French", "es": "Spanish", "hi": "Hindi", "pa": "Punjabi", "gu": "Gujarati"}
SYMPTOMS = ("chest_pain", "spreading_pain", "breathless", "sweating", "nausea", "dizzy", "cough_or_fever", "tired")
# Survey answers that are also inputs of the risk model (the clinician approves before they are used).
MODEL_SYMPTOMS = {"chest_pain": "chest_discomfort", "spreading_pain": "radiation", "sweating": "sweating", "cough_or_fever": "cough_or_fever"}

_links: dict[str, dict] = {}
_translations: dict[tuple[str, str], str] = {}


# ----- what the clinician app shares -----

class TestItem(BaseModel):
    key: Literal["troponin", "troponin_repeat", "ecg", "other"]
    name: str = Field(max_length=80)
    status: Literal["done", "pending", "due", "not_ordered"]
    when: str = Field("", max_length=60, description="plain words, e.g. 'at 10:40' or 'in about 40 minutes'")


class TroponinResult(BaseModel):
    hours: float = Field(ge=0, le=6, description="hours after arrival the sample was taken")
    value: float = Field(ge=0, le=100000)


class Brief(BaseModel):
    patient_id: str = Field(max_length=60)
    first_name: str = Field(max_length=40)
    bed: str = Field("", max_length=40)
    arrived_at: float = Field(description="epoch milliseconds")
    tests: list[TestItem] = Field(default_factory=list, max_length=12)
    next_steps: list[str] = Field(default_factory=list, max_length=6)
    care_team_note: str = Field("", max_length=400)
    # Results the patient may look at, only from a confirmed chart. Never a risk estimate.
    results_confirmed: bool = False
    troponins: list[TroponinResult] = Field(default_factory=list, max_length=8)
    ecg_documented: bool = False
    # Conditions recorded in the chart, used to say which general risk factors apply. Labels as charted.
    conditions: list[str] = Field(default_factory=list, max_length=12)
    sex: Optional[Literal["M", "F"]] = None


class ShareRequest(Brief):
    token: Optional[str] = Field(None, max_length=40, description="update an existing link instead of creating one")


class ShareResponse(BaseModel):
    token: str
    path: str
    lan_origin: Optional[str] = None
    expires_at: float


# ----- what the patient sends back -----

class SurveyAnswers(BaseModel):
    feeling: Optional[Literal["better", "same", "worse"]] = None
    symptoms: list[Literal["chest_pain", "spreading_pain", "breathless", "sweating", "nausea", "dizzy", "cough_or_fever", "tired", "none"]] = []
    pain_score: Optional[int] = Field(None, ge=0, le=10)
    health_today: Optional[int] = Field(None, ge=0, le=100)
    note: str = Field("", max_length=1000)


class Submission(SurveyAnswers):
    language: Literal["en", "fr", "es", "hi", "pa", "gu"] = "en"
    said: str = Field("", max_length=2000, description="what the patient said or typed, if they answered in their own words")


class StoredSubmission(Submission):
    id: str
    at: float
    note_en: str = ""
    said_en: str = ""
    model_inputs: dict[str, bool] = {}
    flags: list[str] = []


class InterpretRequest(BaseModel):
    text: str = Field(min_length=1, max_length=2000)
    language: Literal["en", "fr", "es", "hi", "pa", "gu"] = "en"


class _Reading(BaseModel):
    feeling: Literal["better", "same", "worse", "not_said"]
    symptoms_present: list[Literal["chest_pain", "spreading_pain", "breathless", "sweating", "nausea", "dizzy", "cough_or_fever", "tired"]]
    symptoms_denied: list[Literal["chest_pain", "spreading_pain", "breathless", "sweating", "nausea", "dizzy", "cough_or_fever", "tired"]]
    pain_score: int = Field(description="0-10 if the patient gave a number, else -1")
    health_today: int = Field(description="0-100 if the patient gave a number, else -1")
    other: str = Field(description="anything else they said, in English, one short sentence, or empty")


class InterpretResponse(BaseModel):
    answers: SurveyAnswers
    denied: list[str] = []
    english: str = ""


# ----- helpers -----

def _now() -> float:
    return time.time()


def _prune() -> None:
    now = _now()
    for t in [t for t, v in _links.items() if v["expires_at"] < now]:
        del _links[t]
    while len(_links) > MAX_LINKS:
        del _links[min(_links, key=lambda t: _links[t]["created"])]


def _get(token: str) -> dict:
    _prune()
    link = _links.get(token)
    if not link:
        raise HTTPException(404, "This link has expired. Ask your nurse for a new QR code.")
    return link


def lan_origin(port: int = 8000) -> Optional[str]:
    """Best guess at this laptop's address on the local network, for the QR code. No packets are sent."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("10.255.255.255", 1))
            ip = s.getsockname()[0]
        return None if ip.startswith("127.") else f"http://{ip}:{port}"
    except OSError:
        return None


def flags_for(a: SurveyAnswers) -> list[str]:
    """Things a nurse should see at a glance. Plain statements, no interpretation."""
    out = []
    if a.feeling == "worse":
        out.append("Feels worse than on arrival")
    if "chest_pain" in a.symptoms:
        out.append("Chest pain now" + (f" ({a.pain_score}/10)" if a.pain_score is not None else ""))
    if "breathless" in a.symptoms:
        out.append("Trouble breathing")
    if "dizzy" in a.symptoms:
        out.append("Dizzy or faint")
    return out


def model_inputs_for(a: SurveyAnswers) -> dict[str, bool]:
    """Only answered questions produce an input: ticking 'none' says all four are absent."""
    if not a.symptoms:
        return {}
    present = set(a.symptoms) - {"none"}
    return {model_key: survey_key in present for survey_key, model_key in MODEL_SYMPTOMS.items()}


def translate_many(texts: list[str], lang: str, client=None) -> list[str]:
    """Translate UI strings with Command A Plus; cached per (language, text). English passes through."""
    if lang == "en":
        return texts
    todo = [t for t in dict.fromkeys(texts) if t and (lang, t) not in _translations]
    if todo:
        client = client or get_client()
        resp = client.chat(model=MODEL, temperature=0, messages=[
            {"role": "system", "content": f"Translate each string in the JSON array into {LANGUAGES[lang]} for a patient in a hospital "
             "emergency department. Plain, warm, simple words. Keep numbers, times, names and the order. Return only a JSON array "
             "of strings, same length."},
            {"role": "user", "content": json.dumps(todo, ensure_ascii=False)},
        ])
        try:
            out = json.loads(response_text(resp).strip().removeprefix("```json").removeprefix("```").removesuffix("```").strip())
        except json.JSONDecodeError:
            out = []
        if not isinstance(out, list) or len(out) != len(todo):
            raise HTTPException(502, "Translation unavailable right now.")
        for src, dst in zip(todo, out):
            _translations[(lang, src)] = str(dst)
    return [_translations.get((lang, t), t) if t else t for t in texts]


def interpret(text: str, language: str, client=None) -> InterpretResponse:
    """Turn what the patient said into survey answers. Only what they actually said; denials are kept apart."""
    client = client or get_client()
    resp = client.chat(
        model=MODEL, temperature=0,
        messages=[{"role": "system", "content":
                   "A patient in an emergency department described how they feel, in their own words (any language). Fill in the "
                   "survey fields from ONLY what they said. Put symptoms they say they have in symptoms_present and symptoms they "
                   "say they do not have in symptoms_denied; leave out anything not mentioned. 'chest_pain' includes pressure or "
                   "tightness in the chest; 'spreading_pain' is pain moving to the arm, jaw, neck, back or shoulder. Use -1 for "
                   "numbers they did not give and 'not_said' for feeling if they did not compare with arrival. Do not diagnose."},
                  {"role": "user", "content": text}],
        response_format={"type": "json_object", "json_schema": _inline_schema(_Reading)},
    )
    r = _Reading.model_validate(json.loads(response_text(resp)))
    present = [s for s in dict.fromkeys(r.symptoms_present) if s not in r.symptoms_denied]
    answers = SurveyAnswers(
        feeling=None if r.feeling == "not_said" else r.feeling,
        symptoms=present,
        pain_score=r.pain_score if 0 <= r.pain_score <= 10 else None,
        health_today=r.health_today if 0 <= r.health_today <= 100 else None,
        note=r.other.strip()[:1000],
    )
    return InterpretResponse(answers=answers, denied=list(dict.fromkeys(r.symptoms_denied)), english=r.other.strip())


# ----- routes -----

@router.post("/share", response_model=ShareResponse)
def share(req: ShareRequest):
    _prune()
    brief = Brief.model_validate(req.model_dump(exclude={"token"}))
    # One link per patient: the physician workspace, the patient view and the nurse view all converge on it.
    existing = next((t for t, v in _links.items() if v["brief"].patient_id == brief.patient_id), None)
    token = req.token if req.token and req.token in _links and _links[req.token]["brief"].patient_id == brief.patient_id else existing or secrets.token_urlsafe(9)
    link = _links.setdefault(token, {"created": _now(), "submissions": []})
    link.update(brief=brief, expires_at=_now() + TTL_SECONDS)
    return ShareResponse(token=token, path=f"/patient.html?t={token}", lan_origin=lan_origin(), expires_at=link["expires_at"])


class PatientLink(BaseModel):
    token: str
    path: str
    lan_origin: Optional[str] = None
    submissions: list[StoredSubmission]


class PatientLinkSummary(PatientLink):
    patient_id: str


@router.get("/links", response_model=list[PatientLinkSummary])
def links():
    """Every open link with its answers: the physician workspace polls this once instead of once per patient."""
    _prune()
    origin = lan_origin()
    return [PatientLinkSummary(patient_id=v["brief"].patient_id, token=t, path=f"/patient.html?t={t}", lan_origin=origin, submissions=v["submissions"])
            for t, v in _links.items()]


@router.get("/by-patient/{patient_id}", response_model=PatientLink)
def by_patient(patient_id: str):
    """For the patient and nurse views, which know the encounter but not the token."""
    _prune()
    token = next((t for t, v in _links.items() if v["brief"].patient_id == patient_id), None)
    if not token:
        raise HTTPException(404, "No patient link for this encounter yet.")
    return PatientLink(token=token, path=f"/patient.html?t={token}", lan_origin=lan_origin(), submissions=_links[token]["submissions"])


@router.get("/{token}")
def brief(token: str, lang: str = "en"):
    link = _get(token)
    b: Brief = link["brief"]
    out = b.model_dump()
    out["last_submission_at"] = link["submissions"][-1].at if link["submissions"] else None
    if lang not in LANGUAGES:
        raise HTTPException(422, "Unsupported language.")
    out["language"] = lang
    return out


class TranslateRequest(BaseModel):
    lang: Literal["en", "fr", "es", "hi", "pa", "gu"]
    texts: list[str] = Field(max_length=200)


@router.post("/{token}/translate")
def translate(token: str, req: TranslateRequest):
    _get(token)
    if req.lang != "en" and not has_live_access():
        raise HTTPException(503, "Translation needs a Cohere API key on the local server.")
    texts = [t[:600] for t in req.texts]
    try:
        return {"lang": req.lang, "texts": translate_many(texts, req.lang)}
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(502, "Translation unavailable right now.") from None


@router.post("/{token}/interpret", response_model=InterpretResponse)
def interpret_route(token: str, req: InterpretRequest):
    _get(token)
    if not has_live_access():
        raise HTTPException(503, "Reading free-text answers needs a Cohere API key on the local server.")
    try:
        return interpret(req.text, req.language)
    except Exception:
        raise HTTPException(502, "Couldn't read that right now. Please use the buttons instead.") from None


@router.post("/{token}/survey", response_model=StoredSubmission)
def submit(token: str, sub: Submission):
    link = _get(token)
    if len(link["submissions"]) >= 50:
        raise HTTPException(429, "Too many answers on this link. Ask your nurse for a new QR code.")
    stored = StoredSubmission(**sub.model_dump(), id=secrets.token_hex(4), at=_now() * 1000)
    if "none" in stored.symptoms:
        stored.symptoms = ["none"]
    stored.model_inputs = model_inputs_for(stored)
    stored.flags = flags_for(stored)
    if sub.language != "en" and (sub.note or sub.said) and has_live_access():
        try:
            stored.note_en, stored.said_en = _to_english([sub.note, sub.said], sub.language)
        except Exception:
            pass
    else:
        stored.note_en, stored.said_en = sub.note, sub.said
    link["submissions"].append(stored)
    return stored


def _to_english(texts: list[str], lang: str, client=None) -> list[str]:
    client = client or get_client()
    resp = client.chat(model=MODEL, temperature=0, messages=[
        {"role": "system", "content": f"Translate each string in the JSON array from {LANGUAGES[lang]} into English, faithfully, "
         "keeping negations and numbers. Return only a JSON array of strings, same length."},
        {"role": "user", "content": json.dumps(texts, ensure_ascii=False)}])
    out = json.loads(response_text(resp).strip().removeprefix("```json").removeprefix("```").removesuffix("```").strip())
    return [str(x) for x in out][:len(texts)] if isinstance(out, list) and len(out) == len(texts) else texts


@router.get("/{token}/survey", response_model=list[StoredSubmission])
def submissions(token: str):
    return _get(token)["submissions"]
