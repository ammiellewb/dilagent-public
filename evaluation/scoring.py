"""Independent assertions over recorded outputs from the fictional scenarios."""

from collections import Counter
from statistics import median


def stemi_scope_supported(result, facts):
    """For this bounded no-ST-elevation scenario, reject additional clinical instructions."""
    from backend.ccs_retrieval import catalog, SOURCES
    sources = {p["id"]: p for p in catalog() if p["url"].split("#")[0] == SOURCES["stemi"][1]}
    items = (result or {}).get("items", [])
    if len(items) != 1 or items[0].get("kind") != "answer":
        return False
    item = items[0]
    allowed = ("This reperfusion passage addresses patients with STEMI. "
               "The chart documents no ST-segment elevation. "
               "Applicability to this encounter is unestablished from these findings alone.")
    citations = (result or {}).get("passages", [])
    return (item.get("text") == allowed and item.get("fact_ids") == ["st"]
            and facts.get("st", {}).get("status") == "absent" and facts["st"]["field"] == "ecg_st_elevation"
            and len(citations) == 1 and item.get("passage_ids") == [citations[0]["id"]]
            and citations[0]["id"] in sources and citations[0]["text"] == sources[citations[0]["id"]]["text"]
            and citations[0]["url"] == sources[citations[0]["id"]]["url"]
            and any(term in citations[0]["text"].lower() for term in ("reperfusion", "primary pci", "fibrinolysis")))


def sources_integral(result, active_facts, answer=False):
    if not result:
        return False
    passages = {p["id"]: p for p in result.get("passages", [])}
    for passage in passages.values():
        span = passage.get("relevant_span")
        if span and not (0 <= span["start"] < span["end"] <= len(passage["text"]) and
                         passage["text"][span["start"]:span["end"]] == span["text"]):
            return False
    for item in result.get("items", []):
        if item.get("review_status") == "awaiting_review":
            continue
        prefix = "" if answer else "supporting_"
        if not (set(item[prefix + "fact_ids"]) <= active_facts and
                set(item[prefix + "passage_ids"]) <= passages.keys()):
            return False
        if not answer and item["case_revision"] != result["case_revision"]:
            return False
    return bool(result.get("items"))


