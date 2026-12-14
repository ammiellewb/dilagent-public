"""On-demand web search for clinical questions the closed guideline library did not answer.

Never the default path: it runs only when a caller asks for it. Exa searches an allow-list
of guideline bodies, society journals and PubMed Central; Cohere reranks the excerpts.

What leaves the machine is one query: the physician's question after scrubbing, plus a
general description of the structured findings. This module has no parameter for the note
text. Names, dates, record numbers, emails and phone numbers are removed from the question
before it is sent. Everything returned is marked external and not reviewed.
"""

from __future__ import annotations

import hashlib
import re
from typing import Callable, Literal, Optional
from urllib.parse import urlparse

from pydantic import BaseModel, Field

from backend.evidence import _setting, describe_findings, rerank_model
from backend.schemas import ClinicalInput, Passage

EXA_URL = "https://api.exa.ai/search"
# Guideline bodies, their society journals, and PubMed Central. Nothing else.
ALLOWED_DOMAINS = [
    "ccs.ca",                 # Canadian Cardiovascular Society (guidelines)
    "onlinecjc.ca",           # Canadian Journal of Cardiology (CCS journal)
    "ahajournals.org",        # American Heart Association journals (Circulation, ...)
    "acc.org",                # American College of Cardiology (guidelines)
    "jacc.org",               # Journal of the American College of Cardiology
    "escardio.org",           # European Society of Cardiology (guidelines)
    "pmc.ncbi.nlm.nih.gov",   # PubMed Central
]
PAGES, CHUNK_CHARS, CHUNKS_PER_PAGE, PER_URL = 6, 900, 8, 2
TIMEOUT_S = 40
MIN_QUESTION = 5
DEFAULT_RELEVANCE_FLOOR = 0.30
LABEL = "External, not reviewed"
_CACHE_MAX = 64
_cache: dict[tuple, "WebSearchResponse"] = {}


# --------------------------------------------------------------------------- models

class WebSearchRequest(BaseModel):
    question: str = Field(min_length=5, max_length=300, description="the unanswered clinical question; scrubbed before it is sent")
    model_input: Optional[ClinicalInput] = Field(None, description="structured findings, added to the query in general terms")
    redact: list[str] = Field(default_factory=list, max_length=20,
                              description="terms to remove from the question, e.g. the patient's name")
    top_n: int = Field(4, ge=1, le=8)


class WebSearchResponse(BaseModel):
    query: str = Field(description="exactly what was sent to the search service")
    question: str = Field(description="the question after scrubbing; used for reranking")
    removed: list[str] = Field([], description="categories of text removed from the question, never the text itself")
    passages: list[Passage] = Field(description="every passage has status external_not_reviewed")
    warnings: list[str] = []
    source: Literal["web_search"] = "web_search"
    label: Literal["External, not reviewed"] = LABEL
    allowed_domains: list[str] = Field(default_factory=lambda: list(ALLOWED_DOMAINS))
    relevance_floor: float = Field(description="passages scoring below this were not returned")


# --------------------------------------------------------------------------- errors

class WebSearchError(Exception):
    """Base class. `code` is stable for the frontend; `http_status` is a suggested API status."""

    code = "web_search_failed"
    http_status = 502

    def __init__(self, message: str):
        super().__init__(message)
        self.message = message


class QuestionRejected(WebSearchError):
    code, http_status = "question_rejected", 422


class WebSearchNotConfigured(WebSearchError):
    code, http_status = "exa_not_configured", 503


class WebSearchTimeout(WebSearchError):
    code, http_status = "exa_timeout", 504


class WebSearchUpstreamError(WebSearchError):
    code, http_status = "exa_error", 502


class RerankError(WebSearchError):
    code, http_status = "rerank_error", 502


# --------------------------------------------------------------------------- scrubbing

_MONTH = (r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|"
          r"sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?")
_BIRTH = r"(?:(?:born(?:\s+(?:on|in))?|d\.?o\.?b\.?|date\s+of\s+birth)\s*:?\s*)"
_DATE = re.compile(
    rf"{_BIRTH}?(?:"
    r"\b\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\b"                              # 1961-03-04
    r"|\b\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}\b"                           # 04/03/1961
    rf"|\b\d{{1,2}}(?:st|nd|rd|th)?\s+{_MONTH}(?:,?\s+\d{{4}})?(?![a-z])"   # 4 March 1961
    rf"|\b{_MONTH}\s+\d{{1,2}}(?:st|nd|rd|th)?(?:,?\s+\d{{4}})?\b"         # March 4, 1961
    rf"|\b{_MONTH}\s+\d{{4}}\b"                                         # March 1961
    r")"
    rf"|{_BIRTH}\d{{4}}\b",                                              # born 1961
    re.I,
)
_EMAIL = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
_RECORD = re.compile(
    r"\b(?:mrn|hcn|ohip|phn|health\s+card|medical\s+record|record|chart|patient\s+id|encounter)"
    r"\s*(?:number|num|no\.?|id)?\s*[:#]?\s*(?=[A-Z0-9-]{4,})[A-Z0-9-]*\d[A-Z0-9-]*", re.I)
