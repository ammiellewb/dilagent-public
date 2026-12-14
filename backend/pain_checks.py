"""Pain check-ins and survey reminders by text message.

A nurse turns this on for a patient. Every N minutes (30 by default) the patient gets a text asking them to rate their
chest pain 1-5. Ratings go to the nurse view and the physician board, with a flag when pain is severe,
rises sharply, or a check-in goes unanswered. When a pain check-in goes unanswered or two survey reminders are missed,
the nurse view suggests calling the patient; the nurse starts the call (on a Mac it opens through the iPhone, and macOS
asks for a click on Call), since texts sent back can't be read here. Separately, the nurse can turn on reminders that text the patient a link
to the bedside survey (the patient view) every couple of hours, skipped when they've answered recently.

Sending: on a Mac the texts go out through the Messages app (the SMS account forwarded from the user's iPhone, else
iMessage; PAIN_SMS_SERVICE=imessage tries iMessage first, which avoids carriers filtering texts with links). Elsewhere, or with PAIN_SMS_SENDER=log, texts are only recorded, so the flow can be tested without a phone.
Phone numbers live in memory only and are masked in every response. Fictional demo patients only.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import time
from typing import Literal, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from backend import patient_view
from backend.patient_view import lan_origin
from extraction.config import MODEL, get_client, has_live_access, response_text
from extraction.extract import _inline_schema

router = APIRouter(tags=["pain check-ins"])

CODE_TTL_SECONDS = 3 * 3600
NO_REPLY_MINUTES = 20
SCALE = 5          # check-ins ask for 1 (none or mild) to 5 (worst pain)
SEVERE = 4
RISE = 2

_monitors: dict[str, dict] = {}
_codes: dict[str, dict] = {}
_outbox: list[dict] = []          # every text attempted, for the log sender and for tests


# ----- sending -----

APPLESCRIPT = '''on run argv
  set msg to item 1 of argv
  set num to item 2 of argv
  set wantIMessage to ((count of argv) > 2 and item 3 of argv is "imessage")
  tell application "Messages"
    set order to {SMS, iMessage}
    if wantIMessage then set order to {iMessage, SMS}
    set target to missing value
    repeat with kind in order
      repeat with i from 1 to count of accounts
        try
          if target is missing value and service type of account i is (contents of kind) and enabled of account i then set target to account i
        end try
      end repeat
    end repeat
    if target is missing value then error "No enabled SMS or iMessage account in Messages."
    send msg to participant num of target
  end tell
end run'''


def sender_kind() -> str:
    kind = os.environ.get("PAIN_SMS_SENDER", "").lower()
    if kind in {"messages", "log"}:
        return kind
    return "messages" if sys.platform == "darwin" and shutil.which("osascript") else "log"


def send_text(phone: str, body: str) -> tuple[bool, str]:
    """Returns (sent, detail). Never raises."""
    entry = {"to": phone, "body": body, "at": time.time() * 1000, "via": sender_kind()}
    _outbox.append(entry)
    del _outbox[:-200]
    if entry["via"] == "log":
        entry["ok"] = True
        # Preserve the original text in the outbox even on Windows consoles with a legacy code page.
        encoding = getattr(sys.stdout, "encoding", None) or "utf-8"
        log_line = f"[pain check-in -> ***-***-{phone[-4:]}] {body}"
        print(log_line.encode(encoding, errors="backslashreplace").decode(encoding), flush=True)
        return True, "recorded (no phone sender on this computer)"
    try:
        service = "imessage" if os.environ.get("PAIN_SMS_SERVICE", "").lower() == "imessage" else "sms"
        r = subprocess.run(["osascript", "-e", APPLESCRIPT, body, phone, service], capture_output=True, text=True, timeout=30)
        entry["ok"] = r.returncode == 0
        return (True, "sent with Messages") if r.returncode == 0 else (False, (r.stderr or r.stdout).strip()[:200] or "Messages refused the text")
    except Exception as e:      # Messages missing, timeout, permission prompt not answered
        entry["ok"] = False
        return False, str(e)[:200]


def start_call(phone: str) -> tuple[bool, str]:
    """Opens a phone call to the patient. On a Mac this goes through the paired iPhone, and macOS shows a Call button
    the nurse has to click; it never dials by itself. Never raises."""
    _outbox.append({"to": phone, "body": "(phone call)", "at": time.time() * 1000, "via": sender_kind()})
    if sender_kind() == "log":
        print(f"[pain check-in → {mask(phone)}] (phone call requested)", flush=True)
        return True, "recorded (no phone on this computer)"
    try:
        r = subprocess.run(["open", f"tel://{phone}"], capture_output=True, text=True, timeout=15)
        return (True, "call opened") if r.returncode == 0 else (False, (r.stderr or "macOS couldn't start the call").strip()[:200])
    except Exception as e:
        return False, str(e)[:200]


# ----- model -----

def normalise_phone(raw: str) -> str:
    digits = re.sub(r"\D", "", raw or "")
    if len(digits) == 10:
        digits = "1" + digits
    if not (len(digits) == 11 and digits.startswith("1")) and not (raw.strip().startswith("+") and 8 <= len(digits) <= 15):
        raise ValueError("Enter a 10-digit phone number, e.g. 416 555 0123.")
    return "+" + digits


def mask(phone: str) -> str:
    return "•••-•••-" + phone[-4:]


class StartRequest(BaseModel):
    phone: str = Field("", max_length=30)        # blank: reuse the number on file
    interval_min: int = Field(30, ge=1, le=240)
    first_name: str = Field("", max_length=40)
    bed: str = Field("", max_length=40)
    send_now: bool = True


VOICE_SIGNS = {"breathless": "trouble breathing", "spreading": "pain spreading to arm, jaw, neck or back",
               "sweating": "sweating", "faint": "dizzy or faint", "nausea": "feeling sick", "worse": "says it's getting worse"}
URGENT_SIGNS = {"breathless", "spreading", "faint", "worse"}


class Rating(BaseModel):
    at: float
    score: Optional[int] = None          # None: a note sent without a rating
    note: str = ""
    via: Literal["link", "voice"] = "link"
    said: str = ""
    signs: list[str] = []


class TextAttempt(BaseModel):
    at: float
    kind: Literal["pain", "survey"]
    body: str
    outcome: Literal["recorded", "submitted", "failed"]


class Status(BaseModel):
    patient_id: str
    active: bool
    phone: str
    interval_min: int
    next_at: Optional[float] = None
    last_sent_at: Optional[float] = None
    last_send_error: str = ""
    ratings: list[Rating] = []
    flags: list[str] = []
    sender: str
    survey_on: bool = False
    survey_every_min: int = 120
    survey_next_at: Optional[float] = None
    survey_last_sent_at: Optional[float] = None
    survey_error: str = ""
    call_suggested: bool = False
    calls: list[float] = []
    call_error: str = ""


class MonitorStatus(Status):
    messages: list[TextAttempt] = Field(default_factory=list)


def _hm(ms: float) -> str:
    return time.strftime('%I:%M %p', time.localtime(ms / 1000)).lstrip('0')


def missed(m: dict, now_ms: Optional[float] = None) -> tuple[list[float], list[float]]:
    """Pain texts and survey reminders sent since the last answer that went unanswered for NO_REPLY_MINUTES."""
    now_ms = now_ms or time.time() * 1000
    old = lambda t: now_ms - t > NO_REPLY_MINUTES * 60000
    last_rating = m["ratings"][-1]["at"] if m["ratings"] else 0          # a note counts as a reply
    pain = [t for t in m["pain_sent"] if t > last_rating and old(t)]
    found = _survey_link(m["patient_id"])
    last_answer = found[1] if found else 0
    surveys = [t for t in m["survey_sent"] if t > last_answer and old(t)]
    return pain, surveys


def flags_for(m: dict, now_ms: Optional[float] = None) -> list[str]:
    now_ms = now_ms or time.time() * 1000
    out = []
    r = m["ratings"]
    if r and set(r[-1].get("signs", [])) & URGENT_SIGNS:
        how = "Said by voice" if r[-1].get("via") == "voice" else "In their note"
        out.append(f"{how}: " + ", ".join(VOICE_SIGNS[k] for k in r[-1]["signs"] if k in URGENT_SIGNS))
    r = [x for x in r if x.get("score") is not None]           # trends and missed check-ins use rated answers only
    if r:
        last, by = r[-1]["score"], "by voice" if r[-1].get("via") == "voice" else "by text"
        if last >= SEVERE:
            out.append(f"Severe chest pain {by} ({last}/5)")
        elif len(r) > 1 and last - r[-2]["score"] >= RISE:
            out.append(f"Pain up {last - r[-2]['score']} points {by} ({r[-2]['score']} → {last})")
    pain, surveys = missed(m, now_ms)
    if pain and (m["active"] or len(pain) > 1):
        out.append(f"No reply to the {_hm(pain[-1])} text check-in" if len(pain) == 1 else f"No reply to {len(pain)} text check-ins since {_hm(pain[0])}")
    if len(surveys) >= 2:
        out.append(f"Missed {len(surveys)} survey reminders since {_hm(surveys[0])}")
    return out


def call_suggested(m: dict, now_ms: Optional[float] = None) -> bool:
    pain, surveys = missed(m, now_ms)
    called_after = max([0.0, *(pain + surveys)])
    if m["calls"] and m["calls"][-1] > called_after:
        return False                         # already called since the last missed check-in
    return bool(pain and (m["active"] or len(pain) > 1)) or len(surveys) >= 2


def status(m: dict) -> MonitorStatus:
    return MonitorStatus(patient_id=m["patient_id"], active=m["active"], phone=mask(m["phone"]), interval_min=m["interval_min"],
                  next_at=m["next_at"] if m["active"] else None, last_sent_at=m["last_sent_at"], last_send_error=m["last_send_error"],
                  ratings=[Rating(**r) for r in m["ratings"]], flags=flags_for(m), sender=sender_kind(), messages=list(m["messages"]),
                  survey_on=m["survey_on"], survey_every_min=m["survey_every_min"], survey_next_at=m["survey_next_at"] if m["survey_on"] else None,
                  survey_last_sent_at=m["survey_last_sent_at"], survey_error=m["survey_error"],
                  call_suggested=call_suggested(m), calls=m["calls"], call_error=m["call_error"])


def base_url() -> str:
    return (os.environ.get("PUBLIC_BASE_URL") or lan_origin() or "http://localhost:8000").rstrip("/")


def rating_url(code: str) -> str:
    return f"{base_url()}/pain.html?c={code}"


def _survey_link(patient_id: str) -> Optional[tuple[str, float]]:
    """(token, last answer ms) for the patient's open survey link, if there is one."""
    patient_view._prune()
    for token, v in patient_view._links.items():
        if v["brief"].patient_id == patient_id:
            subs = v["submissions"]
            return token, (subs[-1].at if subs else 0.0)
    return None


