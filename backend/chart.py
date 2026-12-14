"""Chart history: past records for a patient, fetched as FHIR resources through the MCP
server in chart/server.py and flattened into dated, sourced items for display.

History is context only. It never changes the model input or the probability:
the cross-check reports differences between the chart and today's input for a
clinician to confirm, and nothing here writes to either.

CHART_SOURCE (environment or .env) picks the transport:
  mcp    (default) start chart/server.py over stdio and call its search tool
  local  read the same store in-process; also used automatically if the MCP call fails
"""

from __future__ import annotations

import json
import re
import sys
from typing import Optional

from extraction.config import REPO_ROOT

from backend.mapping import COMORBIDITY_PATTERNS, PRIOR_IHD
from backend.schemas import ChartHistory, ChartItem, ClinicalInput, CrossCheck

HISTORY_TYPES = ("Patient", "Condition", "Encounter", "DiagnosticReport", "Observation")
MCP_TIMEOUT_S = 15
_cache: dict[str, ChartHistory] = {}


def chart_source() -> str:
    from backend.evidence import _setting

    value = _setting("CHART_SOURCE", "mcp").lower()
    return value if value in ("mcp", "local") else "mcp"


# --------------------------------------------------------------------------- fetch

async def _fetch_mcp_async(patient_id: str) -> list[dict]:
    import anyio
    from mcp import Client, StdioServerParameters

    params = StdioServerParameters(command=sys.executable, args=["-m", "chart.server"], cwd=str(REPO_ROOT))
    resources: list[dict] = []
    with anyio.fail_after(MCP_TIMEOUT_S):
        async with Client(params) as client:
            for rtype in HISTORY_TYPES:
                result = await client.call_tool("search", {"resource_type": rtype, "patient": patient_id})
                text = "".join(getattr(b, "text", "") or "" for b in result.content)
                if result.is_error:
                    raise RuntimeError(f"search {rtype}: {text[:200]}")
                bundle = result.structured_content or json.loads(text)
                if bundle.get("resourceType") == "OperationOutcome":
                    raise RuntimeError(f"search {rtype}: {bundle['issue'][0].get('diagnostics')}")
                resources += [e["resource"] for e in bundle.get("entry", [])]
    return resources


def _fetch_mcp(patient_id: str) -> list[dict]:
    import anyio

    return anyio.run(_fetch_mcp_async, patient_id)


def _fetch_local(patient_id: str) -> list[dict]:
    from chart import store

    return [e["resource"] for rtype in HISTORY_TYPES for e in store.search(rtype, patient_id)["entry"]]


# --------------------------------------------------------------------------- flatten

def _text(concept: Optional[dict]) -> str:
    concept = concept or {}
    return concept.get("text") or next((c.get("display", "") for c in concept.get("coding", [])), "")


def _date(value: Optional[str]) -> Optional[str]:
    return value[:10] if value else None


def _item(r: dict) -> Optional[ChartItem]:
    rtype, source = r["resourceType"], f"{r['resourceType']}/{r['id']}"
    base = dict(id=f"h-{r['id']}", source=source)
    if rtype == "Condition":
        return ChartItem(kind="condition", label=_text(r.get("code")), date=_date(r.get("onsetDateTime") or r.get("recordedDate")),
                         date_meaning="recorded since", **base)
    if rtype == "Observation" and "valueQuantity" in r:
        q = r["valueQuantity"]
        return ChartItem(kind="lab", label=_text(r.get("code")), value=q.get("value"), unit=q.get("unit", ""),
                         date=_date(r.get("effectiveDateTime")), date_meaning="collected", **base)
    if rtype == "DiagnosticReport":
        return ChartItem(kind="ecg" if re.search(r"ecg|ekg", _text(r.get("code")), re.I) else "report", label=_text(r.get("code")),
                         text=r.get("conclusion", ""), date=_date(r.get("effectiveDateTime")), date_meaning="performed", **base)
    if rtype == "Encounter":
        reason = "; ".join(_text(c) for c in r.get("reasonCode", [])) or "reason not recorded"
        outcome = _text(r.get("hospitalization", {}).get("dischargeDisposition"))
        return ChartItem(kind="encounter", label=f"{r.get('class', {}).get('display', 'visit').capitalize()} visit",
                         text=f"{reason}. {outcome}".strip(" ."), date=_date(r.get("period", {}).get("start")),
                         date_meaning="visit date", **base)
    return None


