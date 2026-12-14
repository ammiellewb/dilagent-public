"""Two-stage retrieval over a closed collection of CCS excerpts.

Order of work: an applicability filter in code removes excerpts that cannot apply to the
structured findings, Cohere embeddings shortlist the rest, Cohere rerank orders the shortlist,
and anything scoring below RELEVANCE_FLOOR is dropped. Fewer than top_n passages, or none,
is a normal result.
"""
from collections import Counter
from functools import lru_cache
from hashlib import sha256
import json
from math import hypot
from pathlib import Path
import re
from urllib.parse import urlparse

from backend.schemas import EvidenceResponse, Passage
from extraction.config import get_client

SOURCES = {
    "stemi": ("2019 CCS/CAIC STEMI focused update", "https://caic-acci.org/wp-content/uploads/2020/03/2019-STEMI-Guidelines.pdf"),
    "classification": ("CCS classification of acute MI", "https://ccs.ca/ccs-classification-of-acute-myocardial-infarction/"),
    "apt": ("2023 CCS/CAIC antiplatelet focused update", "https://onlinecjc.ca/article/S0828-282X(23)01841-X/fulltext"),
    "prevention": ("CCS secondary prevention pathway", "https://ccs.ca/guidelines/ccs-secondary-prevention-pathway/"),
}
EMBED = "embed-v4.0"

# Every row of ccs_passages.json carries one of these in "applies_when".
APPLIES_WHEN = {
    "any": "no condition",
    "st_elevation": "needs ST elevation on the ECG",
    "non_st_elevation_acs": "needs a possible acute coronary syndrome without ST elevation",
    "suspected_or_confirmed_acs": "needs a possible acute coronary syndrome",
    "after_confirmed_mi": "needs findings that could be an acute myocardial infarction",
    "atrial_fibrillation": "needs atrial fibrillation",
    "primary_prevention": "needs a patient without known atherosclerotic cardiovascular disease",
}
# Why a tag was filtered out, as shown in EvidenceResponse.warnings.
_REMOVED_BECAUSE = {
    "st_elevation": "no ST elevation on the ECG",
    "non_st_elevation_acs": "ST elevation is present",
    "suspected_or_confirmed_acs": "(never removed on troponin alone)",
    "after_confirmed_mi": "they describe care or staging after a confirmed MI, and none is recorded for this patient",
    "atrial_fibrillation": "the recorded rhythm is not atrial fibrillation",
    "primary_prevention": "the patient has known atherosclerotic cardiovascular disease",
}

# Rerank score below which a passage is not returned. CCS_RELEVANCE_FLOOR in the environment or
# .env overrides it. Measured on the eight demo patients (rerank-v5.0-pro, 56 passages, trimmed
# query, filter on): the three patients with unchanged troponin and a normal ECG had best scores of
# 0.159, 0.167 and 0.177; the five with a troponin rise or fall had a fifth-best score of 0.184 to
# 0.297. 0.18 sits in that gap. The gap is narrow and the scores are low throughout, so re-measure
# after changing the rerank model, the query wording or the passages.
RELEVANCE_FLOOR = 0.18
POOL = 12  # fewest passages sent to rerank; retrieve sends five per passage asked for when that is more


def _number_setting(name, default):
    from backend.evidence import _setting
    try:
        return float(_setting(name, "") or default)
    except ValueError:
        return default


def relevance_floor():
    return _number_setting("CCS_RELEVANCE_FLOOR", RELEVANCE_FLOOR)


@lru_cache(maxsize=1)
def _rows():
    return json.loads(Path(__file__).with_name("ccs_passages.json").read_text(encoding="utf-8"))


def _passage_id(url, text):
    return "ccs-" + sha256((url + text).encode()).hexdigest()[:16]


@lru_cache(maxsize=1)
def catalog():
    passages = []
    for row in _rows():
        title, url = SOURCES[row["source"]]
        page = row["page"]
        passages.append(dict(id=_passage_id(url, row["text"]), title=f"{title} · {row['section']}", text=row["text"],
                             url=url + (f"#page={page}" if page else ""), publisher=urlparse(url).hostname))
    return passages


@lru_cache(maxsize=1)
def applicability():
    """Passage id -> its applies_when tag. Kept out of catalog() so those rows stay Passage-shaped."""
    return {_passage_id(SOURCES[row["source"]][1], row["text"]): row.get("applies_when", "any") for row in _rows()}


def document(p):
    return p["title"] + "\n" + p["text"]


def embed(client, texts, input_type):
    response = client.embed(model=EMBED, texts=texts, input_type=input_type,
                            embedding_types=["float"], output_dimension=512)
    vectors = response.embeddings.float_
    if len(vectors) != len(texts):
        raise ValueError("Incomplete embedding response")
    normalized = []
    for vector in vectors:
        length = hypot(*vector)
        if not length:
            raise ValueError("Empty embedding vector")
        normalized.append([value / length for value in vector])
    return normalized