def send_monitor_text(m: dict, kind: str, body: str, url: str, at: float) -> tuple[bool, str]:
    sender = sender_kind()
    ok, detail = send_text(m["phone"], body)
    outcome = ("recorded" if sender == "log" else "submitted") if ok else "failed"
    m["messages"].append(TextAttempt(at=at, kind=kind, body=body.replace(url, "[private visit link]"), outcome=outcome))
    del m["messages"][:-100]
    return ok, detail


def send_survey_reminder(m: dict, force: bool = False, now_ms: Optional[float] = None) -> None:
    now = now_ms or time.time() * 1000
    m["survey_next_at"] = now + m["survey_every_min"] * 60000
    found = _survey_link(m["patient_id"])
    if not found:
        m["survey_error"] = "No patient view is open for this patient yet."
        return
    token, last_answer = found
    if not force and last_answer and now - last_answer < m["survey_every_min"] * 60000:
        m["survey_error"] = ""          # answered recently, so this reminder is skipped
        return
    hi = f"Hi {m['first_name']}" if m["first_name"] else "Hi"
    url = f"{base_url()}/patient.html?t={token}"
    body = (f"Dil-agent · {hi}, your care team would like to know how you're feeling. It takes about a minute: "
            f"{url}\nIf you feel worse, press your call bell now.")
    ok, detail = send_monitor_text(m, "survey", body, url, now)
    m["survey_last_sent_at"] = now if ok else m["survey_last_sent_at"]
    if ok:
        m["survey_sent"] = [*m["survey_sent"], now][-50:]
    m["survey_error"] = "" if ok else detail


