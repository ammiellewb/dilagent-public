"""Typed contracts for stateless voice operations."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, TypeAdapter

from backend.assessment_domains import AssessmentImpact
from extraction.extract import Fact
from backend.schemas import ClinicalInput, Passage, PredictResponse

Identifier = Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9_-]{1,80}$")]
Transcript = Annotated[str, StringConstraints(min_length=1, max_length=4000)]
ShortText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=600)]
Focus = Literal["troponin_trend", "ecg_evidence", "risk_summary", "guideline_sources", "overview"]


class VoiceSchema(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class Turn(VoiceSchema):
    case_id: Identifier
    base_revision: int = Field(ge=0)
    transcript_version: int = Field(ge=1)
    turn_id: Identifier
    request_id: Identifier


class ObservationContext(VoiceSchema):
    id: Identifier
    label: ShortText


class InterpretRequest(Turn):
    transcript: Transcript
    previous_question: ShortText | None = None
    observations: list[ObservationContext] = Field(default_factory=list, max_length=30)
    selected_observation_id: Identifier | None = None


class Navigate(VoiceSchema):
    action: Literal["navigate"]
    target: Focus


class ClinicalQuestion(VoiceSchema):
    action: Literal["clinical_question"]
    question: ShortText
    focus: Focus | None = None


class ClinicalUpdate(VoiceSchema):
    action: Literal["clinical_update"]
    exact_update_text: Transcript
    focus: Focus | None = None


class Clarify(VoiceSchema):
    action: Literal["clarify"]
    question: ShortText
    candidate_ids: list[Identifier] = Field(default_factory=list, max_length=30)


class Unsupported(VoiceSchema):
    action: Literal["unsupported"]
    reason: ShortText


Plan = Annotated[Navigate | ClinicalQuestion | ClinicalUpdate | Clarify | Unsupported, Field(discriminator="action")]
PLAN = TypeAdapter(Plan)


class InterpretResponse(Turn):
    plan: Plan
    model: str | None
    fallback: bool
    elapsed_ms: int


class TranscribeResponse(VoiceSchema):
    request_id: Identifier
    turn_id: Identifier
    text: Transcript
    model: str
    duration_seconds: float
    elapsed_ms: int


class ProposalRequest(Turn):
    transcript: Transcript
    facts: list[Fact] = Field(max_length=200)
    selected_observation_id: Identifier | None = None
    source_kind: Literal["clinician_dictation", "clinician_typed"]


class FactOperation(VoiceSchema):
    kind: Literal["add_fact", "replace_fact"]
    fact_id: Identifier
    before: Fact | None = None
    after: Fact
    reason: ShortText
    available_at: float | None = None
    taken_at: float | None = None


class RetractionOperation(VoiceSchema):
    kind: Literal["retract_observation"]
    fact_id: Identifier
    before: Fact
    source_quote: Transcript
    reason: ShortText


Operation = Annotated[FactOperation | RetractionOperation, Field(discriminator="kind")]


class Proposal(Turn):
    proposal_id: Identifier
    status: Literal["review", "no_change", "clarify"]
    operations: list[Operation]
    assessment_impact: AssessmentImpact | None = None
    unresolved_fields: list[ShortText]
    source_kind: Literal["clinician_dictation", "clinician_typed"]
    source_text: Transcript
    message: ShortText
    elapsed_ms: int


class AnswerRequest(Turn):
    previous_question: ShortText | None = None
    previous_answer: ShortText | None = None
    risk_probability: float | None = Field(default=None, ge=0, le=1)
    question: ShortText
    facts: list[Fact] = Field(max_length=200)


class AnswerItem(VoiceSchema):
    kind: Literal["answer", "uncertainty", "clinician_review"]
    text: ShortText
    fact_ids: list[Identifier] = Field(max_length=12)
    passage_ids: list[Identifier] = Field(min_length=1, max_length=6)


class AnswerDraft(VoiceSchema):
    items: list[AnswerItem] = Field(min_length=1, max_length=6)


class AnswerPassage(Passage):
    relevance: float | None = None  # Curated context has no numerical rank score.


class AnswerResponse(Turn):
    items: list[AnswerItem]
    passages: list[AnswerPassage]
    facts: list[Fact]
    model: str
    retrieval_mode: Literal["ccs_guidelines", "ccs_with_acc_kidney_context"]
    rerank_model: str
    status: Literal["draft_for_clinician_review"] = "draft_for_clinician_review"
    retrieval_ms: int
    elapsed_ms: int


class ConfirmedTroponin(VoiceSchema):
    id: Identifier
    fact_id: Identifier
    value: float = Field(ge=0, allow_inf_nan=False)
    unit: Literal["ng/L"]
    taken_at: float | None = Field(ge=0, allow_inf_nan=False)
    available_at: float | None = Field(ge=0, allow_inf_nan=False)
    source_event_id: Identifier | None = None
    verification: Literal["clinician_confirmed"]


class CasePredictionRequest(VoiceSchema):
    case_id: Identifier
    case_revision: int = Field(ge=0)
    analysis_run_id: Identifier
    facts: list[Fact] = Field(max_length=200)
    observations: list[ConfirmedTroponin] = Field(max_length=80)
    reviewed_input: ClinicalInput | None = None
    edited_fact_ids: list[Identifier] = Field(default_factory=list, max_length=400)
    model_overrides: ClinicalInput | None = None


class CasePredictionResponse(VoiceSchema):
    case_id: Identifier
    case_revision: int
    analysis_run_id: Identifier
    status: Literal["ready", "pending", "error"]
    fingerprint: str | None = None
    model_version: str | None = None
    prediction: PredictResponse | None = None
    model_input: ClinicalInput | None = None
    reused: bool = False
    error: str | None = None