@lru_cache(maxsize=1)
def document_index():
    return embed(get_client(), [document(p) for p in catalog()], "search_document")


# --------------------------------------------------------------------------- applicability filter

_AF = re.compile(r"atrial[ _]fib|atrial[ _]flutter|\ba[ -]?fib\b", re.I)
_ASCVD = {"Cerebrovascular disease", "Peripheral vascular disease"}


def _fact_flag(facts, field):
    """True / False when a fact states it, None when no fact does."""
    states = {f.status for f in facts or () if f.field == field}
    return True if "present" in states else False if "absent" in states else None


def case_state(model_input, facts=None):
    """What the structured findings say, each as True, False or None (= cannot tell)."""
    x, facts = model_input, list(facts or ())
    ecg, troponin = x.ecg, list(x.troponin_ng_l)
    st_elevation = ecg.st_elevation if ecg is not None else _fact_flag(facts, "ecg_st_elevation")
    ecg_change = None if ecg is None else (ecg.st_elevation or ecg.st_depression or ecg.t_inverted or ecg.q_pathological)
    # Same 20% rule as backend.evidence.describe_findings.
    flat = None if len(troponin) < 2 else not (troponin[-1] > troponin[0] * 1.2 or troponin[-1] < troponin[0] * 0.8)
    quiet = None if flat is None or ecg_change is None else (flat and not ecg_change)  # no troponin change, normal ECG

    af_facts = [f for f in facts if _AF.search(f.field) or (f.field == "ecg_rhythm" and _AF.search(f.value))]
    if any(f.status == "present" for f in af_facts):
        atrial_fibrillation = True
    elif any(f.status == "absent" for f in af_facts) or any(f.field == "ecg_rhythm" and f.status == "present" for f in facts):
        atrial_fibrillation = False  # a rhythm is recorded and it is not atrial fibrillation
    else:
        atrial_fibrillation = None

    known_ascvd = (x.prior_ischemic_heart_disease or bool(_ASCVD & set(x.comorbidities))
                   or any(_fact_flag(facts, f) for f in ("prior_mi", "prior_pci", "prior_cabg", "coronary_artery_disease")))
    return dict(
        st_elevation=st_elevation,
        acute_injury_possible=None if quiet is None else not quiet,
        # No troponin level is ever read as "low" here: the app does not judge a troponin against a reference
        # limit. A changing troponin or an ECG change keeps ACS passages; otherwise it cannot tell, and the
        # relevance floor decides.
        acs_possible=True if quiet is False else None,
        atrial_fibrillation=atrial_fibrillation,
        known_ascvd=known_ascvd,
    )


def tag_applies(tag, state):
    """False only when the findings rule the tag out. Unknown (None) keeps the passage."""
    if tag == "st_elevation":
        return state["st_elevation"] is not False
    if tag == "non_st_elevation_acs":
        return state["st_elevation"] is not True and state["acs_possible"] is not False
    if tag == "suspected_or_confirmed_acs":
        return state["st_elevation"] is True or state["acs_possible"] is not False
    if tag == "after_confirmed_mi":
        # The app never records a confirmed infarction (extraction may not output a diagnosis), so excerpts about
        # care or staging after a confirmed MI are not offered for a patient who is still being assessed.
        return False
    if tag == "atrial_fibrillation":
        return state["atrial_fibrillation"] is not False
    if tag == "primary_prevention":
        return not state["known_ascvd"]
    return True  # "any", and any tag this code does not know


def filter_passages(passages, model_input=None, facts=None):
    """Split catalog() rows into (kept, removed). Nothing is removed when model_input is None."""
    passages = list(passages)
    if model_input is None:
        return passages, []
    state, tags = case_state(model_input, facts), applicability()
    kept, removed = [], []
    for p in passages:
        (kept if tag_applies(tags.get(p["id"], "any"), state) else removed).append(p)
    return kept, removed


def _filter_warning(removed):
    counts = Counter(applicability().get(p["id"], "any") for p in removed)
    reasons = "; ".join(f"{n} because {_REMOVED_BECAUSE.get(tag, tag)}" for tag, n in counts.most_common())
    return f"{len(removed)} of {len(catalog())} CCS passages were not searched because they cannot apply to these findings: {reasons}."


# --------------------------------------------------------------------------- query

# Facts worth a place in the query, with the wording used for them. Everything else (age, sex,
# vitals, medications, other labs, free text) is left out: it dilutes the query and can carry names.
_FACT_LABELS = {
    "chest_pain": "chest discomfort", "dyspnea": "dyspnea", "diaphoresis": "diaphoresis", "nausea": "nausea",
    "syncope": "syncope", "palpitations": "palpitations", "radiation_of_pain": "radiating pain",
    "ecg_st_elevation": "ST elevation", "ecg_st_depression": "ST depression",
    "ecg_t_wave_inversion": "T-wave inversion", "ecg_q_waves": "pathological Q waves",
    "prior_mi": "prior myocardial infarction", "prior_pci": "prior PCI", "prior_cabg": "prior CABG",
    "coronary_artery_disease": "coronary artery disease", "heart_failure": "congestive heart failure",
    "ckd": "chronic kidney disease", "diabetes": "diabetes", "hypertension": "hypertension",
    "dyslipidemia": "dyslipidemia", "peripheral_vascular_disease": "peripheral vascular disease",
    "cerebrovascular_disease": "cerebrovascular disease", "atrial_fibrillation": "atrial fibrillation",
}
_ABSENT_LABELS = {"chest_pain": "no chest pain", "ecg_st_elevation": "no ST elevation"}
MAX_TERMS = 14


