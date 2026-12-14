"""Translate the shared fact extractor's output into reviewable voice changes."""

import math
import re
from collections import Counter
from time import perf_counter
from uuid import uuid4

from backend.assessment_domains import impact_for
from backend.voice_intent import may_propose, requests_retraction
from backend.voice_provider import elapsed, voice_error
from backend.voice_schemas import FactOperation, Operation, Proposal, ProposalRequest, RetractionOperation
from extraction.config import response_text
from extraction.extract import DraftList, Fact, drafts_to_result, extraction_request
from extraction.update import merge

_CORRECTION = re.compile(r"\b(?:correct(?:ion)?|change|replace|instead|sorry|actually)\b", re.I)
_REFERENCE = re.compile(r"\b(?:change|correct|replace|update|make)\s+(?:that|it|this)\b", re.I)
_HISTORICAL = re.compile(r"\b(?:prior|old|earlier|previous|ago|last\s+(?:year|month|week))\b", re.I)
_NEGATED = re.compile(r"\b(?:no|denies|denied|without|negative for|absent|free of)\b", re.I)
_UNKNOWN = re.compile(r"\b(?:unknown|unclear|not documented|wasn['’]t documented|"
                      r"was not documented|not known|might|possibly|may be)\b", re.I)
_SYMPTOMS = {"chest_pain", "dyspnea", "diaphoresis", "nausea", "palpitations", "syncope",
             "radiation_of_pain", "cough", "fever"}
_NUMBER = re.compile(r"\d+(?:\.\d+)?")
_UNIT = re.compile(r"(?<!\w)(?:ng\s*/\s*l|nanograms?\s+per\s+lit(?:er|re)s?)(?!\w)", re.I)
_HOUR_NAMES = dict(zip("zero one two three four five six seven eight nine ten eleven twelve".split(), range(13)))
_HOUR = r"(\d+(?:\.\d+)?|" + "|".join(_HOUR_NAMES) + r")\s*(?:h|hrs?|hours?)\b"
_AT = re.compile(r"\b" + _HOUR, re.I)
_TAKEN = re.compile(r"\b(?:collected|drawn|taken|sampled|collection)\b.{0,25}?" + _HOUR, re.I)
_RESULT = re.compile(r"\b(?:available|reported|resulted|came back|returned)\b.{0,25}?" + _HOUR, re.I)
_RESULT_AT = re.compile(r"\b(?:troponin|result)\b[^.?!]{0,75}\b(?:result at|reported at)\s+" + _HOUR, re.I)
_SELECTED_VALUE = re.compile(r"(?:please\s+)?(?:change|correct|replace|update|make)\s+"
                             r"(?:that|it|this)(?:\s+one)?\s+to\s+(\d+(?:\.\d+)?)\s*\.?$", re.I)
_RETRACTION_VALUE = re.compile(r"(?<![\d.-])(\d+(?:\.\d+)?)\s*(?=ng\s*/\s*l\b|nanograms?\b)", re.I)
_WRONG_SOURCE = re.compile(r"\b(?:wrong|another|a different)\s+(?:encounter|visit|patient)\b|"
                            r"\b(?:entered|recorded|filed)\s+in\s+error\b", re.I)
_RETRACTION_REASON = re.compile(r"\bbecause\s+(.+?)[.?!]*$", re.I | re.S)
_LAB_VALUE = r"(?P<value>\d+(?:\.\d+)?)\s*(?:ng\s*/\s*l|nanograms?\s+per\s+lit(?:er|re)s?)"
_LAB_COLLECTED = r"(?:collected|drawn|taken)\s+at\s+" + _HOUR
_LAB_REPORTED = r"(?:reported|available|resulted)\s+at\s+" + _HOUR
_DATED_TROPONIN = re.compile(
    r"(?:please\s+)?(?:(?:record|add)\s+)?(?:repeat\s+)?troponin(?:\s+i)?\s+" +
    _LAB_VALUE + r"\s+" + _LAB_COLLECTED + r"\s+and\s+" + _LAB_REPORTED + r"\s*\.?",
    re.I,
)
_CORRECTED_DICTATION = re.compile(
    r"(?:repeat\s+)?troponin(?:\s+i)?\s+" + _LAB_COLLECTED +
    r"\s+was\s+\d+(?:\.\d+)?\s*,\s*sorry\s*,\s*" + _LAB_VALUE +
    r"\s*,?\s*" + _LAB_REPORTED + r"\s*\.?",
    re.I,
)


