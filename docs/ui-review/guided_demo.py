"""Rehearse the five-minute presentation against a running app and capture each scene."""
import os
from pathlib import Path

from playwright.sync_api import sync_playwright

base = os.getenv("APP_URL", "http://127.0.0.1:8135").rstrip("/")
out = Path(os.getenv("UI_REVIEW_OUTPUT", ".evaluation/guided-demo"))
out.mkdir(parents=True, exist_ok=True)

with sync_playwright() as pw:
    exe = Path(os.getenv("CHROME_BINARY", pw.chromium.executable_path))
    if not exe.exists() and os.getenv("LOCALAPPDATA"):
        exe = next((Path(os.environ["LOCALAPPDATA"]) / "ms-playwright").glob("chromium-*/chrome-win64/chrome.exe"))
    browser = pw.chromium.launch(executable_path=str(exe))
    for width, height in [(1366, 768), (390, 844), (320, 650)]:
        page = browser.new_page(viewport={"width": width, "height": height}, reduced_motion="reduce")
        errors = []
        page.on("pageerror", lambda err: errors.append(str(err)))
        page.goto(base + "/demo.html")
        page.get_by_role("heading", name="It’s 5:30 p.m.").wait_for()
        page.locator("#timer").click()
        page.locator("#timer").click()
        page.locator("#notesButton").click()
        assert "five thirty" in page.locator("#script").inner_text()
        page.locator("#closeNotes").click()
        for i in range(12):
            if i:
                page.locator("#next").click()
            assert page.locator("#counter").inner_text() == f"{i+1:02d} / 12"
            assert page.locator(".byline, #presenter").count() == 0
            if i == 2:
                slider = page.locator("#hour")
                slider.fill("0")
                assert "185" in page.locator(".chart").text_content()
                assert "342" not in page.locator(".chart").text_content()
                slider.fill("3")
                assert "342" in page.locator(".chart").text_content()
            if i == 3:
                page.get_by_role("button", name="On-time result").click()
                assert "Included" in page.locator(".verdict").inner_text()
            if i == 4:
                page.locator(".big-number").wait_for()
                raw = page.request.get(base+"/notes/shah-extraction.json").json()
                live = page.request.post(base+"/predict", data=raw["model_input"]).json()
                assert page.locator(".big-number").inner_text() == f'{live["probability"]:.1%}'
            if i == 5:
                page.locator("[data-plot]").click()
                assert page.locator("dialog[open] img").evaluate("e => e.complete && e.naturalWidth === 1200")
                page.keyboard.press("Escape")
            if i == 6:
                page.get_by_role("button", name="Troponin", exact=True).click()
                assert "342 ng/L" in page.locator("blockquote").inner_text()
            if i == 8:
                page.get_by_role("button", name="Apply", exact=True).click()
                assert "185 ng/L" in page.locator(".replay").inner_text()
                page.get_by_role("button", name="Refresh", exact=True).click()
                assert "Assessment refreshed" in page.locator(".replay").inner_text()
            if i == 9:
                page.locator("[data-stage='2']").click()
                assert "0.8806" in page.locator(".stage-value").inner_text()
            if i == 10:
                for r in range(3):
                    page.locator(f"[data-role='{r}']").click()
                    page.wait_for_function("document.querySelector('.workspace-shot img')?.naturalWidth > 0")
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), (width, i)
            if width == 1366:
                assert page.locator("#next").bounding_box()["y"] + 44 <= height, (width, i, "navigation offscreen")
            slug = page.locator(".spread").get_attribute("data-scene")
            page.screenshot(path=out / f"{width}-{i+1:02d}-{slug}.png", full_page=True, animations="disabled")
        page.get_by_role("button", name="Restart presentation").click()
        assert page.locator("#prev").is_disabled()
        page.keyboard.press("ArrowRight")
        page.keyboard.press("ArrowLeft")
        assert page.url.endswith("#shift")
        page.keyboard.press("End")
        page.reload()
        assert page.locator("#counter").inner_text() == "12 / 12"
        assert not errors, errors
        page.close()

    page = browser.new_page()
    page.route("**/predict", lambda route: route.fulfill(status=503, body="unavailable"))
    page.goto(base+"/demo.html#score")
    page.get_by_text("Prediction Unavailable", exact=True).wait_for()
    assert page.locator(".big-number").count() == 0
    # Exercise development labeling using a response fixture only in this browser.
    page.unroute("**/predict")
    page.route("**/predict", lambda route: route.fulfill(json={"model_status":"ready","probability":0.31,
        "model":{"kind":"mock"},"contributions":[{"feature":"age","log_odds":0.25}]}))
    page.get_by_role("button", name="Retry prediction").click()
    page.get_by_text("Illustrative prediction", exact=True).wait_for()
    assert page.locator(".big-number").inner_text() == "31.0%"

    # Rehearse with only the arrow keys, including time-based sequences, using
    # Playwright's virtual clock so the test does not wait for five real minutes.
    page = browser.new_page()
    page.clock.install()
    page.goto(base+"/demo.html#shift")
    page.locator("#timer").click()
    for i in range(12):
        assert page.locator("#counter").inner_text() == f"{i+1:02d} / 12"
        page.clock.fast_forward(25_000)
        if i == 8:
            assert "Assessment refreshed" in page.locator(".replay").inner_text()
        if i == 10:
            assert page.locator("[data-role='2']").get_attribute("aria-pressed") == "true"
        if i < 11:
            page.keyboard.press("ArrowRight")
    assert page.locator("#elapsed").inner_text().startswith("5:00")
    page.locator("#next").click()
    assert page.locator("#elapsed").inner_text() == "0:00 / 5:00"
    page.goto(base+"/demo.html#evidence")
    page.route("**/evidence/search", lambda route: route.fulfill(status=503, body="offline"))
    page.locator("[data-evidence]").click()
    page.get_by_text("Live search unavailable.", exact=False).wait_for()
    page.keyboard.press("Escape")
    assert page.locator(".source-dialog[open]").count() == 0
    page.goto(base+"/demo.html?script")
    assert page.locator(".run-sheet section").count() == 12
    assert len(set(page.evaluate("presenters"))) == 5
    page.locator(".run-sheet section a").last.click()
    page.wait_for_url("**/demo.html#bedside")
    page.locator("#counter").filter(has_text="12 / 12").wait_for()
    browser.close()
print("Verified all 12 scenes at three sizes, live scoring, interactive controls, sources and prediction failure/mock labeling.")
