"""Verified excerpts from the public ACC pathway."""

import re
from hashlib import sha1
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from backend.evidence import rerank_model

ARTICLE_URL = "https://pmc.ncbi.nlm.nih.gov/articles/PMC10691881/"
ARTICLE = "2022 ACC Expert Consensus Decision Pathway"
COLLECTION_VERSION = "acc-2022-mi-context-v1"
TOPIC = re.compile(r"\b(?:troponin|kidney disease|ckd|renal dysfunction|myocardial injury)\b", re.I)

# Verbatim excerpts checked against NCBI BioC document 10691881, sections 5.4.4 and 5.7.
# These are reference passages, not local clinical advice or a cached answer.
EXCERPTS = (
    ("Patients with chronic kidney disease",
     "Evaluating patients with kidney dysfunction who present with chest pain is a particular challenge "
     "because elevations in hs-cTn above the 99th percentile URL are very common. Data in this group "
     "are limited, as most studies have specifically excluded patients with end-stage kidney disease."),
    ("Classification of myocardial injury",
     "Increased implementation of hs-cTn assays will lead to more frequent detection of elevated cTn "
     "concentrations among patients presenting with possible ACS, with many elevations unrelated to MI. "
     "Appreciating this, the latest iteration of the Universal Definition of MI introduced the term "
     "myocardial injury to reflect the detection of any cTn concentration above the 99th percentile URL."),
)


def linked_guideline_pages(question: str) -> list[dict]:
    if not TOPIC.search(question):
        return []
    return [{"text": text, "title": f"{ARTICLE} · {heading}", "url": ARTICLE_URL}
            for heading, text in EXCERPTS]


class EvidenceSpan(BaseModel):
    model_config = ConfigDict(extra="forbid")
    start: int = Field(ge=0)
    end: int = Field(gt=0)
    text: str


class GuidelineReference(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str
    version: Literal["acc-2022-mi-context-v1"] = COLLECTION_VERSION
    title: str
    url: str
    text: str
    relevant_span: EvidenceSpan | None = None


def guideline_collection() -> dict[str, GuidelineReference]:
    refs = [
        GuidelineReference(id="p-" + sha1((ARTICLE_URL + text).encode()).hexdigest()[:8],
                           title=f"{ARTICLE} · {heading}", url=ARTICLE_URL, text=text)
        for heading, text in EXCERPTS
    ]
    return {ref.id: ref for ref in refs}


def _exact_span(text: str, result) -> EvidenceSpan | None:
    for span in getattr(result, "relevant_spans", None) or []:
        start, end = getattr(span, "start", None), getattr(span, "end", None)
        if (type(start) is int and type(end) is int and 0 <= start < end <= len(text)
                and getattr(span, "text", text[start:end]) == text[start:end]):
            return EvidenceSpan(start=start, end=end, text=text[start:end])
    return None


async def rank_guidelines(client, query: str) -> tuple[list[GuidelineReference], str, str | None]:
    """Rerank public exact passages. Provider errors leave the curated passage path usable."""
    references = list(guideline_collection().values())
    model = rerank_model()
    kwargs = {"model": model, "query": query, "documents": [r.text for r in references],
              "top_n": len(references), "request_options": {"timeout_in_seconds": 4}}
    version = re.search(r"\b(?:rerank-)?v(\d+)", model)
    supports_spans = version is not None and int(version.group(1)) >= 5
    try:
        if supports_spans:
            try:
                results = await client.rerank(**kwargs, relevant_spans={"mode": "enabled", "max_spans": 1})
            except Exception as exc:
                if not isinstance(exc, TypeError) and getattr(exc, "status_code", None) not in (400, 422):
                    raise
                results = await client.rerank(**kwargs)
        else:
            results = await client.rerank(**kwargs)
        indices = [r.index for r in results.results]
        if sorted(indices) != list(range(len(references))):
            return references, "curated_passages", None
        ranked = [references[r.index].model_copy(update={
            "relevant_span": _exact_span(references[r.index].text, r),
        }) for r in results.results]
    except Exception:
        return references, "curated_passages", None
    mode = "reranked_spans" if any(ref.relevant_span for ref in ranked) else "reranked_passages"
    return ranked, mode, model