def _number(text):
    match = re.search(r"\d+(?:\.\d+)?", text or "")
    return float(match.group()) if match else None


def fact_terms(facts):
    """Short general description of the key facts: troponin values, ECG findings, key symptoms and
    comorbidities. Only fixed labels and troponin numbers are used, never a fact's free text."""
    facts = list(facts or ())
    terms = []
    troponin = [n for n in (_number(f.value) for f in facts if f.field == "troponin" and f.status == "present") if n is not None]
    if troponin:
        terms.append("troponin " + " then ".join(f"{n:g}" for n in troponin[:4]) + " ng/L")
    if any(f.status == "present" and (_AF.search(f.field) or (f.field == "ecg_rhythm" and _AF.search(f.value))) for f in facts):
        terms.append("atrial fibrillation")
    for f in facts:
        label = _FACT_LABELS.get(f.field) if f.status == "present" else _ABSENT_LABELS.get(f.field) if f.status == "absent" else None
        if label and label not in terms:
            terms.append(label)
    return "; ".join(terms[:MAX_TERMS])


def _trim(findings):
    """Drop repeats and non-key terms from a findings string, whoever built it."""
    terms, seen = [], set()
    for part in (findings or "").split(";"):
        part = part.strip().rstrip(".")
        if not part:
            continue
        # The structured description is comma separated; the fact terms repeat much of it.
        pieces = [p.strip() for p in re.split(r",\s+(?![^()]*\))", part)]
        for piece in pieces:
            key = piece.lower()
            if not piece or key in seen or key.startswith("respiratory rate"):
                continue
            if "troponin" in key and any("troponin" in s for s in seen):
                continue
            seen.add(key)
            terms.append(piece)
    return ", ".join(terms)


def case_query(question, findings, probability):
    question = re.sub(r"\s+", " ", question or "").strip()
    risk = "unavailable" if probability is None else f"{probability:.2%}"
    return f"{question}\nPatient findings: {_trim(findings) or 'unavailable'}.\nModel probability of MI at presentation: {risk}."


def build_query(question, model_input=None, facts=None, probability=None):
    """The trimmed query for a case: structured findings first, then key facts not already said."""
    from backend.evidence import describe_findings
    parts = [describe_findings(model_input)] if model_input is not None else []
    return case_query(question, "; ".join(filter(None, parts + [fact_terms(facts)])), probability)


# --------------------------------------------------------------------------- retrieval

def is_stemi_reperfusion(passage):
    return (passage.url.split("#")[0] == SOURCES["stemi"][1]
            and any(term in passage.text.casefold() for term in ("reperfusion", "fibrinolysis", "primary pci")))


def retrieve(query, top_n=5, *, model_input=None, facts=None, floor=None):
    """Passages for the query, best first. May return fewer than top_n, or none.

    model_input (backend.schemas.ClinicalInput) switches the applicability filter on; facts refine it.
    floor overrides the relevance floor for this call (0 switches it off)."""
    from backend.evidence import rerank_model
    floor = relevance_floor() if floor is None else floor
    warnings = []
    passages = catalog()
    kept, removed = filter_passages(passages, model_input, facts)
    if removed:
        warnings.append(_filter_warning(removed))
    if not kept:
        return EvidenceResponse(query=query, passages=[], warnings=warnings)
    keep_ids = {p["id"] for p in kept}
    client = get_client()
    vectors = document_index()
    needle, = embed(client, [query], "search_query")
    scores = {i: sum(a*b for a,b in zip(needle, vectors[i], strict=True))
              for i, p in enumerate(passages) if p["id"] in keep_ids}
    order = sorted(scores, key=scores.__getitem__, reverse=True)[:max(POOL, top_n*5)]
    pool = [passages[i] for i in order]
    ranked = client.rerank(model=rerank_model(), query=query, documents=[document(p) for p in pool],
                           top_n=min(top_n,len(pool)))
    results = sorted(ranked.results, key=lambda r: r.relevance_score, reverse=True)[:top_n]
    found = [Passage(**pool[r.index], relevance=r.relevance_score) for r in results if r.relevance_score >= floor]
    if len(found) < len(results):
        warnings.append(f"{len(results) - len(found)} passage(s) scored below the relevance floor of {floor:g} and are not shown."
                        + ("" if found else " No CCS passage in this collection is a close enough match."))
    return EvidenceResponse(query=query, passages=found, warnings=warnings)