def send_check(m: dict) -> None:
    code = secrets.token_urlsafe(6)
    _codes[code] = {"patient_id": m["patient_id"], "expires": time.time() + CODE_TTL_SECONDS}
    hi = f"Hi {m['first_name']}, h" if m["first_name"] else "H"
    url = rating_url(code)
    body = (f"Dil-agent · {hi}ow is your chest pain right now? Text back a number 1-5 (1 = none or mild, 5 = worst), or tap: {url}\n"
            "If it's severe or getting worse, press your call bell now.")
    now = time.time() * 1000
    ok, detail = send_monitor_text(m, "pain", body, url, now)
    m["last_sent_at"] = now if ok else m["last_sent_at"]
    m["last_send_error"] = "" if ok else detail
    m["next_at"] = now + m["interval_min"] * 60000
    if ok:
        m["pain_sent"] = [*m["pain_sent"], now][-50:]


def tick(now_ms: Optional[float] = None) -> int:
    """Send every check-in that is due. Returns how many were sent."""
    now_ms = now_ms or time.time() * 1000
    for c in [c for c, v in _codes.items() if v["expires"] < time.time()]:
        del _codes[c]
    due = [m for m in _monitors.values() if m["active"] and m["next_at"] and m["next_at"] <= now_ms]
    for m in due:
        send_check(m)
    reminders = [m for m in _monitors.values() if m["survey_on"] and m["survey_next_at"] and m["survey_next_at"] <= now_ms]
    for m in reminders:
        send_survey_reminder(m, now_ms=now_ms)
    return len(due) + len(reminders)


