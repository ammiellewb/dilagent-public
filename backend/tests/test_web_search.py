"""Offline tests for the on-demand web search: the HTTP call and the Cohere client are faked."""

from __future__ import annotations

import json
from types import SimpleNamespace as NS

import httpx
import pytest

from backend import web_search as ws
from backend.schemas import ClinicalInput
from backend.web_search import WebSearchRequest

FINDINGS = dict(age=66, sex="F", troponin_ng_l=[1850, 1320],
                ecg=dict(t_inverted=True, q_pathological=True),
                comorbidities=["Chronic kidney disease", "Diabetes"], symptoms=dict(sweating=True))


def _long(word: str, n: int = 40) -> str:
    return " ".join(f"Sentence {i} about {word} and troponin interpretation in adults." for i in range(n))


class FakeHttp:
    """Stands in for httpx.post and records every call."""

    def __init__(self, pages=None, raises=None, status=200):
        self.pages, self.raises, self.status, self.calls = pages or [], raises, status, []

    def __call__(self, url, headers=None, json=None, timeout=None):
        self.calls.append({"url": url, "headers": headers, "json": json, "timeout": timeout})
        if self.raises:
            raise self.raises
        request = httpx.Request("POST", url)
        return httpx.Response(self.status, json={"results": self.pages}, request=request)


class FakeRerank:
    """Scores a chunk high when it holds the word 'kidney'."""

    def __init__(self, high=0.9, low=0.05):
        self.high, self.low, self.calls = high, low, []

    def rerank(self, model, query, documents, top_n):
        self.calls.append({"model": model, "query": query, "documents": documents})
        return NS(results=[NS(index=i, relevance_score=(self.high if "kidney" in d else self.low) - i / 1000)
                           for i, d in enumerate(documents)])


@pytest.fixture(autouse=True)
def _configured(monkeypatch):
    monkeypatch.setattr(ws, "_exa_key", lambda: "test-key")
    monkeypatch.setattr(ws, "relevance_floor", lambda: 0.3)
    ws._cache.clear()


PAGES = [
    {"url": "https://www.ahajournals.org/doi/x", "title": "A", "text": _long("kidney"), "publishedDate": "2018-09-25T00:00:00.000Z"},
    {"url": "https://evil.example.com/x", "title": "B", "text": _long("kidney")},
    {"url": "https://pmc.ncbi.nlm.nih.gov/articles/1/", "title": "C", "text": _long("kidney")},
]


def test_result_outside_allow_list_is_discarded():
    http = FakeHttp(PAGES + [{"url": "https://ahajournals.org.evil.com/x", "title": "D", "text": _long("kidney")},
                             {"url": "http://www.ahajournals.org/plain", "title": "E", "text": _long("kidney")}])
    r = ws.search_web(WebSearchRequest(question="How does kidney disease affect troponin?", top_n=8),
                      client=FakeRerank(), http=http)
    assert r.passages
    assert {p.publisher for p in r.passages} == {"www.ahajournals.org", "pmc.ncbi.nlm.nih.gov"}
    assert all(p.url.startswith("https://") for p in r.passages)
    assert any("discarded 3 result(s)" in w for w in r.warnings)
    assert all(p.status == "external_not_reviewed" for p in r.passages)
    assert r.label == "External, not reviewed" and r.source == "web_search"
    assert r.passages[0].published_date == "2018-09-25"
    assert http.calls[0]["json"]["includeDomains"] == ws.ALLOWED_DOMAINS
    assert http.calls[0]["headers"] == {"x-api-key": "test-key"}


def test_allow_list_is_short_and_has_no_general_sites():
    assert len(ws.ALLOWED_DOMAINS) <= 8
    assert "academic.oup.com" not in ws.ALLOWED_DOMAINS
    assert ws._allowed("https://www.onlinecjc.ca/article/1") and not ws._allowed("https://en.wikipedia.org/wiki/Troponin")


