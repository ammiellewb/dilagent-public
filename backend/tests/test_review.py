"""Offline tests for the context-based review drafter: a fake Cohere client, no network."""

import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from backend import chart, context, evidence, model
from backend.schemas import ClinicalInput, Passage
from extraction.extract import Fact

FIXTURE = Path(__file__).parent / "fixtures" / "mi_model_rounded.json"
PASSAGE_TEXT = ("The CCS-AMI Classification describes damage to the heart muscle following an MI in four sequential "
                "and progressively severe stages. It is based on a strong body of evidence.")
QUOTE = "describes damage to the heart muscle following an MI in four sequential and progressively severe stages"
PASSAGE = Passage(id="p-1", url="https://ccs.ca/x", title="CCS-AMI classification", publisher="ccs.ca", text=PASSAGE_TEXT, relevance=0.3)
LOW = {"age": 34, "sex": "M", "troponin_ng_l": [3, 3], "ecg": {}, "symptoms": {"chest_discomfort": True}, "resp_rate_first": 14}
HIGH = {"age": 64, "sex": "M", "troponin_ng_l": [185, 342], "ecg": {"t_inverted": True, "q_pathological": True},
        "symptoms": {"sweating": True}, "resp_rate_first": 24}
FACTS = [Fact(id="f1", field="troponin", value="3", unit="ng/L", status="present", source_text="3 ng/L")]


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    monkeypatch.setenv("MODEL_PATH", str(FIXTURE))
    monkeypatch.setenv("CHART_SOURCE", "local")
    chart._cache.clear()


def build(x: dict, patient_id=None):
    return context.build(ClinicalInput(**x), FACTS, patient_id, model.load_artifact(FIXTURE), FIXTURE.name)


class FakeCohere:
    def __init__(self, items):
        self.items, self.calls = items, []

    def chat(self, **kwargs):
        self.calls.append(kwargs)
        text = json.dumps({"items": self.items})
        return SimpleNamespace(message=SimpleNamespace(content=[SimpleNamespace(type="text", text=text)]))


def item(heading="Staging after MI", why="The troponin values are flat.", quote=QUOTE, ids=("s-troponin", "f1"), passages=("p-1",),
         unresolved=()):
    return {"heading": heading, "review_question": "Is the quoted staging relevant here? " + why,
            "context_ids": list(ids), "passage_ids": list(passages), "guideline_quote": quote, "unresolved": list(unresolved)}


def draft(x, items, passages=(PASSAGE,), patient_id=None):
    fake = FakeCohere(items)
    r = evidence.draft_from_context(build(x, patient_id), list(passages), client=fake, model_input=ClinicalInput(**x))
    return r, fake


# ---- quote

def test_quote_not_in_passage_is_dropped_and_whitespace_differences_pass():
    spaced = QUOTE.replace(" in four ", "\n   in  four ")
    r, fake = draft(LOW, [item("verbatim"), item("spaced", quote=spaced),
                          item("paraphrase", quote="describes heart muscle damage in four progressively severe stages"),
                          item("one word", quote="Classification"),
                          item("joined", quote="following an MI. It is based on evidence about the heart")])
    assert [i.title for i in r.items] == ["verbatim", "spaced"]
    assert all(i.guideline_quote == QUOTE and i.quote_passage_id == "p-1" for i in r.items)
    assert "not word for word" in r.dropped[0] and "shorter than" in r.dropped[1] and len(r.dropped) == 3
    assert r.items[0].context_ids == ["s-troponin", "f1"] and r.items[0].fact_ids == ["f1"]
    assert r.items[0].status == "draft_for_clinician_review" and r.reason == ""
    sent = fake.calls[0]["messages"][1]["content"]
    assert "[s-troponin]" in sent and "[m-probability]" in sent and "[p-1]" in sent