def _is_fictional(resources: list[dict]) -> bool:
    return any(t.get("code") == "fictional" for r in resources for t in r.get("meta", {}).get("tag", []))


def history(patient_id: str, source: Optional[str] = None, use_cache: bool = True) -> ChartHistory:
    """All past records for one patient, newest first within each kind."""
    source = source or chart_source()
    if use_cache and patient_id in _cache:
        return _cache[patient_id]
    warnings, transport = [], source
    try:
        resources = _fetch_mcp(patient_id) if source == "mcp" else _fetch_local(patient_id)
    except Exception as exc:  # the demo must not stop because a subprocess failed; say so and read the same store directly
        if source != "mcp":
            raise
        warnings.append(f"MCP chart server failed ({type(exc).__name__}: {exc}); read the local store directly")
        resources, transport = _fetch_local(patient_id), "local"
    items = [i for i in map(_item, resources) if i]
    order = {"condition": 0, "ecg": 1, "report": 1, "lab": 2, "encounter": 3}
    items.sort(key=lambda i: i.date or "", reverse=True)
    items.sort(key=lambda i: order[i.kind])
    if not items:
        warnings.append(f"no chart record found for patient id {patient_id!r}")
    gender = next((r.get("gender") for r in resources if r["resourceType"] == "Patient"), None)
    result = ChartHistory(patient_id=patient_id, transport=transport, fictional=_is_fictional(resources),
                          sex={"male": "M", "female": "F"}.get(gender),
                          items=items, warnings=warnings)
    if use_cache and transport == source:
        _cache[patient_id] = result
    return result


# --------------------------------------------------------------------------- cross-check

def _model_category(label: str) -> Optional[str]:
    """The comorbidity table category a chart condition falls under, if any (same patterns as the note mapper)."""
    key = re.sub(r"[^a-z0-9]+", "_", label.lower()).strip("_")
    return next((category for pattern, category in COMORBIDITY_PATTERNS if re.search(pattern, key)), None)


def _is_prior_ihd(label: str) -> bool:
    key = re.sub(r"[^a-z0-9]+", "_", label.lower()).strip("_")
    return bool(PRIOR_IHD.search(key) or re.search(r"myocardial_infarction|coronary", key))


def cross_check(h: ChartHistory, x: ClinicalInput) -> list[CrossCheck]:
    """Compare the chart's problem list with the history inputs the model was given.
    Reports only. The clinician decides whether today's input should change."""
    out: list[CrossCheck] = []
    conditions = [i for i in h.items if i.kind == "condition"]
    in_chart: dict[str, list[ChartItem]] = {}
    for c in conditions:
        if category := _model_category(c.label):
            in_chart.setdefault(category, []).append(c)

    def add(status, topic, detail, items=()):
        out.append(CrossCheck(id=f"x{len(out) + 1}", status=status, topic=topic, detail=detail, chart_item_ids=[i.id for i in items]))

    for category in x.comorbidities:
        if category in in_chart:
            add("agrees", category, "In today's input and on the chart problem list.", in_chart[category])
        else:
            add("input_only", category, "In today's input; not on the chart problem list.")
    for category, items in in_chart.items():
        if category not in x.comorbidities:
            add("chart_only", category, "On the chart problem list; not in today's input. Confirm with the patient before adding it. "
                                        "The estimate has not been changed.", items)

    ihd = [c for c in conditions if _is_prior_ihd(c.label)]
    if ihd and not x.prior_ischemic_heart_disease:
        add("chart_only", "Prior ischemic heart disease", "The chart records it; today's input does not. Confirm before adding it. "
                                                          "The estimate has not been changed.", ihd)
    elif x.prior_ischemic_heart_disease and not ihd:
        add("input_only", "Prior ischemic heart disease", "In today's input; no matching diagnosis on the chart problem list.")
    elif ihd:
        add("agrees", "Prior ischemic heart disease", "In today's input and on the chart problem list.", ihd)
    elif conditions:
        add("agrees", "Prior ischemic heart disease", "Not in today's input and no such diagnosis on the chart problem list. "
                                                      "A problem list can be incomplete.")
    return out