def test_identifiers_are_removed_from_the_query():
    http = FakeHttp(PAGES)
    req = WebSearchRequest(
        question="Mr. Shah, born 1961-03-04, record 4455667788: for Arjun what is the role of serial troponin "
                 "testing in kidney disease? Card 9876543210, call 416-555-0199 or a.shah@example.com",
        redact=["Arjun Shah"], model_input=ClinicalInput(**FINDINGS))
    r = ws.search_web(req, client=FakeRerank(), http=http)
    for leaked in ("Shah", "shah", "Arjun", "1961", "03-04", "4455667788", "9876543210", "555", "example.com", "Mr"):
        assert leaked not in r.query, leaked
    assert "what is the role of serial troponin testing in kidney disease?" in r.query
    assert {"redact_term", "name", "date", "record_number", "long_number", "phone", "email"} == set(r.removed)
    # categories only: the response never repeats what was removed
    dumped = r.model_dump_json()
    assert "Shah" not in dumped and "4455667788" not in dumped and "1961" not in dumped
    # findings come from the structured input
    assert "falling high-sensitivity troponin (1850 to 1320 ng/L)" in r.query and "chronic kidney disease" in r.query
    assert http.calls[0]["json"]["query"] == r.query


@pytest.mark.parametrize("question, category, gone", [
    ("Troponin for Ms Okafor with kidney disease?", "name", "Okafor"),
    ("Dr. Anna Lee asked about troponin in kidney disease", "name", "Lee"),
    ("Troponin trend since 4 March 2024 in kidney disease?", "date", "March"),
    ("Troponin trend since 03/04/2024 in kidney disease?", "date", "2024"),
    ("DOB 1961, troponin in kidney disease?", "date", "1961"),
    ("Health card 1234-567-890-AB troponin in kidney disease?", "record_number", "567"),
    ("MRN: A1234567 troponin in kidney disease?", "record_number", "A1234567"),
    ("Call (416) 555-0199 about troponin in kidney disease", "phone", "0199"),
])
def test_scrub_patterns(question, category, gone):
    text, removed = ws.scrub(question)
    assert category in removed and gone not in text
    assert "troponin" in text.lower() and "kidney disease" in text


def test_scrub_keeps_clinical_numbers_and_question_words():
    q = "Is a troponin of 1850 then 1320 ng/L at 3 hours in a 66 year old consistent with the 2018 definition?"
    assert ws.scrub(q) == (q, [])
    text, removed = ws.scrub("Mr. Shah What does a falling troponin mean?")
    assert text == "What does a falling troponin mean?" and removed == ["name"]
    assert ws.scrub("Shah's troponin and SHAH again", ["shah"])[0] == "troponin and again"


def test_question_with_nothing_left_is_refused_without_a_call():
    http = FakeHttp(PAGES)
    with pytest.raises(ws.QuestionRejected) as e:
        ws.search_web(WebSearchRequest(question="Mr. Shah 1961-03-04 4455667788"), client=FakeRerank(), http=http)
    assert e.value.code == "question_rejected" and e.value.http_status == 422
    assert http.calls == []


def test_only_the_scrubbed_query_leaves_the_machine():
    import inspect

    # no way to pass the note: neither the function nor the request has a field for it
    assert list(inspect.signature(ws.search_web).parameters) == ["req", "client", "http"]
    assert set(WebSearchRequest.model_fields) == {"question", "model_input", "redact", "top_n"}
    http = FakeHttp(PAGES)
    r = ws.search_web(WebSearchRequest(question="Mr. Shah: troponin in kidney disease?", redact=["Arjun"],
                                       model_input=ClinicalInput(**FINDINGS)), client=FakeRerank(), http=http)
    assert len(http.calls) == 1
    call = http.calls[0]
    assert call["url"] == ws.EXA_URL
    assert call["json"] == {"query": r.query, "numResults": ws.PAGES, "includeDomains": ws.ALLOWED_DOMAINS,
                            "contents": {"text": {"maxCharacters": ws.CHUNK_CHARS * ws.CHUNKS_PER_PAGE}}}
    body = json.dumps(call["json"])
    assert "Shah" not in body and "Arjun" not in body and "66" not in body  # no name, no exact age