def test_quote_must_come_from_a_cited_passage_and_dash_style_may_differ():
    other = PASSAGE.model_copy(update={"id": "p-2", "text": "CCS Stage 1 – No or minimal damage to the heart muscle."})
    assert evidence.find_quote("CCS Stage 1 - No or minimal damage", [other]) == ("p-2", "CCS Stage 1 – No or minimal damage")
    r, _ = draft(LOW, [item("wrong passage cited", passages=("p-2",))], passages=(PASSAGE, other))
    assert r.items == [] and "not word for word in a cited passage" in r.dropped[0] and "removed by the checks" in r.reason


# ---- troponin wording

@pytest.mark.parametrize("x", [HIGH, LOW])
@pytest.mark.parametrize("why, direction", [
    ("The patient has elevated troponin on both samples.", "high"),
    ("Troponin elevation on serial samples.", "high"),
    ("Troponin is above the upper reference limit.", "high"),
    ("Troponin is normal on both samples.", "low"),
    ("Troponin is not elevated.", "low"),
    ("Both troponin results are negative.", "low"),
])
def test_troponin_is_never_placed_against_a_reference_range(x, why, direction):
    """Dropped whatever the values are: 185 then 342 ng/L may not be called elevated, 3 then 3 ng/L may not be called normal."""
    r, _ = draft(x, [item(why=why), item("values and direction only", why="Troponin 185 then 342 ng/L, rising.")])
    assert [i.title for i in r.items] == ["values and direction only"]
    assert f"describes troponin as {direction}" in r.dropped[0]


def test_troponin_wording_ignores_other_subjects_and_directions():
    w = evidence.troponin_wording
    assert w("High-sensitivity troponin 185 then 342 ng/L, rising; the highest value was the second.") == []
    assert w("No ST elevation, and troponin rising from 185 to 342 ng/L with high blood pressure.") == []
    assert w("Troponin is flat. The ECG is normal.") == []
    assert [d for d, _ in w("Troponin elevation with a normal ECG")] == ["high"]
    assert [d for d, _ in w("troponin values exceed typical thresholds")] == ["high"]
    assert [d for d, _ in w("hs-cTnI is within the reference range")] == ["low"]


# ---- other guard rules

def test_invented_percentage_is_dropped_and_the_models_own_is_allowed():
    ctx = build(HIGH)
    own = f"{ctx.prediction.probability * 100:.1f}%"
    r, _ = draft(HIGH, [item("own number", why=f"The model estimate is {own}."),
                        item("invented", why="About 85% of such patients have an infarction."),
                        item("decimal", why="The probability of infarction is 0.85.")])
    assert [i.title for i in r.items] == ["own number"]
    assert "percentage not in the context" in r.dropped[0] and "probability in its own words" in r.dropped[1]


def test_unknown_or_missing_citations_are_dropped():
    r, _ = draft(LOW, [item("bad context id", ids=("f99",)), item("bad passage id", passages=("p-9",)),
                       item("no context", ids=()), item("no passage", passages=()), item("model layer", ids=("m-probability",))])
    assert [i.title for i in r.items] == ["model layer"] and len(r.dropped) == 4
    assert "unknown ids ['f99']" in r.dropped[0] and "cites no context entry" in r.dropped[2] and "cites no passage" in r.dropped[3]


def test_prose_that_speaks_for_the_guideline_or_infers_a_cause_is_dropped():
    r, _ = draft(HIGH, [item("paraphrase", why="The CCS pathway emphasizes early invasive evaluation."),
                        item("cause", why="The fall in troponin may suggest a non-ischemic cause."),
                        item("dose", why="Consider ASA 160 mg now.")])
    assert r.items == []
    assert "outside the quote" in r.dropped[0] and "infers a cause" in r.dropped[1] and "states a dose" in r.dropped[2]


