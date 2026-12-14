"""Server-owned dependency classification for confirmed clinical changes."""

from typing import Literal

from pydantic import BaseModel, ConfigDict

Domain = Literal["troponin", "ecg", "renal", "symptoms", "history", "vitals", "administrative", "unknown"]
DOMAINS = ("troponin", "ecg", "renal", "symptoms", "history", "vitals", "administrative", "unknown")
ITEM_DOMAINS: dict[str, tuple[Domain, ...]] = {
    "troponin-observations": ("troponin",),
    "troponin-trend": ("troponin",),
    "ecg-observations": ("ecg",),
    "renal-observations": ("renal",),
    "troponin-interpretation": ("troponin", "ecg", "renal", "symptoms", "history", "vitals"),
}


class AssessmentImpact(BaseModel):
    model_config = ConfigDict(extra="forbid")
    domains: list[Domain]
    fact_ids: list[str]
    full_review: bool


def domain_for(field: str) -> Domain:
    if field == "troponin":
        return "troponin"
    if field.startswith("ecg_"):
        return "ecg"
    if field in {"ckd", "creatinine", "egfr", "renal_failure", "chronic_kidney_disease"}:
        return "renal"
    if field in {"chest_pain", "dyspnea", "diaphoresis", "nausea", "palpitations",
                 "syncope", "radiation_of_pain", "cough", "fever", "chief_complaint"}:
        return "symptoms"
    if field in {"age", "sex", "diabetes", "heart_failure", "prior_mi", "prior_pci", "prior_cabg",
                 "coronary_artery_disease", "family_history_cad", "hypertension", "dyslipidemia",
                 "smoking", "home_medication", "medication_given"}:
        return "history"
    if field in {"heart_rate", "blood_pressure", "respiratory_rate", "oxygen_saturation", "temperature"}:
        return "vitals"
    if field in {"preferred_language", "contact_preference"}:
        return "administrative"
    return "unknown"


def impact_for(changed: list[tuple[str, str]]) -> AssessmentImpact:
    domains = sorted({domain_for(field) for _, field in changed})
    return AssessmentImpact(domains=domains, fact_ids=sorted({fact_id for fact_id, _ in changed}),
                            full_review="unknown" in domains or not changed)