async def scheduler() -> None:
    while True:
        try:
            await asyncio.to_thread(tick)
        except Exception:
            pass
        await asyncio.sleep(15)


# ----- routes -----

def _monitor(patient_id: str, phone: str, first_name: str, bed: str) -> dict:
    m = _monitors.get(patient_id) or {"patient_id": patient_id, "ratings": [], "last_sent_at": None, "last_send_error": "", "next_at": None,
                                      "active": False, "interval_min": 30, "survey_on": False, "survey_every_min": 120,
                                      "survey_next_at": None, "survey_last_sent_at": None, "survey_error": "",
                                      "pain_sent": [], "survey_sent": [], "messages": [], "calls": [], "call_error": ""}
    m.update(phone=phone, first_name=first_name.strip(), bed=bed.strip())
    _monitors[patient_id] = m
    return m


@router.get("/pain-checks", response_model=list[Status])
def all_status():
    return [status(m) for m in _monitors.values()]


@router.get("/pain-checks/{patient_id}", response_model=Optional[MonitorStatus])
def encounter_status(patient_id: str):
    monitor = _monitors.get(patient_id)
    return status(monitor) if monitor else None


@router.post("/pain-checks/{patient_id}", response_model=MonitorStatus)
def start(patient_id: str, req: StartRequest):
    existing = _monitors.get(patient_id)
    if existing and not req.phone.strip():
        phone = existing["phone"]                 # keep the number already on file
    else:
        try:
            phone = normalise_phone(req.phone)
        except ValueError as e:
            raise HTTPException(422, str(e)) from None
    m = _monitor(patient_id, phone, req.first_name or (existing or {}).get("first_name", ""), req.bed or (existing or {}).get("bed", ""))
    m.update(interval_min=req.interval_min, active=True)
    if req.send_now:
        send_check(m)
    else:
        m["next_at"] = time.time() * 1000 + req.interval_min * 60000
    return status(m)