def test_no_key_gives_typed_error_and_no_http_call(monkeypatch):
    monkeypatch.setattr(ws, "_exa_key", lambda: "")
    http, rerank = FakeHttp(PAGES), FakeRerank()
    with pytest.raises(ws.WebSearchNotConfigured) as e:
        ws.search_web(WebSearchRequest(question="troponin in kidney disease?"), client=rerank, http=http)
    assert e.value.code == "exa_not_configured" and e.value.http_status == 503
    assert isinstance(e.value, ws.WebSearchError)
    assert http.calls == [] and rerank.calls == []


def test_http_error_and_timeout_are_typed_and_do_not_leak_the_key():
    req = WebSearchRequest(question="troponin in kidney disease?")
    with pytest.raises(ws.WebSearchUpstreamError) as e:
        ws.search_web(req, client=FakeRerank(), http=FakeHttp(status=429))
    assert e.value.code == "exa_error" and "429" in e.value.message and "test-key" not in str(e.value)
    with pytest.raises(ws.WebSearchTimeout) as e:
        ws.search_web(req, client=FakeRerank(), http=FakeHttp(raises=httpx.ReadTimeout("slow")))
    assert e.value.code == "exa_timeout" and e.value.http_status == 504
    with pytest.raises(ws.WebSearchUpstreamError):
        ws.search_web(req, client=FakeRerank(), http=FakeHttp(raises=httpx.ConnectError("down")))


def test_rerank_failure_is_typed():
    class Broken:
        def rerank(self, **kw):
            raise RuntimeError("secret detail")

    with pytest.raises(ws.RerankError) as e:
        ws.search_web(WebSearchRequest(question="troponin in kidney disease?"), client=Broken(), http=FakeHttp(PAGES))
    assert "secret detail" not in e.value.message


def test_relevance_floor_can_leave_nothing():
    pages = [{"url": "https://www.ahajournals.org/doi/y", "title": "Liver", "text": _long("liver")}]
    r = ws.search_web(WebSearchRequest(question="troponin in kidney disease?"), client=FakeRerank(), http=FakeHttp(pages))
    assert r.passages == [] and r.relevance_floor == 0.3
    assert any("nothing relevant enough" in w for w in r.warnings)
    # mixed: only the chunks above the floor come back
    mixed = pages + [PAGES[0]]
    r = ws.search_web(WebSearchRequest(question="troponin in kidney disease?", top_n=8), client=FakeRerank(), http=FakeHttp(mixed))
    assert r.passages and all(p.relevance >= 0.3 and "kidney" in p.text for p in r.passages)


def test_no_results_gives_a_warning_and_no_rerank_call():
    rerank = FakeRerank()
    r = ws.search_web(WebSearchRequest(question="troponin in kidney disease?"), client=rerank, http=FakeHttp([]))
    assert r.passages == [] and rerank.calls == [] and any("no usable passages" in w for w in r.warnings)


def test_at_most_two_chunks_per_url_and_top_n():
    assert len(ws._chunks(PAGES[0]["text"])) > 2
    rerank = FakeRerank()
    r = ws.search_web(WebSearchRequest(question="troponin in kidney disease?", top_n=8), client=rerank, http=FakeHttp(PAGES))
    urls = [p.url for p in r.passages]
    assert len(r.passages) == 4 and all(urls.count(u) == 2 for u in set(urls))
    assert [p.relevance for p in r.passages] == sorted((p.relevance for p in r.passages), reverse=True)
    assert len({p.id for p in r.passages}) == 4 and all(p.id.startswith("w-") for p in r.passages)
    assert rerank.calls[0]["query"] == r.question  # reranked against the scrubbed question
    r = ws.search_web(WebSearchRequest(question="troponin in kidney disease?", top_n=1), client=FakeRerank(), http=FakeHttp(PAGES))
    assert len(r.passages) == 1


def test_request_limits():
    from pydantic import ValidationError

    for bad in (dict(question="hey"), dict(question="x" * 301), dict(question="troponin?", top_n=0),
                dict(question="troponin?", top_n=9)):
        with pytest.raises(ValidationError):
            WebSearchRequest(**bad)
    assert WebSearchRequest(question="troponin?").top_n == 4