def test_cited_disagreement_must_be_listed_as_unresolved():
    problems = lambda has: evidence.review_item_problems(
        "A question.", ["x1"], ["p-1"], QUOTE, known_context_ids={"x1"}, passages=[PASSAGE], allowed_percents=set(),
        conflict_ids=frozenset({"x1"}), has_unresolved=has)
    assert problems(True) == [] and "without listing it as unresolved" in problems(False)[0]


# ---- zero items

def test_empty_passages_returns_no_items_and_makes_no_call():
    r, fake = draft(LOW, [item()], passages=())
    assert r.items == [] and r.dropped == [] and "No guideline excerpt" in r.reason and fake.calls == []
    assert [s.id for s in r.stated_findings] == ["s-troponin", "s-ecg", "s-symptoms"]


def test_zero_drafted_items_is_accepted():
    r, fake = draft(LOW, [])
    assert r.items == [] and r.dropped == [] and "no excerpt that applies" in r.reason and len(fake.calls) == 1
    system = fake.calls[0]["messages"][0]["content"]
    assert "0 to 4" in system and "no items is the correct answer" in system and "2 to 4" not in system
    schema = fake.calls[0]["response_format"]["json_schema"]["properties"]["items"]["items"]
    assert "heading" in schema["properties"] and "guideline_quote" in schema["required"]


def test_at_most_four_items_are_kept():
    r, _ = draft(LOW, [item(f"item {n}") for n in range(6)])
    assert len(r.items) == 4 and len(r.dropped) == 2 and "more than 4" in r.dropped[0]


# ---- stated findings

def test_stated_findings_for_flat_low_troponin_never_say_elevated():
    for model_input, values in ((ClinicalInput(**LOW), "3 then 3 ng/L"), (None, "highest result 3 ng/L")):  # None: from the features
        s = {f.id: f.text for f in evidence.stated_findings(build(LOW), model_input)}
        assert values in s["s-troponin"] and "flat" in s["s-troponin"]
        assert "none of the four coded findings" in s["s-ecg"] and "chest discomfort: yes" in s["s-symptoms"]


BANNED = ("elevated", "elevation", "raised", "increased", "abnormal", "normal", "negative", "positive", "limit", "above", "below")


@pytest.mark.parametrize("troponin", [[3, 3], [185, 342], [1850, 1320], [40], []])
def test_stated_troponin_gives_values_and_direction_only(troponin):
    x = {**HIGH, "troponin_ng_l": troponin}
    for model_input in (ClinicalInput(**x), None):
        text = evidence.stated_findings(build(x), model_input)[0].text
        assert not any(w in text.lower() for w in BANNED) and evidence.troponin_wording(text) == []


def test_stated_findings_direction():
    text = lambda x: evidence.stated_findings(build(x), ClinicalInput(**x))[0].text
    assert "185 then 342 ng/L" in text(HIGH) and "rising" in text(HIGH)
    assert "falling" in text({**HIGH, "troponin_ng_l": [1850, 1320]})
    assert "one result, 40 ng/L" in text({**HIGH, "troponin_ng_l": [40]})
    rebuilt = evidence.stated_findings(build(HIGH))[0].text  # from the features: only the highest value and the size of the change
    assert "highest result 342 ng/L" in rebuilt and "factor of 1.85" in rebuilt and "rising" not in rebuilt
    none = {**LOW, "troponin_ng_l": [], "ecg": None}
    s = evidence.stated_findings(build(none), ClinicalInput(**none))
    assert "No troponin result" in s[0].text and "No ECG" in s[1].text
    assert "T-wave inversion, pathological Q waves" in evidence.stated_findings(build(HIGH))[1].text


def test_a_percentage_with_a_decimal_is_not_read_as_a_decimal_probability():
    from backend.evidence import _DECIMAL_PROBABILITY
    assert not _DECIMAL_PROBABILITY.search("the model probability of 61.6% is noted")
    assert _DECIMAL_PROBABILITY.search("a probability of 0.62").group(1) == "0.62"
    assert _DECIMAL_PROBABILITY.search("risk around .4").group(1) == ".4"