@router.post("/pain-checks/{patient_id}/stop", response_model=MonitorStatus)
def stop(patient_id: str):
    m = _monitors.get(patient_id)
    if not m:
        raise HTTPException(404, "Text check-ins are not set up for this patient.")
    m["active"] = False
    return status(m)


@router.post("/pain-checks/{patient_id}/send-now", response_model=MonitorStatus)
def send_now(patient_id: str):
    m = _monitors.get(patient_id)
    if not m or not m["active"]:
        raise HTTPException(409, "Turn text check-ins on first.")
    send_check(m)
    return status(m)


class SurveyReminderRequest(BaseModel):
    on: bool
    phone: str = Field("", max_length=30)       # needed only when no number is on file yet
    every_min: int = Field(120, ge=1, le=720)
    first_name: str = Field("", max_length=40)
    bed: str = Field("", max_length=40)
    send_now: bool = True


@router.post("/pain-checks/{patient_id}/survey", response_model=MonitorStatus)
def survey_reminders(patient_id: str, req: SurveyReminderRequest):
    m = _monitors.get(patient_id)
    if req.phone.strip() or not m:
        try:
            phone = normalise_phone(req.phone)
        except ValueError as e:
            raise HTTPException(422, str(e)) from None
        m = _monitor(patient_id, phone, req.first_name or (m or {}).get("first_name", ""), req.bed or (m or {}).get("bed", ""))
    m.update(survey_on=req.on, survey_every_min=req.every_min, survey_error="")
    if req.on:
        if req.send_now:
            send_survey_reminder(m, force=True)
        else:
            m["survey_next_at"] = time.time() * 1000 + req.every_min * 60000
    return status(m)


@router.post("/pain-checks/{patient_id}/call", response_model=MonitorStatus)
def call(patient_id: str):
    m = _monitors.get(patient_id)
    if not m:
        raise HTTPException(404, "No phone number is on file for this patient.")
    ok, detail = start_call(m["phone"])
    m["call_error"] = "" if ok else detail
    if ok:
        m["calls"] = [*m["calls"], time.time() * 1000][-20:]
    return status(m)


class RatingIn(BaseModel):
    score: Optional[int] = Field(None, ge=1, le=SCALE)
    note: str = Field("", max_length=500)
    via: Literal["link", "voice"] = "link"
    said: str = Field("", max_length=1000)
    signs: list[Literal["breathless", "spreading", "sweating", "faint", "nausea", "worse"]] = Field(default_factory=list, max_length=6)


class _NoteReading(BaseModel):
    signs: list[Literal["breathless", "spreading", "sweating", "faint", "nausea", "worse"]]


def note_signs(text: str, client=None) -> list[str]:
    """Warning signs the patient mentions in a free-text note (only what they say they have now)."""
    client = client or get_client()
    resp = client.chat(
        model=MODEL, temperature=0,
        messages=[{"role": "system", "content":
                   "A patient in an emergency department wrote a short note to their nurse. List only warning signs they say they "
                   "have now: breathless (trouble breathing), spreading (pain moving to arm, jaw, neck, back or shoulder), sweating, "
                   "faint (dizzy or faint), nausea, worse (pain getting worse). Leave out anything denied or not mentioned."},
                  {"role": "user", "content": text}],
        response_format={"type": "json_object", "json_schema": _inline_schema(_NoteReading)},
    )
    return list(dict.fromkeys(_NoteReading.model_validate(json.loads(response_text(resp))).signs))


class _VoiceReading(BaseModel):
    score: int = Field(description="1-5 only if the patient said a number from 1 to 5, or 1 if they said they have no pain; otherwise -1")
    signs: list[Literal["breathless", "spreading", "sweating", "faint", "nausea", "worse"]]


class VoiceIn(BaseModel):
    text: str = Field(min_length=1, max_length=1000)


class VoiceOut(BaseModel):
    score: Optional[int] = None
    signs: list[str] = []
    urgent: bool = False