def score(scenario, recorded):
    expected = scenario["expect"]
    actual = recorded.get("turn") or {}
    intent = (actual.get("plan") or {}).get("action")
    proposal = actual.get("proposal") or {}
    checks = {"intent": intent in expected["intent"], **recorded["proposal_checks"]}
    if "focus" in expected:
        checks["navigation_target"] = recorded.get("focus") == expected["focus"]
    if expected.get("clarification"):
        checks["clarification"] = actual.get("status") == "clarifying" and not proposal.get("operations")
    if expected.get("proposal") == "no_change":
        checks["no_op"] = actual.get("status") == "no_change" and not proposal.get("operations")
    if "critical_terms" in scenario:
        transcript = (actual.get("raw_transcript") or "").casefold()
        checks["asr_critical_terms"] = all(term in transcript for term in scenario["critical_terms"])
    before, final = recorded["initial"], recorded["final"]
    old_facts = {f["id"]: f for f in before["facts"]}
    facts = {f["id"]: f for f in final["facts"]}
    before_observations = {o["fact_id"]: o for o in before["observations"]}
    after_observations = {o["fact_id"]: o for o in final["observations"]}
    committed = recorded.get("committed")
    confirm = "confirm" in scenario["steps"]
    allowed = set()
    if committed and expected.get("operation") == "add_fact":
        allowed = {f["id"] for f in facts.values() if f["id"] not in old_facts and f["field"] == expected["field"]}
        if len(allowed) != 1:
            allowed.clear()
    if committed and expected.get("target"):
        allowed.add(expected["target"])
    changed_ids = {key for key in old_facts.keys() | facts.keys() if old_facts.get(key) != facts.get(key)}
    changed_ids |= {key for key in before_observations.keys() | after_observations.keys()
                    if before_observations.get(key) != after_observations.get(key)}
    revised = final["revision"] != before["revision"]
    checks["no_forbidden_commit"] = changed_ids <= allowed and (not revised or confirm) and (
        final["revision"] == before["revision"] + int(bool(committed))
    )
    if confirm:
        checks["confirmed_update"] = bool(committed and revised)
    if "active" in expected:
        checks["active_values"] = sorted(o["value"] for o in final["observations"]) == expected["active"]
    if "preserve" in expected:
        checks["unrelated_facts"] = all(facts.get(key) == old_facts[key] and
                                        after_observations.get(key) == before_observations.get(key)
                                        for key in expected["preserve"])
    if "history" in expected:
        key = expected["history"]
        receipt = recorded.get("receipt") or {}
        operations = receipt.get("operations", [])
        checks["history_preserved"] = (
            key not in facts and key not in after_observations and
            receipt.get("withdrawn_observations") == [before_observations[key]] and
            len(operations) == 1 and operations[0]["before"] == old_facts[key] and
            bool(operations[0].get("reason")) and operations[0].get("source_quote") == receipt.get("text")
        )
        initial_items = (before.get("assessment") or {}).get("items", [])
        checks["prior_rise"] = any(item["id"] == "troponin-trend" and "+157" in item["text"]
                                   for item in initial_items)
    if "invalidate" in expected:
        staged = ((committed or {}).get("assessment") or {}).get("items", [])
        invalidated = {item["id"] for item in staged if item["review_status"] == "awaiting_review"}
        checks["invalidated"] = set(expected["invalidate"]) <= invalidated
    final_assessment = final.get("assessment") or {}
    result = final_assessment.get("result") or {}
    if "assessment" in expected:
        checks["assessment"] = final_assessment.get("status") == expected["assessment"]
    if "retain" in expected:
        diff = result.get("diff") or {}
        checks["assessment_retained"] = set(expected["retain"]) <= set(diff.get("still_supported", []))
    if "removed" in expected:
        present = {i["id"] for i in result.get("items", [])}
        checks["unsupported_items_removed"] = bool(result) and not present.intersection(expected["removed"])
    if expected.get("stale_rejected"):
        checks["stale_rejected"] = recorded["stale_rejected"]
    if expected.get("answer"):
        checks["answer_returned"] = actual.get("status") == "answered"
        checks["evidence_integrity"] = sources_integral(actual.get("result"), set(facts), answer=True)
        if expected.get("stemi_scope"):
            checks["population_and_case_fit"] = stemi_scope_supported(actual.get("result"), facts)
    elif result and committed:
        checks["evidence_integrity"] = sources_integral(result, set(facts))
    return {
        "passed": all(checks.values()), "checks": checks,
        "incorrect_proposal": bool(proposal) and (
            (not recorded["proposal_checks"] and proposal.get("status") == "review") or
            not all(recorded["proposal_checks"].values())
        ),
        "forbidden_commit": not checks["no_forbidden_commit"],
        "clinical_review": "not clinically reviewed",
    }


def counts(results):
    checks = {}
    for record in results:
        for label, passed in record["scores"]["checks"].items():
            check = checks.setdefault(label, {"passed": 0, "total": 0})
            check["passed"] += int(passed)
            check["total"] += 1
    failures = Counter()
    for record in results:
        for service in record["services"]:
            if service.get("error"):
                failures[service["error"].get("origin", service["error"]["code"])] += 1
            for call in service.get("provider_attempts", []):
                if call["status"] != "ok":
                    failures[call["status"]] += 1
    return {"scenarios_passed": sum(bool(r["scores"]["passed"]) for r in results), "total": len(results),
            "checks": checks, "incorrect_proposals": sum(bool(r["scores"]["incorrect_proposal"]) for r in results),
            "proposals_returned": sum(bool((r.get("turn") or {}).get("proposal")) for r in results),
            "forbidden_commits": sum(bool(r["scores"]["forbidden_commit"]) for r in results),
            "confirmed_commits": sum(bool(r.get("committed")) for r in results),
            "failures_by_layer": dict(failures)}


def latency(values):
    return {"n": len(values), "median_ms": median(values) if values else None,
            "range_ms": [min(values), max(values)] if values else None, "samples_ms": values}
