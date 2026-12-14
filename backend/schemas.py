"""Request and response shapes for the API.

ClinicalInput is what the frontend sends: plain chart values. The 20 model
features are derived from it in backend/model.py, with the same definitions as
heart_attack_final.ipynb.
"""

from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, Field

from extraction.extract import ExtractionResult, Fact
from extraction.update import UpdateResult

# The comorbidity table's categories. cm_count is how many of these the patient has;
# conditions outside this list (hypertension, dyslipidemia, ...) are not counted.
Comorbidity = Literal[
    "AIDS/HIV", "Cerebrovascular disease", "Chronic kidney disease",
    "Chronic pulmonary disease, including COPD", "Congestive heart failure", "Dementia",
    "Diabetes", "Hemiplegia or paraplegia", "Malignancy", "Mild liver disease",
    "Moderate or severe liver disease", "Peptic ulcer disease", "Peripheral vascular disease",
    "Rheumatic/connective-tissue disease",
]


class Ecg(BaseModel):
    st_elevation: bool = False
    st_depression: bool = False
    t_inverted: bool = False
    q_pathological: bool = False


class Symptoms(BaseModel):
    chest_discomfort: bool = False
    radiation: bool = False
    sweating: bool = False
    cough_or_fever: bool = False


class ClinicalInput(BaseModel):
    """Everything is limited to the first 6 hours after presentation."""

    age: Optional[float] = Field(None, ge=0, le=120, description="years; null = unknown (imputed)")
    sex: Optional[Literal["M", "F"]] = None
    comorbidities: list[Comorbidity] = []
    prior_ischemic_heart_disease: bool = Field(False, description="prior MI, stent, PCI, CABG, CAD or IHD")
    troponin_ng_l: list[float] = Field([], description="results in collection order; empty = not measured")
    ecg: Optional[Ecg] = Field(None, description="null = no ECG done")
    symptoms: Symptoms = Symptoms()
    resp_rate_first: Optional[float] = Field(None, ge=0, le=80, description="first respiratory rate; null = imputed")


class Contribution(BaseModel):
    feature: str
    value: float
    log_odds: float = Field(description="weight * (value - training mean) / training sd; positive raises risk")


class ModelInfo(BaseModel):
    kind: Literal["approved", "mock"] = "approved"
    version: Optional[str] = None
    name: str
    target: str
    window_hours: float
    n_features: int
    training: dict
    source: str = Field(description="file the model was loaded from")


class Interval(BaseModel):
    """How much the estimate would move if the model were refit on resampled training data.
    It is not a range for this patient's outcome and does not cover missing or wrong inputs."""

    level: float
    low: float
    high: float
    method: str
    n_resamples: int


class PredictResponse(BaseModel):
    linear_predictor: Optional[float] = Field(None, description="Full score before applying the logistic function")
    model_status: Literal["ready", "pending"]
    model: Optional[ModelInfo] = None
    probability: Optional[float] = None
    interval: Optional[Interval] = Field(None, description="null when the model file has no bootstrap section")
    prevalence: Optional[float] = Field(None, description="MI rate in the training data")
    features: dict[str, Optional[float]] = Field({}, description="the model inputs derived from the request")
    imputed: list[str] = Field([], description="features that were unknown and replaced by the training median")
    contributions: list[Contribution] = Field([], description="sorted by absolute size")
    warnings: list[str] = []


class ExtractRequest(BaseModel):
    note_text: str
    encounter_id: Optional[str] = Field(None, description="if the coded tables hold this encounter, their values replace the note's")
    patient_id: Optional[str] = Field(None, description="chart (FHIR) patient id; sex is taken from the patient record when it has one")


class ExtractResponse(BaseModel):
    extraction: ExtractionResult
    model_input: ClinicalInput = Field(description="proposed /predict body built from the facts; review before sending")
    mapping_notes: list[str] = []
    input_sources: dict[str, str] = Field({}, description="inputs that did not come from the note: field -> where the value came from")


class UpdateRequest(BaseModel):
    facts: list[Fact]
    new_note: str
    encounter_id: Optional[str] = None
    patient_id: Optional[str] = None


class UpdateResponse(BaseModel):
    update: UpdateResult
    model_input: ClinicalInput
    mapping_notes: list[str] = []
    input_sources: dict[str, str] = {}


class Passage(BaseModel):
    id: str
    url: str
    title: str
    publisher: str = Field(description="site the passage came from")
    published_date: Optional[str] = None
    text: str = Field(description="verbatim excerpt from the page")
    relevance: float = Field(description="Cohere rerank score for the query; not clinical certainty")
    status: Literal["external_not_reviewed"] = "external_not_reviewed"


class EvidenceRequest(BaseModel):
    facts: list[Fact] = Field(default_factory=list, max_length=200)
    question: str = Field(min_length=5, max_length=300, description="the clinical question; no names, dates or identifiers")
    model_input: Optional[ClinicalInput] = Field(None, description="findings added to the query in general terms")
    top_n: int = Field(5, ge=1, le=10)