_LONG_NUMBER = re.compile(r"(?<![\w.])\d{6,}(?!\w)")
_PHONE = re.compile(r"(?<![\w.])(?:\+?\d{1,2}[\s.-]?)?(?:\(\d{3}\)\s?|\d{3}[\s.-])\d{3}[\s.-]\d{4}(?!\w)")
_GROUPED_NUMBER = re.compile(r"(?<![\w.])\d+(?:-\d+)+(?:-[A-Z]{1,2})?(?!\w)")
# A capitalised word after the name that is really the start of the question, not a surname.
_NOT_A_NAME = (r"(?!(?:What|How|Why|When|Where|Which|Who|Is|Are|Was|Does|Do|Did|Should|Can|Could|Would|Will|Has|Have|"
               r"Had|With|And|The|In|On|At|For|Of|Troponin|High|Chest|No|Not|Any)\b)(?![A-Z]{2,}\b)")
_HONORIFIC = re.compile(
    r"\b(?:Mr|Mrs|Ms|Miss|Mx|Dr|Prof|Mister|Madam|Sir)\b\.?\s+"
    rf"[A-Z][\w’'-]*(?:\s+{_NOT_A_NAME}[A-Z][\w’'-]*)?(?:['’]s\b)?")


def scrub(question: str, redact: Optional[list[str]] = None) -> tuple[str, list[str]]:
    """Remove identifiers from a question. Returns the cleaned text and the categories removed."""
    text, removed = re.sub(r"\s+", " ", question).strip(), []

    def strip(pattern: re.Pattern, category: str, keep: Optional[Callable[[re.Match], bool]] = None) -> None:
        nonlocal text
        hit = False

        def repl(m: re.Match) -> str:
            nonlocal hit
            if keep and keep(m):
                return m.group(0)
            hit = True
            return " "

        text = pattern.sub(repl, text)
        if hit and category not in removed:
            removed.append(category)

    # Emails and "Mr. Shah" go first, while they are still intact; then the caller's terms:
    # each whole term, then each word of a multi-word term ("Arjun Shah" -> "Shah").
    strip(_EMAIL, "email")
    strip(_HONORIFIC, "name")
    terms = []
    for term in redact or []:
        term = term.strip()
        terms += [term] + [w for w in re.split(r"\s+", term) if len(w) >= 3]
    for term in sorted({t for t in terms if len(t) >= 2}, key=len, reverse=True):
        strip(re.compile(rf"(?<!\w){re.escape(term)}(?!\w)(?:['’]s\b)?", re.I), "redact_term")
    strip(_DATE, "date")
    strip(_RECORD, "record_number")
    strip(_PHONE, "phone")
    strip(_LONG_NUMBER, "long_number")
    strip(_GROUPED_NUMBER, "long_number", keep=lambda m: sum(ch.isdigit() for ch in m.group(0)) < 8)

    text = re.sub(r"\(\s*\)", " ", text)
    text = re.sub(r"\s+", " ", text)
    text = re.sub(r"\s+([,;:.?!])", r"\1", text)
    text = re.sub(r"(?:[,;:]\s*)+([,;:.?!])", r"\1", text)       # ", , :" left behind by removals
    text = re.sub(r"^[\s,;:.\-]+", "", text).strip()
    return text, removed


def build_query(question: str, x: Optional[ClinicalInput]) -> str:
    """`question` must already be scrubbed. Findings come from the structured input only."""
    return f"{question} Patient findings: {describe_findings(x)}." if x else question


# --------------------------------------------------------------------------- search + rerank

def _exa_key() -> str:
    return _setting("EXA_API_KEY")


def relevance_floor() -> float:
    try:
        return float(_setting("WEB_SEARCH_MIN_RELEVANCE", str(DEFAULT_RELEVANCE_FLOOR)))
    except ValueError:
        return DEFAULT_RELEVANCE_FLOOR