def _hour(match: re.Match | None) -> float | None:
    if match is None:
        return None
    value = match.group(1).lower()
    return float(_HOUR_NAMES[value]) if value in _HOUR_NAMES else float(value)


def _event_time(text: str) -> float | None:
    if _HISTORICAL.search(text):
        return None
    if re.search(r"\b(?:initial|arrival|baseline|admission|presentation)\b", text, re.I) and not _AT.search(text):
        return 0.0
    return _hour(_AT.search(text))


def _troponin_operation(
    draft: Fact, existing: list[Fact], transcript: str, selected_id: str | None,
) -> tuple[FactOperation | None, str | None]:
    if draft.status != "present" or not _NUMBER.fullmatch(draft.value) or not math.isfinite(float(draft.value)):
        return None, "Enter a numerical troponin result, its unit, and when it was available."
    if not _UNIT.fullmatch(draft.unit) or not _UNIT.search(draft.source_text):
        return None, "State the troponin unit explicitly in ng/L."
    historical = bool(_HISTORICAL.search(draft.observed_time or "") or
                      (_HISTORICAL.search(transcript) and not (_TAKEN.search(transcript) or _RESULT.search(transcript))))
    stated_time = None if historical else _event_time(draft.observed_time or "")
    spoken_time = None if historical else _event_time(transcript)
    taken_at = None if historical else _hour(_TAKEN.search(transcript))
    available_at = None if historical else _hour(_RESULT.search(transcript) or _RESULT_AT.search(transcript))
    selected = next((fact for fact in existing if fact.id == selected_id and fact.field == "troponin"), None)
    if stated_time is not None and spoken_time is None and taken_at is None and available_at is None:
        return None, "Confirm the observation time in the transcript."
    hour = taken_at if taken_at is not None else (spoken_time if spoken_time is not None else stated_time)
    if taken_at is not None and available_at is not None and available_at < taken_at:
        return None, "Check the collection and result times. The result precedes the collection."
    same_time = [fact for fact in existing if fact.field == "troponin" and hour is not None and
                 _event_time(fact.observed_time or "") == hour]
    if selected and _REFERENCE.search(transcript):
        if same_time and all(fact.id != selected.id for fact in same_time):
            return None, "The stated time conflicts with the selected troponin observation."
        same_time = [selected]
    if len(same_time) > 1:
        return None, "Specify which troponin observation should be corrected."
    old = same_time[0] if same_time else None
    if re.search(r"\bsorry\b", transcript, re.I):
        last_clause = re.split(r"\bsorry\b", transcript, flags=re.I)[-1]
        spoken_value = re.search(r"(\d+(?:\.\d+)?)\s*(?=ng\s*/\s*l|nanograms?)", last_clause, re.I)
        if not spoken_value or float(spoken_value.group(1)) != float(draft.value):
            return None, "Confirm the final corrected troponin value and unit in the transcript."
    if old and _UNIT.fullmatch(old.unit) and _NUMBER.fullmatch(old.value) and float(old.value) == float(draft.value):
        return None, None
    if old and not _CORRECTION.search(transcript):
        return None, "A different result already exists at that time. State explicitly if this is a correction."
    if not old and _CORRECTION.search(transcript) and not re.search(r"\bsorry\b", transcript, re.I):
        return None, "Identify the result to correct by selecting it or stating its recorded time."
    if hour is None and available_at is None and not historical and not old:
        return None, "State when the result was collected and when it was available after presentation."
    if not old and not historical and taken_at is None and available_at is None:
        return None, "Say whether the stated time is collection time or when the result was available."
    if available_at is not None and taken_at is None and stated_time is not None and stated_time != available_at:
        # The extractor's time label alone cannot establish collection time.
        return None, "State the collection and availability times separately."
    fact_id = old.id if old else "v_" + uuid4().hex
    after = draft.model_copy(update={
        "id": fact_id, "unit": "ng/L",
        "observed_time": old.observed_time if old else draft.observed_time,
    })
    return FactOperation(kind="replace_fact" if old else "add_fact", fact_id=fact_id, before=old, after=after,
                         taken_at=taken_at, available_at=available_at,
                         reason="Corrects the selected troponin result." if old else (
                             "New troponin result." if available_at is not None else
                             "Context only until result availability is confirmed."
                         )), None


