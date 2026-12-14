"""Rehearse the judge walkthrough using disposable browser contexts and synthetic samples."""
import os
from pathlib import Path

from playwright.sync_api import sync_playwright

out = Path(os.getenv("UI_REVIEW_OUTPUT", ".evaluation/judge-review"))
out.mkdir(parents=True, exist_ok=True)
base = os.getenv("APP_URL", "http://127.0.0.1:8128").rstrip("/")
errors = []
with sync_playwright() as pw:
    exe = Path(pw.chromium.executable_path)
    if not exe.exists():
        exe = next((Path(os.environ["LOCALAPPDATA"]) / "ms-playwright").glob("chromium-*/chrome-win64/chrome.exe"))
    browser = pw.chromium.launch(executable_path=str(exe))
    for width, height in [(1366, 850), (390, 844)]:
        page = browser.new_page(viewport={"width": width, "height": height}, reduced_motion="reduce")
        page.on("pageerror", lambda err: errors.append(str(err)))

        def capture(name):
            page.screenshot(path=out / f"{name}-{width}.png", animations="disabled")
            assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1"), name

        page.goto(base)
        shah = page.locator('#directoryRows [data-patient="shah-demo"]')
        shah.wait_for()
        capture("landing")
        shah.click()
        page.locator('.view-switch summary').click()
        page.get_by_role('link', name='How it works').click()
        capture("map")
        page.locator('.map-node[href="#chart"]').click()
        page.get_by_role("button", name="Troponin · 342", exact=False).click()
        assert "342" in page.locator("blockquote").inner_text()
        capture("chart")
        page.locator("#next").click()
        page.locator("[data-request=score]").click()
        page.get_by_text("Illustrative prediction", exact=True).wait_for()
        assert page.locator(".bar-row").count() == 5
        capture("model")
        page.locator("#next").click()
        if os.getenv("REVIEW_LIVE_EVIDENCE") and width == 1366:
            page.locator("[data-request=evidence]").click()
            page.locator(".passage-list details a").first.wait_for(timeout=65000)
            capture("evidence")
            page.locator("[data-request=review]").click()
            page.wait_for_function("document.querySelectorAll('.passage-list').length===2", timeout=65000)
        page.locator("#next").click()
        page.locator("[data-trace]").last.click()
        assert page.locator(".trace-result strong").count() == 2
        capture("revision")
        page.locator("#next").click()
        assert page.locator(".care-routes a").count() == 3
        page.context.close()
    browser.close()
assert not errors, errors
print("Completed desktop and mobile walkthrough, active scoring and care-team navigation.")
