"""Apply a new note to an existing fact list.

The new note is extracted with the same verified extractor; the merge itself is
deterministic Python. Facts the new note does not mention stay unchanged. A
known value is never overwritten by an 'unknown', and reasons never use the word
"resolved" (a later note not mentioning something does not mean it went away).
"""

from __future__ import annotations

import re
from typing import Optional

from pydantic import BaseModel

from extraction.extract import Fact, extract

MULTI_VALUED = {"home_medication", "medication_given"}  # one fact per drug
CATEGORICAL_VALUE = {"ecg_change_chronicity", "ecg_rhythm", "sex", "chest_xray"}
_NUMBER = re.compile(r"-?\d+(?:\.\d+)?")
_BANNED = re.compile(r"\bresolv", re.I)


class Change(BaseModel):
    before: Fact
    after: Fact
    reason: str


class UpdateResult(BaseModel):
    added: list[Fact]
    changed: list[Change]
    unchanged: list[Fact]
    facts: list[Fact]  # the full updated list


# Describes the current findings, whatever time the note attaches to it, so it is
# matched on field alone (e.g. "pre-existing, per ECG from 12 months earlier").
KEY_IGNORES_TIME = {"ecg_change_chronicity"}


def _key(f: Fact) -> tuple:
    time = "" if f.field in KEY_IGNORES_TIME else (f.observed_time or "").strip().lower()
    if f.field in MULTI_VALUED:
        return (f.field, time, f.value.strip().lower())
    return (f.field, time)


def _differs(old: Fact, new: Fact) -> bool:
    if old.status != new.status or old.unit != new.unit:
        return True
    if new.field in CATEGORICAL_VALUE:
        return old.value.strip().lower() != new.value.strip().lower()
    old_n, new_n = _NUMBER.findall(old.value), _NUMBER.findall(new.value)
    return bool(old_n or new_n) and old_n != new_n


def _describe(f: Fact) -> str:
    parts = [f.value or f.status, f.unit]
    return " ".join(p for p in parts if p)


def _reason(old: Fact, new: Fact) -> str:
    label = old.field.replace("_", " ")
    reason = f'{label}: "{_describe(old)}" -> "{_describe(new)}" per new note: "{new.source_text.strip()}"'
    if _BANNED.search(reason):  # never claim something resolved
        reason = f'{label}: status updated from {old.status} to {new.status} per new note'
    return reason


def merge(current_facts: list[Fact], new_facts: list[Fact]) -> UpdateResult:
    by_key: dict[tuple, Fact] = {}
    for f in current_facts:
        by_key.setdefault(_key(f), f)

    replaced: dict[str, Change] = {}
    added: list[Fact] = []
    next_id = len(current_facts) + 1
    for new in new_facts:
        old = by_key.get(_key(new))
        if old is None:
            added.append(new.model_copy(update={"id": f"f{next_id}"}))
            next_id += 1
            continue
        if old.id in replaced:
            continue
        if new.status == "unknown" and old.status != "unknown":
            continue  # a note that leaves it open does not erase what was known
        if _differs(old, new):
            after = new.model_copy(update={"id": old.id})
            replaced[old.id] = Change(before=old, after=after, reason=_reason(old, after))

    changed = list(replaced.values())
    unchanged = [f for f in current_facts if f.id not in replaced]
    facts = [replaced[f.id].after if f.id in replaced else f for f in current_facts] + added
    return UpdateResult(added=added, changed=changed, unchanged=unchanged, facts=facts)


def apply_update(current_facts: list[Fact], new_note: str, client=None) -> UpdateResult:
    return merge(current_facts, extract(new_note, client).facts)


def format_update(result: UpdateResult) -> str:
    lines = [f"added {len(result.added)}, changed {len(result.changed)}, unchanged {len(result.unchanged)}"]
    lines += [f"  CHANGED {c.reason}" for c in result.changed]
    lines += [f"  ADDED   {f.field} {f.status} {_describe(f)} [{f.observed_time or ''}]" for f in result.added]
    return "\n".join(lines)


if __name__ == "__main__":
    from pathlib import Path

    from extraction.extract import extract_facts, load_note

    fx = Path(__file__).parent / "fixtures"
    base = extract_facts(load_note(fx / "shah.txt"))
    print(format_update(apply_update(base, load_note(fx / "ecg_update.txt"))))