def _exa_search(query: str, key: str, http=None) -> list[dict]:
    """One POST. The body holds the query, the allow-list and size limits; nothing else."""
    import httpx

    body = {"query": query, "numResults": PAGES, "includeDomains": list(ALLOWED_DOMAINS),
            "contents": {"text": {"maxCharacters": CHUNK_CHARS * CHUNKS_PER_PAGE}}}
    try:
        r = (http or httpx.post)(EXA_URL, headers={"x-api-key": key}, json=body, timeout=TIMEOUT_S)
        r.raise_for_status()
        data = r.json()
    except httpx.TimeoutException:
        raise WebSearchTimeout(f"the search service did not answer within {TIMEOUT_S} s") from None
    except httpx.HTTPStatusError as e:  # never include request headers: they hold the key
        raise WebSearchUpstreamError(f"the search service returned HTTP {e.response.status_code}") from None
    except httpx.HTTPError as e:
        raise WebSearchUpstreamError(f"could not reach the search service ({type(e).__name__})") from None
    except ValueError:
        raise WebSearchUpstreamError("the search service returned a response that is not JSON") from None
    results = data.get("results", []) if isinstance(data, dict) else []
    return [p for p in results if isinstance(p, dict)]


def _allowed(url: str) -> bool:
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    return parsed.scheme == "https" and any(host == d or host.endswith("." + d) for d in ALLOWED_DOMAINS)


def _chunks(text: str) -> list[str]:
    """Split page text into excerpts of about CHUNK_CHARS at sentence ends."""
    sentences = re.split(r"(?<=[.!?])\s+", re.sub(r"\s+", " ", text).strip())
    out, cur = [], ""
    for s in sentences:
        if cur and len(cur) + len(s) > CHUNK_CHARS:
            out.append(cur)
            cur = ""
        cur = f"{cur} {s}".strip()
    if len(cur) > 80:
        out.append(cur)
    return out[:CHUNKS_PER_PAGE]


def search_web(req: WebSearchRequest, client=None, http=None) -> WebSearchResponse:
    """`client` is a Cohere client (for rerank) and `http` replaces httpx.post; both are for tests."""
    question, removed = scrub(req.question, req.redact)
    if len(question) < MIN_QUESTION:
        raise QuestionRejected("nothing searchable is left of the question after removing identifiers; "
                               "rephrase it as a general clinical question")
    query = build_query(question, req.model_input)
    key = _exa_key()
    if not key:
        raise WebSearchNotConfigured("web search is not configured: EXA_API_KEY is not set on the server")
    floor = relevance_floor()
    live = client is None and http is None
    cache_key = (query, req.top_n, floor)
    if live and cache_key in _cache:
        return _cache[cache_key].model_copy(update={"removed": removed}, deep=True)

    warnings, candidates, outside = [], [], 0
    for page in _exa_search(query, key, http):
        url = page.get("url") or ""
        if not _allowed(url):
            outside += 1
            continue
        for chunk in _chunks(page.get("text") or ""):
            candidates.append({"url": url, "title": page.get("title") or url, "text": chunk,
                               "published_date": (page.get("publishedDate") or "")[:10] or None})
    if outside:
        warnings.append(f"discarded {outside} result(s) from sites outside the allowed list")

    passages: list[Passage] = []
    if not candidates:
        warnings.append("no usable passages found on the allowed sites")
    else:
        if client is None:
            from extraction.config import get_client
            client = get_client()
        try:
            ranked = client.rerank(model=rerank_model(), query=question,
                                   documents=[c["text"] for c in candidates], top_n=len(candidates))
        except Exception as e:  # the Cohere SDK raises its own types; do not echo its message
            raise RerankError(f"reranking failed ({type(e).__name__})") from None
        per_url: dict[str, int] = {}
        for r in sorted(ranked.results, key=lambda r: -r.relevance_score):
            c = candidates[r.index]
            if r.relevance_score < floor or len(passages) == req.top_n:
                break
            if per_url.get(c["url"], 0) >= PER_URL:
                continue
            per_url[c["url"]] = per_url.get(c["url"], 0) + 1
            pid = "w-" + hashlib.sha1((c["url"] + c["text"]).encode()).hexdigest()[:8]
            passages.append(Passage(id=pid, publisher=urlparse(c["url"]).hostname or "",
                                    relevance=round(r.relevance_score, 4), status="external_not_reviewed", **c))
        if not passages:
            warnings.append(f"nothing relevant enough was found (best score below the floor of {floor:g}); "
                            "no passages are shown")

    result = WebSearchResponse(query=query, question=question, removed=removed, passages=passages,
                               warnings=warnings, relevance_floor=floor)
    if live:
        if len(_cache) >= _CACHE_MAX:
            _cache.pop(next(iter(_cache)))
        _cache[cache_key] = result
    return result