def _safe_facts(facts: list[Fact], transcript: str) -> tuple[list[Fact], list[str]]:
    accepted, unresolved = [], []
    for fact in facts:
        if fact.field in _SYMPTOMS:
            quote = fact.source_text
            if _UNKNOWN.search(quote) and fact.status != "unknown":
                unresolved.append("Check the symptom wording. It may be undocumented or uncertain.")
                continue
            if fact.status == "present" and _NEGATED.search(quote):
                unresolved.append("Check the symptom wording. The statement may be explicitly negative.")
                continue
            if fact.status == "absent" and not _NEGATED.search(quote):
                unresolved.append("State the absence explicitly before recording a negative symptom.")
                continue
        if fact.field == "ecg_change_chronicity" and fact.status == "present":
            if _UNKNOWN.search(fact.source_text) or _UNKNOWN.search(transcript):
                unresolved.append("The prior ECG comparison is uncertain. Confirm the exact comparison.")
                continue
            if fact.value.lower() in {"pre-existing", "preexisting", "old"} and not (
                _HISTORICAL.search(transcript) and
                re.search(r"\b(?:same|unchanged|already present|previously|pre-existing)\b", transcript, re.I)
            ):
                unresolved.append("Confirm exactly which ECG findings were present on the prior tracing.")
                continue
        # Comparison findings from the historical tracing are context, not a second acute ECG.
        if fact.field.startswith("ecg_") and fact.field != "ecg_change_chronicity":
            if _HISTORICAL.search(fact.observed_time or "") or (
                _HISTORICAL.search(transcript) and re.search(r"\b(?:same|already present|unchanged)\b", transcript, re.I)
            ):
                continue
        accepted.append(fact)
    return accepted, unresolved


def build_proposal(body: ProposalRequest, drafts: DraftList, started: float) -> Proposal:
    extracted = drafts_to_result(drafts.facts, body.transcript)
    facts, unresolved = _safe_facts(extracted.facts, body.transcript)
    if extracted.rejected:
        unresolved.append("One or more extracted facts could not be verified against the transcript.")
    operations = []
    troponins = [fact for fact in facts if fact.field == "troponin"]
    if len(troponins) > 1:
        unresolved.append("Submit one new or corrected troponin observation at a time.")
    elif troponins:
        operation, problem = _troponin_operation(troponins[0], body.facts, body.transcript, body.selected_observation_id)
        if problem:
            unresolved.append(problem)
        if operation:
            operations.append(operation)

    result = merge(body.facts, [fact for fact in facts if fact.field != "troponin"])
    operations.extend(FactOperation(kind="replace_fact", fact_id=change.before.id, before=change.before,
                                    after=change.after, reason="Updates the recorded finding from this statement.")
                      for change in result.changed)
    for fact in result.added:
        fact = fact.model_copy(update={"id": "v_" + uuid4().hex})
        operations.append(FactOperation(kind="add_fact", fact_id=fact.id, after=fact,
                                        reason="Adds a finding from this statement."))
    if not facts:
        unresolved.append("State one specific clinical observation or correction.")
    if any(count > 1 for count in Counter((op.after.field, op.after.observed_time) for op in operations
                                         if op.after.field not in {"home_medication", "medication_given"}).values()):
        unresolved.append("The transcript produced conflicting changes for the same finding.")
    return _proposal(body, operations, unresolved, started)


def _proposal(body: ProposalRequest, operations: list[Operation], unresolved: list[str], started: float) -> Proposal:
    if unresolved:
        status, message = "clarify", unresolved[0]
    elif operations:
        status, message = "review", "Review the proposed changes before applying them."
    else:
        status, message = "no_change", "This information is already recorded or does not change a confirmed finding."
    impact = impact_for([(op.fact_id, op.before.field if isinstance(op, RetractionOperation) else op.after.field)
                         for op in operations]) if operations and not unresolved else None
    return Proposal(
        **body.model_dump(include={"case_id", "base_revision", "transcript_version", "turn_id", "request_id", "source_kind"}),
        proposal_id="p_" + uuid4().hex, status=status, operations=operations if not unresolved else [],
        assessment_impact=impact,
        unresolved_fields=list(dict.fromkeys(unresolved)), source_text=body.transcript,
        message=message, elapsed_ms=elapsed(started),
    )


def _validate_request(body: ProposalRequest) -> None:
    if not may_propose(body.transcript):
        raise voice_error(422, "read_only_intent", "Submit one explicit clinical observation or correction.",
                          body.request_id)
    fact_ids = {fact.id for fact in body.facts}
    if len(fact_ids) != len(body.facts) or body.selected_observation_id not in (fact_ids | {None}):
        raise voice_error(422, "invalid_snapshot", "The confirmed snapshot has invalid fact identifiers.",
                          body.request_id)


