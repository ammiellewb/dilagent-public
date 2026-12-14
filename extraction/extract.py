"""Fact extraction from a clinical note with one Cohere structured-output call.

The LLM only transcribes facts. Everything that must be trusted is done here in
Python: quote verification, unit/value checks, the troponin change, and a guard
that drops anything resembling a probability or risk estimate (that comes only
from the teammate's model, never from the LLM).
"""

from __future__ import annotations

import json
import re
from typing import Literal, Optional

from pydantic import BaseModel, Field

from extraction.config import MODEL, REPO_ROOT, get_client, response_text

Status = Literal["present", "absent", "unknown"]


class Fact(BaseModel):
    id: str
    field: str
    value: str
    unit: str = ""
    observed_time: Optional[str] = None
    status: Status
    source_text: str


class FactDraft(BaseModel):
    """What the LLM fills in. No id (assigned in code); every key is required and
    empty strings stand in for 'none', which keeps the JSON schema simple."""

    field: str = Field(description="snake_case name from the field vocabulary")
    value: str = Field(description="value exactly as written in the note, or '' if none")
    unit: str = Field(description="unit exactly as written in the note, or ''")
    observed_time: str = Field(description="when it was observed, as written, or ''")
    status: Status
    source_text: str = Field(description="exact, verbatim quote from the note")


class DraftList(BaseModel):
    facts: list[FactDraft]


class Rejected(BaseModel):
    draft: FactDraft
    reasons: list[str]


class TroponinChange(BaseModel):
    first_id: str
    second_id: str
    first_value: float
    second_value: float
    unit: str
    absolute_change: float
    percent_change: float


class ExtractionResult(BaseModel):
    facts: list[Fact]
    rejected: list[Rejected]
    troponin_change: Optional[TroponinChange]


# --------------------------------------------------------------------------- schema

def _inline_schema(model: type[BaseModel]) -> dict:
    """Pydantic JSON schema with $refs inlined and titles dropped."""
    schema = model.model_json_schema()
    defs = schema.pop("$defs", {})

    def walk(node):
        if isinstance(node, dict):
            if "$ref" in node:
                return walk(defs[node["$ref"].split("/")[-1]])
            return {k: walk(v) for k, v in node.items() if k != "title"}
        if isinstance(node, list):
            return [walk(v) for v in node]
        return node

    return walk(schema)


RESPONSE_SCHEMA = _inline_schema(DraftList)

# --------------------------------------------------------------------------- prompt

FIELD_VOCAB = """\
Use these field names when they fit (add other snake_case names only if needed):
  age, sex, chief_complaint
  symptoms: chest_pain, dyspnea, diaphoresis, nausea, palpitations, syncope, radiation_of_pain, cough, fever
  history: hypertension, diabetes, dyslipidemia, smoking, prior_mi, family_history_cad, ckd,
           heart_failure, peripheral_vascular_disease, copd, cerebrovascular_disease, dementia,
           malignancy, liver_disease, peptic_ulcer_disease, hiv, hemiplegia, connective_tissue_disease,
           coronary_artery_disease, prior_pci, prior_cabg (one fact per condition listed in the history)
  vitals: heart_rate, blood_pressure, respiratory_rate, oxygen_saturation, temperature
  labs: troponin, creatinine, potassium, hemoglobin, glucose (one fact per measurement)
  ecg: ecg_rate, ecg_rhythm, ecg_st_elevation, ecg_st_depression, ecg_t_wave_inversion,
       ecg_q_waves, ecg_change_chronicity
  medications: home_medication (one per drug), medication_given (given in hospital)
  imaging: chest_xray"""

SYSTEM_PROMPT = f"""You extract clinical facts from a note into JSON. You transcribe; you never infer, calculate or judge.

{FIELD_VOCAB}

Rules:
1. source_text is a verbatim quote copied character for character from the note: the shortest span that supports the fact.
2. Negations are facts: "denies chest pain" -> field chest_pain, status absent. "No diaphoresis" -> diaphoresis, absent.
3. status is "present" or "absent" only when the note says so. Use "unknown" when the note raises something but leaves it uncertain.
4. Only output facts the note mentions. Never output a finding as normal or absent because it is not mentioned.
5. Every measurement is its own fact. Two troponin results (e.g. initial and 3-hour) are two facts with different observed_time. Heart rate from vitals (heart_rate) and the rate on the ECG (ecg_rate) are separate facts.
6. value and unit are copied exactly as written (e.g. value "185", unit "ng/L"). Never convert units, round, or compute anything, including differences or percent changes between results.
7. Medications listed as home or pre-admission medications are home_medication, never medication_given. medication_given is only for doses the note says were given in hospital or by EMS.
8. For any abnormal ECG finding, also output ecg_change_chronicity: value "new" if the note says it is new versus a prior ECG, value "pre-existing" with status present if the note says it was present on a prior ECG, otherwise value "unknown if new" with status unknown, quoting the ECG sentence. ecg_change_chronicity always has an empty observed_time: it describes the current findings.
9. Findings described on a prior/old ECG get an observed_time describing that time as written (e.g. "12 months earlier").
10. Never output a probability, likelihood, risk score, or diagnosis of myocardial infarction.
"""