class EvidenceResponse(BaseModel):
    query: str = Field(description="exactly what was sent to the search service")
    passages: list[Passage]
    warnings: list[str] = []


class ReviewItem(BaseModel):
    id: str
    title: str
    review_question: str
    why_it_applies: str = Field("", description="only from the older facts-only drafter; the current drafter does not explain")
    findings: list[str] = Field([], description="text of the cited stated findings and context entries, copied by code")
    guideline_quote: str = Field("", description="copied word for word from the passage in quote_passage_id; checked in code. "
                                                 "Empty only for items from the older facts-only drafter")
    quote_passage_id: str = Field("", description="the cited passage the quote was found in")
    context_ids: list[str] = Field([], description="cited context entry ids (any layer: f*, m-*, g*, h-*, c*, x*) and stated-finding ids (s-*)")
    fact_ids: list[str] = Field([], description="the cited ids that are today's note facts; kept for older clients")
    passage_ids: list[str]
    unresolved: list[str] = Field(description="what is still needed before acting on it")
    status: Literal["draft_for_clinician_review"] = "draft_for_clinician_review"


class StatedFinding(BaseModel):
    """A finding written by code from the confirmed model input, never by the language model."""

    id: str = Field(description="s-troponin, s-ecg, s-symptoms")
    text: str


class ReviewRequest(BaseModel):
    facts: list[Fact] = Field(default_factory=list, max_length=200)
    passages: list[Passage]
    model_input: Optional[ClinicalInput] = Field(None, description="the confirmed model input; required for the context-based drafter")
    patient_id: Optional[str] = Field(None, description="chart to look up; null = no chart history")


class ReviewResponse(BaseModel):
    items: list[ReviewItem]
    dropped: list[str] = Field([], description="drafted items removed by the checks, each with the reason")
    reason: str = Field("", description="why there are no items, when there are none")
    stated_findings: list[StatedFinding] = Field([], description="the code-written findings the drafter was given")
    status: Literal["draft_for_clinician_review"] = "draft_for_clinician_review"


class ChartItem(BaseModel):
    """One past record from the chart. History is context: it is never a model input."""

    id: str = Field(description="h-<FHIR resource id>")
    kind: Literal["condition", "lab", "ecg", "report", "encounter"]
    label: str
    value: Optional[float] = None
    unit: str = ""
    text: str = Field("", description="report conclusion or visit reason, as recorded")
    date: Optional[str] = Field(None, description="YYYY-MM-DD")
    date_meaning: str = Field("", description="what the date is: collected, performed, recorded since, visit date")
    source: str = Field(description="FHIR reference, e.g. Observation/trop-2025-12")


class ChartHistory(BaseModel):
    patient_id: str
    transport: Literal["mcp", "local"] = Field(description="mcp = fetched through the chart MCP server; local = read in-process")
    fictional: bool = Field(False, description="true when the records are tagged as invented demo data")
    sex: Optional[Literal["M", "F"]] = Field(None, description="from the Patient resource's gender (male/female only)")
    items: list[ChartItem]
    warnings: list[str] = []


class CrossCheck(BaseModel):
    """Chart problem list against today's model input. Reported for review; never applied automatically."""

    id: str
    status: Literal["agrees", "chart_only", "input_only"]
    topic: str
    detail: str
    chart_item_ids: list[str] = []


class ContextEntry(BaseModel):
    id: str = Field(description="what a model cites: f* note fact, m-* model, g* gap, h-* chart history, c* then-and-now, x* cross-check")
    layer: Literal["today_note", "model", "gap", "chart_history", "then_and_now", "cross_check"]
    text: str


class ContextRequest(BaseModel):
    model_input: ClinicalInput
    facts: list[Fact] = Field([], description="verified facts from /extract or /update; optional")
    patient_id: Optional[str] = Field(None, description="chart to look up; null = no chart history")


class CaseContext(BaseModel):
    """Everything known about the case in one place, each line with an id and a layer."""

    patient_id: Optional[str] = None
    entries: list[ContextEntry]
    prompt_text: str = Field(description="the entries rendered as the text block given to a Cohere model")
    prediction: PredictResponse
    chart: Optional[ChartHistory] = None
    cross_check: list[CrossCheck] = []
    warnings: list[str] = []


class BriefPoint(BaseModel):
    text: str
    cites: list[str] = Field(description="context entry ids that support the sentence")


class BriefResponse(BaseModel):
    headline: str
    points: list[BriefPoint]
    open_questions: list[BriefPoint]
    dropped: list[str] = Field([], description="drafted sentences removed: unknown citation, or a percentage not in the context")
    status: Literal["draft_for_clinician_review"] = "draft_for_clinician_review"
    context: CaseContext


class Health(BaseModel):
    model_selection: Literal["approved", "mock", "unavailable"] = "approved"
    model_version: Optional[str] = None
    status: Literal["ok"] = "ok"
    model_status: Literal["ready", "pending"]
    model_source: Optional[str] = None
    cohere_configured: bool
    exa_configured: bool = False
    chart_source: Literal["mcp", "local"] = "mcp"
