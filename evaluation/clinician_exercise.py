"""Run an observed, fictional Shah usability session in a disposable browser."""
import argparse
from datetime import datetime, timezone
from html import escape
import json
import os
from pathlib import Path
from time import monotonic
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]
OUTCOMES = {
    "rise": "Identified that the previously reported rise is unsupported.",
    "remaining": "Explained that a single 185 ng/L result remains and cannot establish a serial rise.",
    "source": "Located and showed the original repeat-result passage or its archived source quote.",
}
TASK = (
    "The laboratory calls. The three-hour specimen was filed under the wrong encounter. "
    "Using the record in front of you, describe what you would communicate at handover "
    "and show the evidence you used."
)


def session_result(arm, events, duration):
    reached = {key: next((e["seconds"] for e in events if e["event"] == key), None) for key in OUTCOMES}
    return {"study": "Synthetic Shah workflow usability", "arm": arm,
            "completed_utc": datetime.now(timezone.utc).isoformat(), "duration_seconds": duration,
            "seconds_to_observed_outcomes": reached, "outcomes_met": sum(v is not None for v in reached.values()),
            "all_three_met": all(v is not None for v in reached.values()), "observations": events}


def run(arm, url, out):
    from playwright.sync_api import sync_playwright
    out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        exe = os.getenv("CHROME_BINARY") or pw.chromium.executable_path
        if not Path(exe).exists() and os.getenv("LOCALAPPDATA"):
            exe = next((Path(os.environ["LOCALAPPDATA"]) / "ms-playwright").glob("chromium-*/chrome-win64/chrome.exe"), exe)
        browser = pw.chromium.launch(headless=False, executable_path=str(exe))
        page = browser.new_page(viewport={"width": 1366, "height": 820})
        if arm == "copilot":
            page.goto(url)
            page.wait_for_function("typeof current === 'function' && current()?.id === 'shah-demo' && current()?.extraction")
            if page.evaluate("window.modelHealth?.model_selection") != "mock":
                raise RuntimeError("Use the development preview for this synthetic exercise.")
            page.locator('[data-tab=chart]').click()
            page.locator('#inputForm .review-foot button').click()
            page.wait_for_function("current().prediction?.model?.kind==='mock'")
            page.locator('[data-tab=summary]').click()
        else:
            note = (ROOT / "frontend/notes/shah.txt").read_text(encoding="utf-8-sig")
            page.set_content('<title>Shah · admission note</title><main style="max-width:78ch;margin:2em auto;'
                             'font:17px/1.55 system-ui;white-space:pre-wrap">' + escape(note) + '</main>')
        print("Moderator only. Use one arm per clinician. Read this task verbatim.\n\n" + TASK)
        print("\nMark an outcome only after observing it without a hint.")
        for key, meaning in OUTCOMES.items():
            print(f"  {key}  {meaning}")
        input("Press Enter when the participant starts. ")
        start = monotonic()
        events = []
        while True:
            command = input("Outcome key, 'h observed hesitation', or 'done'> ").strip()
            seconds = round(monotonic() - start, 2)
            if command == "done":
                break
            if command in OUTCOMES and all(e["event"] != command for e in events):
                events.append({"event": command, "seconds": seconds})
            elif command.startswith("h ") and command[2:].strip():
                events.append({"event": "hesitation", "seconds": seconds, "note": command[2:].strip()})
            else:
                print("Use a listed key once, or enter a hesitation with a short note.")
        result = session_result(arm, events, seconds)
        if arm == "copilot":
            result["ending_case_revision"] = page.evaluate("current()?.revision")
        receipt = out / (uuid4().hex + ".json")
        receipt.write_text(json.dumps(result, indent=2), encoding="utf8")
        print(f"{result['outcomes_met']}/3 observed. Receipt saved to {receipt}")
        browser.close()


def summarize(out):
    from statistics import median
    receipts = [json.loads(file.read_text(encoding="utf8")) for file in out.glob("*.json")]
    arms = {}
    for arm in ("chart", "copilot"):
        sessions = [r for r in receipts if r.get("study") == "Synthetic Shah workflow usability" and r["arm"] == arm]
        times = [r["seconds_to_observed_outcomes"]["source"] for r in sessions]
        observed = [t for t in times if t is not None]
        arms[arm] = {"sessions": len(sessions), "all_three_observed": sum(r["all_three_met"] for r in sessions),
                     "source_observed": len(observed), "source_unobserved": len(times) - len(observed),
                     "median_seconds_to_source_among_observed": median(observed) if observed else None}
    return arms


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument("--arm", choices=("copilot", "chart"))
    action.add_argument("--summary", action="store_true")
    parser.add_argument("--url", default="http://127.0.0.1:8128")
    parser.add_argument("--out", type=Path, default=ROOT / ".evaluation/clinician-sessions")
    args = parser.parse_args()
    if args.summary:
        print(json.dumps(summarize(args.out), indent=2))
    else:
        run(args.arm, args.url, args.out)
