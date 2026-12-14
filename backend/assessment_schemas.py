"""Contracts for the evidence-linked case assessment."""

from typing import Literal

from pydantic import Field, TypeAdapter, field_validator

from backend.assessment_domains import AssessmentImpact, Domain
from backend.voice_guideline import GuidelineReference
from backend.voice_schemas import CasePredictionRequest, Identifier, ShortText, VoiceSchema
from extraction.extract import Fact


class AssessmentItem(VoiceSchema):
    id: Identifier
    case_revision: int = Field(ge=0)
    kind: Literal["observation", "calculation", "interpretation"]
    authored_by: Literal["confirmed_chart", "deterministic", "cohere"]
    title: ShortText
    text: ShortText
    supporting_fact_ids: list[Identifier]
    supporting_passage_ids: list[Identifier]
    dependency_domains: list[Domain]
    review_status: Literal["draft_for_clinician_review", "clinician_reviewed", "awaiting_review"]
    missing_context: list[ShortText] = Field(default_factory=list)


class AssessmentSnapshot(VoiceSchema):
    case_id: Identifier
    case_revision: int = Field(ge=0)
    items: list[AssessmentItem] = Field(max_length=12)
    collection_version: str
    domain_fingerprints: dict[Domain, str]
    passages: list[GuidelineReference] = Field(default_factory=list, max_length=8)


class ConfirmedAssessmentChange(VoiceSchema):
    from_revision: int = Field(ge=0)
    proposal_id: Identifier
    impact: AssessmentImpact
    reason: ShortText


class AssessmentRefreshRequest(CasePredictionRequest):
    previous: AssessmentSnapshot | None = None
    change: ConfirmedAssessmentChange | None = None

    @field_validator("facts")
    @classmethod
    def check_fact_ids(cls, facts: list[Fact]) -> list[Fact]:
        adapter = TypeAdapter(Identifier)
        for fact in facts:
            adapter.validate_python(fact.id)
        return facts


class AssessmentItemChange(VoiceSchema):
    item_id: Identifier
    before: AssessmentItem | None
    after: AssessmentItem | None
    why: ShortText


class AssessmentDiff(VoiceSchema):
    changed_items: list[AssessmentItemChange]
    still_supported: list[Identifier]
    requiring_review: list[Identifier]
    unresolved_information: list[ShortText]
    affected_domains: list[Domain]
    full_review: bool
    confirmed_correction: ShortText | None = None


class AssessmentRefreshResponse(AssessmentSnapshot):
    analysis_run_id: Identifier
    status: Literal["ready", "awaiting_review"]
    diff: AssessmentDiff
    retrieval_mode: str | None = None
    rerank_model: str | None = None
    interpretation_model: str | None = None
    error: ShortText | None = None