def retraction_proposal(body: ProposalRequest, started: float) -> Proposal | None:
    if not requests_retraction(body.transcript):
        return None
    _validate_request(body)
    text = body.transcript.strip()
    if _UNKNOWN.search(text):
        return _proposal(body, [], ["Confirm which result is in error before withdrawing it."], started)
    because = _RETRACTION_REASON.search(text)
    wrong = _WRONG_SOURCE.search(text)
    target_text = text[:because.start()] if because else text
    reason = " ".join(because.group(1).split()) if because else wrong.group(0) if wrong else None
    if not reason or len(reason) > 600:
        return _proposal(body, [], ["State why the observation should be withdrawn."], started)
    values = {float(value) for value in _RETRACTION_VALUE.findall(target_text)}
    hours = {_hour(match) for match in _AT.finditer(target_text)}
    if not hours and (named_hour := _event_time(target_text)) is not None:
        hours.add(named_hour)
    if len(values) > 1 or len(hours) > 1 or (
        not body.selected_observation_id and (not (values or hours) or not re.search(r"\btroponin\b", target_text, re.I))
    ):
        return _proposal(body, [], ["Identify one troponin observation by value and unit, time, or selection."], started)
    candidates = [fact for fact in body.facts if fact.field == "troponin" and fact.status == "present"
                  and _UNIT.fullmatch(fact.unit) and _NUMBER.fullmatch(fact.value)
                  and (not body.selected_observation_id or fact.id == body.selected_observation_id)
                  and (not values or float(fact.value) in values)
                  and (not hours or _event_time(fact.observed_time or "") in hours)]
    if len(candidates) != 1:
        return _proposal(body, [], ["The statement does not identify one matching confirmed result. Check its value and time."],
                         started)
    old = candidates[0]
    operation = RetractionOperation(kind="retract_observation", fact_id=old.id, before=old,
                                    source_quote=body.transcript, reason=reason)
    return _proposal(body, [operation], [], started)


def dated_troponin_proposal(body: ProposalRequest, started: float) -> Proposal | None:
    """Handle complete single-result statements before general note extraction."""
    text = body.transcript.strip()
    match = _DATED_TROPONIN.fullmatch(text) or _CORRECTED_DICTATION.fullmatch(text)
    if not match:
        return None
    _validate_request(body)
    value = match["value"]
    hour = _hour(_TAKEN.search(text))
    # A correction to this utterance alone does not authorize replacing a chart result.
    if _CORRECTED_DICTATION.fullmatch(text) and any(
        fact.field == "troponin" and _event_time(fact.observed_time or "") == hour and
        (not _NUMBER.fullmatch(fact.value) or float(fact.value) != float(value)) for fact in body.facts
    ):
        return _proposal(body, [], ["A different result is recorded at that time. State whether to correct the chart."],
                         started)
    draft = Fact(id="draft", field="troponin", value=value, unit="ng/L",
                 observed_time=f"{hour:g} hours", status="present", source_text=body.transcript)
    operation, problem = _troponin_operation(draft, body.facts, body.transcript, body.selected_observation_id)
    return _proposal(body, [operation] if operation else [], [problem] if problem else [], started)


async def extract_proposal(body: ProposalRequest, client, started: float) -> Proposal:
    _validate_request(body)
    selected = next((f for f in body.facts if f.id == body.selected_observation_id and f.field == "troponin"), None)
    match = _SELECTED_VALUE.fullmatch(body.transcript.strip())
    if selected and match and _UNIT.fullmatch(selected.unit) and _NUMBER.fullmatch(selected.value):
        value = match.group(1)
        if math.isfinite(float(value)):
            operations = []
            if float(value) != float(selected.value):
                after = selected.model_copy(update={"value": value, "unit": "ng/L", "source_text": body.transcript})
                operations.append(FactOperation(kind="replace_fact", fact_id=selected.id, before=selected, after=after,
                                                reason="Corrects the selected result, retaining its recorded unit and time."))
            return _proposal(body, operations, [], started)
    request = extraction_request(body.transcript)
    request["thinking"] = {"type": "enabled", "token_budget": 1800}
    reply = await client.chat(**request)
    try:
        drafts = DraftList.model_validate_json(response_text(reply))
    except (ValueError, RuntimeError):
        raise voice_error(502, "invalid_extraction", "Cohere did not return usable facts. Edit and retry.",
                          body.request_id, True) from None
    return build_proposal(body, drafts, started)
