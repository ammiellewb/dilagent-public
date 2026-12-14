"""/confidence/rate: ratings come back in order, a statement without sources is 0, overall is the mean."""

import json
from types import SimpleNamespace

from backend import confidence
from backend.confidence import RateRequest


class FakeClient:
    def __init__(self, ratings):
        self.ratings = ratings

    def chat(self, **kw):
        text = json.dumps({"ratings": self.ratings})
        return SimpleNamespace(message=SimpleNamespace(content=[SimpleNamespace(type="text", text=text)]))


def test_rates_in_order_and_overall_is_mean():
    req = RateRequest(statements=[{"text": "Troponin rose to 342.", "sources": ["troponin 342 ng/L"]},
                                  {"text": "CKD may contribute.", "sources": ["CKD raises troponin"]}])
    out = confidence.rate(req, FakeClient([{"index": 1, "confidence": 70, "reason": "partly"},
                                           {"index": 0, "confidence": 95, "reason": "stated"}]))
    assert [r.confidence for r in out.ratings] == [95, 70]
    assert out.overall == 82 and out.lowest == 70


def test_statement_without_sources_is_zero():
    req = RateRequest(statements=[{"text": "It is an MI.", "sources": []}])
    out = confidence.rate(req, FakeClient([{"index": 0, "confidence": 99, "reason": "sure"}]))
    assert out.ratings[0].confidence == 0 and out.overall == 0


def test_missing_rating_is_an_error():
    req = RateRequest(statements=[{"text": "a", "sources": ["a"]}, {"text": "b", "sources": ["b"]}])
    try:
        confidence.rate(req, FakeClient([{"index": 0, "confidence": 90, "reason": "x"}]))
    except ValueError:
        return
    raise AssertionError("expected ValueError")