def read_voice(text: str, client=None) -> VoiceOut:
    """Pull the 1-5 rating and any warning signs out of what the patient said. Only what they said; no diagnosis."""
    client = client or get_client()
    resp = client.chat(
        model=MODEL, temperature=0,
        messages=[{"role": "system", "content":
                   "A patient in an emergency department was asked: 'How is your chest pain right now, from 1 to 5? 1 means none or "
                   "mild, 5 means the worst.' Read their spoken answer. score: the number from 1 to 5 they said, 1 if they say they "
                   "have no pain, otherwise -1 (never convert other scales such as out of 10). signs: only what they say they have "
                   "now: breathless (trouble breathing), spreading (pain moving to arm, jaw, neck, back or shoulder), sweating, faint "
                   "(dizzy or faint), nausea, worse (pain getting worse). Leave out anything they deny or don't mention."},
                  {"role": "user", "content": text}],
        response_format={"type": "json_object", "json_schema": _inline_schema(_VoiceReading)},
    )
    r = _VoiceReading.model_validate(json.loads(response_text(resp)))
    score = r.score if 1 <= r.score <= SCALE else None
    signs = list(dict.fromkeys(r.signs))
    return VoiceOut(score=score, signs=signs, urgent=bool((score or 0) >= SEVERE or set(signs) & URGENT_SIGNS))


@router.get("/pain-checks/code/{code}")
def code_info(code: str):
    c = _codes.get(code)
    if not c or c["expires"] < time.time() or c["patient_id"] not in _monitors:
        raise HTTPException(404, "This link has expired. If your pain is bad, press your call bell.")
    m = _monitors[c["patient_id"]]
    return {"first_name": m["first_name"], "voice": has_live_access(), "history": history(m),
            "visit_path": _visit_path(m["patient_id"])}


def history(m: dict) -> list[dict]:
    """What the patient sent, for their own pages (no phone number, no flags)."""
    return [{"at": r["at"], "score": r.get("score"), "note": r.get("note", ""), "said": r.get("said", ""), "via": r.get("via", "link")}
            for r in m["ratings"][-30:]]


def _visit_path(patient_id: str) -> Optional[str]:
    found = _survey_link(patient_id)
    return f"/patient.html?t={found[0]}" if found else None


@router.post("/pain-checks/code/{code}")
def rate(code: str, body: RatingIn):
    code_info(code)
    m = _monitors[_codes[code]["patient_id"]]
    note = body.note.strip()
    if body.score is None and not note:
        raise HTTPException(422, "Choose a number or write a note.")
    signs = list(body.signs)
    if note and has_live_access():
        try:
            signs = list(dict.fromkeys(signs + note_signs(note)))
        except Exception:
            pass                                    # the note still reaches the nurse as written
    body.signs = signs
    m["ratings"].append({"at": time.time() * 1000, "score": body.score, "note": note, "via": body.via, "said": body.said.strip(), "signs": signs})
    del m["ratings"][:-100]
    severe = (body.score or 0) >= SEVERE or bool(set(body.signs) & URGENT_SIGNS)
    return {"ok": True, "severe": severe, "history": history(m)}


@router.get("/pain-checks/patient/{token}")
def for_patient_view(token: str):
    """Check-ins for the patient's own visit page, found through its link."""
    patient_view._get(token)
    pid = patient_view._links[token]["brief"].patient_id
    m = _monitors.get(pid)
    if not m:
        return {"active": False, "interval_min": None, "next_at": None, "history": []}
    return {"active": m["active"], "interval_min": m["interval_min"], "next_at": m["next_at"] if m["active"] else None, "history": history(m)}


@router.post("/pain-checks/code/{code}/voice", response_model=VoiceOut)
def voice(code: str, body: VoiceIn):
    code_info(code)
    if not has_live_access():
        raise HTTPException(503, "Answering by voice needs a Cohere API key on the local server. Tap a number instead.")
    try:
        return read_voice(body.text)
    except Exception:
        raise HTTPException(502, "Couldn't read that. Tap a number instead.") from None