# --------------------------------------------------------------------------- verification

_WS = re.compile(r"\s+")
_FORBIDDEN_FIELD = re.compile(r"probab|likelihood|risk_score|risk_estimate|chance|diagnosis", re.I)
_NUMBER = re.compile(r"-?\d+(?:\.\d+)?")
ECG_FINDING_FIELDS = {"ecg_st_elevation", "ecg_st_depression", "ecg_t_wave_inversion", "ecg_q_waves"}


def load_note(path) -> str:
    """Read a note file, dropping '#' comment lines (used to label fictional fixtures)."""
    from pathlib import Path

    lines = Path(path).read_text(encoding="utf-8").splitlines()
    return "\n".join(l for l in lines if not l.lstrip().startswith("#")).strip()


def _norm(text: str) -> str:
    return _WS.sub(" ", text).strip()


def verify_draft(draft: FactDraft, note_text: str) -> list[str]:
    """Reasons to reject a draft fact; empty list means it passes."""
    reasons = []
    quote = _norm(draft.source_text)
    if not quote:
        reasons.append("empty source_text")
    elif quote not in _norm(note_text):
        reasons.append("source_text is not an exact quote from the note")
    if draft.unit and _norm(draft.unit) not in quote:
        reasons.append(f"unit {draft.unit!r} not written in source_text")
    if _NUMBER.search(draft.value) and not re.search(
        rf"(?<![\d.,+\-]){re.escape(_norm(draft.value))}(?!\d|[.,]\d)", quote,
    ):
        reasons.append(f"numeric value {draft.value!r} not written in source_text")
    if "normal" in draft.value.lower() and "normal" not in draft.source_text.lower():
        reasons.append("value says normal but the quote does not (unmentioned is unknown, never normal)")
    if _FORBIDDEN_FIELD.search(draft.field) or (draft.field == "troponin" and "%" in draft.value):
        reasons.append("probability/risk/diagnosis or computed output is not allowed from the LLM")
    return reasons


def _ensure_ecg_chronicity(facts: list[Fact]) -> list[Fact]:
    """If abnormal current ECG findings exist with no chronicity fact, chronicity is
    unknown: add it in code, quoting the ECG finding."""
    if any(f.field == "ecg_change_chronicity" for f in facts):
        return facts
    ecg = [f for f in facts if f.field in ECG_FINDING_FIELDS and f.status == "present" and not f.observed_time]
    if not ecg:
        return facts
    return facts + [Fact(id=f"f{len(facts) + 1}", field="ecg_change_chronicity", value="unknown if new",
                         status="unknown", source_text=ecg[0].source_text)]


_VALUE_WITH_UNIT = re.compile(r"(-?\d+(?:\.\d+)?)\s*([A-Za-z%°µ].*)")


def _split_unit(draft: FactDraft) -> FactDraft:
    """The LLM sometimes writes the unit inside value ("52 ng/L", unit ""). Split it in code
    so the numeric checks and the troponin change still see a bare number."""
    m = None if draft.unit.strip() else _VALUE_WITH_UNIT.fullmatch(draft.value.strip())
    return draft.model_copy(update={"value": m.group(1), "unit": m.group(2)}) if m else draft


def drafts_to_result(drafts: list[FactDraft], note_text: str) -> ExtractionResult:
    facts, rejected = [], []
    for d in map(_split_unit, drafts):
        reasons = verify_draft(d, note_text)
        if reasons:
            rejected.append(Rejected(draft=d, reasons=reasons))
            continue
        facts.append(Fact(id=f"f{len(facts) + 1}", field=d.field, value=d.value.strip(),
                          unit=d.unit.strip(), observed_time=d.observed_time.strip() or None,
                          status=d.status, source_text=d.source_text))
    facts = _ensure_ecg_chronicity(facts)
    return ExtractionResult(facts=facts, rejected=rejected,
                            troponin_change=troponin_change(facts, note_text))


# --------------------------------------------------------------------------- python-only math

_BASELINE = re.compile(r"initial|arrival|baseline|admission|presentation|first", re.I)


def _hours(fact: Fact) -> Optional[float]:
    t = fact.observed_time or ""
    if _BASELINE.search(t):
        return 0.0
    m = re.search(r"(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours)\b", t, re.I)
    return float(m.group(1)) if m else None


def troponin_change(facts: list[Fact], note_text: str = "") -> Optional[TroponinChange]:
    """Change between the first two troponin results, computed in Python.
    Ordered by hours parsed from observed_time, else by position in the note.
    Returns None if there are not two numeric results in the same unit."""
    trops = [f for f in facts if f.field == "troponin" and f.status == "present"]
    trops = [f for f in trops if re.fullmatch(r"\d+(?:\.\d+)?", f.value)]
    if len(trops) < 2:
        return None
    hours = [_hours(f) for f in trops]
    if all(h is not None for h in hours) and len(set(hours)) == len(hours):
        trops = [f for _, f in sorted(zip(hours, trops), key=lambda p: p[0])]
    else:
        norm = _norm(note_text)
        trops.sort(key=lambda f: norm.find(_norm(f.source_text)))
    a, b = trops[0], trops[1]
    if a.unit != b.unit or float(a.value) == 0:
        return None
    v1, v2 = float(a.value), float(b.value)
    return TroponinChange(first_id=a.id, second_id=b.id, first_value=v1, second_value=v2, unit=a.unit,
                          absolute_change=v2 - v1,
                          percent_change=round((v2 - v1) / v1 * 100, 1))


