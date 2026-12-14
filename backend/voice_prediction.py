"""Canonical scoring inputs for the confirmed voice case snapshot."""

from collections import OrderedDict
from hashlib import sha256
import json
import re
from threading import Lock

from backend import model
from backend.mapping import COMORBIDITY_PATTERNS, ECG_FLAGS, PRIOR_IHD, SYMPTOM_FLAGS, facts_to_input
from backend.schemas import ClinicalInput, PredictResponse
from backend.voice_provider import voice_error
from backend.voice_schemas import CasePredictionRequest, CasePredictionResponse, ConfirmedTroponin
from backend.voice_updates import _event_time, _HISTORICAL, _NUMBER

WINDOW_HOURS = 6
INPUT_SCHEMA_VERSION = "voice-confirmed-observations-v1"
_cache_lock = Lock()
_scores: OrderedDict[str, PredictResponse] = OrderedDict()


def _fingerprint(value) -> str:
    return sha256(json.dumps(value, allow_nan=False, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def confirmed_observations(body: CasePredictionRequest) -> list[ConfirmedTroponin]:
    facts = {fact.id: fact for fact in body.facts}
    observations = body.observations
    if (len(facts) != len(body.facts) or len({o.id for o in observations}) != len(observations) or
            len({o.fact_id for o in observations}) != len(observations)):
        raise voice_error(422, "invalid_snapshot", "The confirmed snapshot contains duplicate identifiers.",
                          body.analysis_run_id)
    for obs in observations:
        fact = facts.get(obs.fact_id)
        if (
            fact is None or fact.field != "troponin" or fact.status != "present"
            or re.sub(r"\s+", "", fact.unit.lower()) != "ng/l" or not _NUMBER.fullmatch(fact.value)
            or float(fact.value) != obs.value
            or (obs.taken_at is not None and obs.available_at is not None and obs.available_at < obs.taken_at)
            or (obs.available_at is not None and _HISTORICAL.search(fact.observed_time or ""))
        ):
            raise voice_error(422, "invalid_observation", "A troponin observation conflicts with its confirmed fact.",
                              body.analysis_run_id)
    return sorted(
        observations,
        key=lambda o: (o.taken_at is None, o.taken_at or 0, o.available_at is None, o.available_at or 0, o.id),
    )


def update_reviewed_input(reviewed: ClinicalInput, mapped: ClinicalInput, fields: set[str]) -> ClinicalInput:
    """Keep reviewed table, note and chart inputs unless the physician edited that finding."""
    updates = {}
    for field, key in (("age", "age"), ("sex", "sex"), ("respiratory_rate", "resp_rate_first")):
        if field in fields:
            updates[key] = getattr(mapped, key)
    if any(PRIOR_IHD.search(field) for field in fields):
        updates["prior_ischemic_heart_disease"] = mapped.prior_ischemic_heart_disease
    changed_conditions = {category for pattern, category in COMORBIDITY_PATTERNS
                          if any(re.search(pattern, field) for field in fields)}
    if changed_conditions:
        updates["comorbidities"] = ([c for c in reviewed.comorbidities if c not in changed_conditions] +
                                    [c for c in mapped.comorbidities if c in changed_conditions])
    symptoms = {flag: getattr(mapped.symptoms, flag) for field, flag in SYMPTOM_FLAGS.items() if field in fields}
    if any(re.search(r"cough|fever|chill", field) for field in fields):
        symptoms["cough_or_fever"] = mapped.symptoms.cough_or_fever
    if symptoms:
        updates["symptoms"] = reviewed.symptoms.model_copy(update=symptoms)
    if mapped.ecg and any(f.startswith("ecg_") and f != "ecg_change_chronicity" for f in fields):
        ecg_flags = {flag: getattr(mapped.ecg, flag) for field, flag in ECG_FLAGS.items() if field in fields}
        updates["ecg"] = reviewed.ecg.model_copy(update=ecg_flags) if reviewed.ecg else mapped.ecg
    return reviewed.model_copy(update=updates)


def confirmed_input(body: CasePredictionRequest) -> ClinicalInput:
    observations = confirmed_observations(body)
    eligible = [
        o for o in observations if o.taken_at is not None and o.available_at is not None
        and o.taken_at <= WINDOW_HOURS and o.available_at <= WINDOW_HOURS
    ]

    current_facts = []
    for fact in body.facts:
        if fact.field == "troponin":
            continue
        if fact.field.startswith("ecg_") or fact.field == "respiratory_rate":
            time = _event_time(fact.observed_time or "")
            if (time is not None and time > WINDOW_HOURS) or _HISTORICAL.search(fact.observed_time or ""):
                continue
        current_facts.append(fact)
    try:
        mapped, _ = facts_to_input(current_facts)
    except ValueError:
        raise voice_error(422, "invalid_model_input", "Confirmed facts could not be mapped to the model.",
                          body.analysis_run_id) from None
    if body.reviewed_input is not None:
        edited = set(body.edited_fact_ids)
        fields = {f.field for f in current_facts if f.id in edited}
        mapped = update_reviewed_input(body.reviewed_input, mapped, fields)
    overrides = body.model_overrides
    updates = {name: getattr(overrides, name) for name in overrides.model_fields_set
               if name != "troponin_ng_l"} if overrides else {}
    return mapped.model_copy(update={**updates, "troponin_ng_l": [item.value for item in eligible]})


def predict_snapshot(body: CasePredictionRequest, artifact: dict | None, source: str | None) -> CasePredictionResponse:
    metadata = body.model_dump(include={"case_id", "case_revision", "analysis_run_id"})
    clinical = confirmed_input(body)
    try:
        version = _fingerprint(artifact) if artifact else None
        features = model.derive_features(clinical)
        ordered_features = [(key, features.get(key)) for key in (artifact["features"] if artifact else sorted(features))]
        fingerprint = _fingerprint([INPUT_SCHEMA_VERSION, source, version, ordered_features])
        if artifact is None:
            return CasePredictionResponse(**metadata, status="pending", fingerprint=fingerprint,
                                          prediction=model.predict(clinical, None), model_input=clinical)
        with _cache_lock:
            if fingerprint in _scores:
                _scores.move_to_end(fingerprint)
                return CasePredictionResponse(**metadata, status="ready", model_version=version,
                                              fingerprint=fingerprint, prediction=_scores[fingerprint],
                                              model_input=clinical, reused=True)
            prediction = model.predict(clinical, artifact, source or "")
            _scores[fingerprint] = prediction
            if len(_scores) > 128:
                _scores.popitem(last=False)
    except (ArithmeticError, KeyError, TypeError, ValueError):
        return CasePredictionResponse(**metadata, status="error", error="The model artifact could not score this case.")
    return CasePredictionResponse(**metadata, status="ready", model_version=version, fingerprint=fingerprint,
                                  prediction=prediction, model_input=clinical)