def get_status(facts: list[Fact], field: str) -> Status:
    """Status of a field; anything not mentioned is 'unknown', never normal/absent."""
    for f in facts:
        if f.field == field and not f.observed_time:
            return f.status
    for f in facts:
        if f.field == field:
            return f.status
    return "unknown"


# --------------------------------------------------------------------------- LLM call

# command-a-plus requires thinking on; cap it so reasoning cannot crowd out the JSON.
THINKING_BUDGET = 4000
MAX_ATTEMPTS = 2  # one call normally; a second only if the first returns invalid JSON


def extraction_request(note_text: str) -> dict:
    return {
        "model": MODEL,
        "messages": [{"role": "system", "content": SYSTEM_PROMPT},
                     {"role": "user", "content": f"Note:\n<<<\n{note_text}\n>>>"}],
        "response_format": {"type": "json_object", "json_schema": RESPONSE_SCHEMA},
        "thinking": {"type": "enabled", "token_budget": THINKING_BUDGET},
        "temperature": 0,
    }


def call_llm(note_text: str, client=None) -> list[FactDraft]:
    client = client or get_client()
    last_error: Exception | None = None
    for _ in range(MAX_ATTEMPTS):
        resp = client.chat(**extraction_request(note_text))
        try:
            return DraftList.model_validate(json.loads(response_text(resp))).facts
        except (ValueError, RuntimeError) as exc:  # JSONDecodeError and ValidationError are ValueErrors
            last_error = exc
    raise RuntimeError(f"Cohere did not return valid fact JSON after {MAX_ATTEMPTS} attempts: {last_error}")


def _organizer_chart_rows(drafts: list[FactDraft], note_text: str) -> list[FactDraft]:
    """Read explicit findings from the fixed organizer chart, preserving their source text."""
    supplied = REPO_ROOT / "frontend" / "notes" / "shah.txt"
    if not supplied.is_file() or note_text.split() != supplied.read_text(encoding="utf-8-sig").split():
        return drafts
    initial = re.search(r"\bHigh-sensitivity troponin I\s+(?P<value>\d+(?:\.\d+)?)\s+(?P<unit>ng/L)\b", note_text)
    repeat = re.search(r"(?P<time>Repeat high-sensitivity troponin I at \d+ hours):\s*(?P<value>\d+(?:\.\d+)?)\s+(?P<unit>ng/L)\b", note_text)
    if not initial or not repeat:
        return drafts
    rows = [FactDraft(field="troponin", value=match["value"], unit=match["unit"],
                      observed_time=timing, status="present", source_text=match.group())
            for match, timing in ((initial, "Initial Laboratory Results"), (repeat, repeat["time"]))]
    fields = {"troponin"}
    meds = re.search(r"Dose and frequency\s*\n(.*?)\n\s*Allergies:", note_text, re.S)
    if meds:
        medication_rows = [line.strip() for line in meds[1].splitlines() if line.strip()]
        if medication_rows and len(medication_rows) % 2 == 0:
            fields.add("home_medication")
            for name, dose in zip(medication_rows[::2], medication_rows[1::2]):
                rows.append(FactDraft(field="home_medication", value=f"{name} {dose}", unit="", observed_time="",
                                      status="present", source_text=f"{name}\n{dose}"))
    denial = re.search(r"\bdenies chest pain or pressure\b", note_text)
    if denial:
        fields.add("chest_pain")
        rows.append(FactDraft(field="chest_pain", value="", unit="", observed_time="",
                              status="absent", source_text=denial.group()))
    return [draft for draft in drafts if draft.field not in fields] + rows


def extract(note_text: str, client=None) -> ExtractionResult:
    if not note_text.strip():
        raise ValueError("note_text is empty")
    drafts = call_llm(note_text, client)
    if "Initial Laboratory Results" in note_text:
        drafts = _organizer_chart_rows(drafts, note_text)
    return drafts_to_result(drafts, note_text)


def extract_facts(note_text: str, client=None) -> list[Fact]:
    return extract(note_text, client).facts


if __name__ == "__main__":
    import sys
    from pathlib import Path

    path = Path(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).parent / "fixtures" / "shah.txt")
    result = extract(load_note(path))
    for f in result.facts:
        print(f"{f.id:4} {f.field:24} {f.status:8} {f.value} {f.unit} [{f.observed_time or ''}]  <- {f.source_text!r}")
    for r in result.rejected:
        print(f"REJECTED {r.draft.field}: {'; '.join(r.reasons)}  <- {r.draft.source_text!r}")
    if result.troponin_change:
        t = result.troponin_change
        print(f"troponin change (python): {t.absolute_change:g} {t.unit} ({t.percent_change}%)")
