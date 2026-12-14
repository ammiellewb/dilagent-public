"""Capture the opening clinical brief in each model mode."""
import os
from pathlib import Path
from playwright.sync_api import sync_playwright

out = Path(os.getenv("UI_REVIEW_OUTPUT", "docs/ui-review/opening-brief"))
out.mkdir(parents=True, exist_ok=True)
with sync_playwright() as pw:
    exe = Path(pw.chromium.executable_path)
    if not exe.exists():
        exe = next((Path(os.environ["LOCALAPPDATA"]) / "ms-playwright").glob("chromium-*/chrome-win64/chrome.exe"))
    browser = pw.chromium.launch(executable_path=str(exe))
    for device,w,h in [('desktop',1366,768),('mobile',390,844)]:
        for mode,port in [('development',8128),('demo',8130)]:
            page = browser.new_page(viewport={'width':w,'height':h}, reduced_motion='reduce')
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.goto(f'http://127.0.0.1:{port}')
            page.locator('#directoryRows [data-patient="shah-demo"]').click()
            page.wait_for_function("typeof current === 'function' && current()?.extraction")
            page.locator('#askClinicalQuestion').click()
            page.locator('#inputForm .review-foot button').click()
            page.wait_for_function("current().confirmed && !busy.has(current().id)")
            page.locator('[data-tab=summary]').click()
            label = page.locator('.reading')
            assert ('Illustrative prediction' if mode=='development' else 'Prediction unavailable').lower() in label.inner_text().lower()
            assert '185 → 342' in page.locator('.encounter-brief').inner_text()
            assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
            page.wait_for_function("!document.querySelector('#toast').classList.contains('visible')")
            page.evaluate('scrollTo(0,0)')
            page.screenshot(path=out/f'{mode}-{device}.png')
            page.locator('.brief-row summary').nth(1).click()
            assert 'No ST-segment elevation' in page.locator('.brief-row[open]').inner_text()
            if os.getenv("BRIEF_LIVE") and mode == "development" and device == "desktop":
                revision = page.evaluate("current().revision")
                with page.expect_response(lambda r: r.url.endswith('/voice/answer'), timeout=120000) as answer:
                    page.locator('#askClinicalQuestion').click()
                assert answer.value.ok, answer.value.status
                result = answer.value.json()
                assert result['facts'] and result['passages']
                assert page.evaluate("current().revision") == revision
                output = page.locator('[data-voice=output]')
                output.locator('details').first.wait_for()
                with page.expect_response(lambda r: r.url.endswith('/voice/answer'), timeout=120000) as scope:
                    editor = page.locator('[data-voice=text]')
                    editor.fill('Does the STEMI reperfusion passage apply to this patient?')
                    editor.press('Enter')
                assert scope.value.ok and 'unestablished' in scope.value.json()['items'][0]['text']
                output.locator('details').last.locator('summary').click()
                output.screenshot(path=out/'stemi-passage.png')
                assert page.evaluate("current().revision") == revision
            assert not errors, errors
            page.close()
    browser.close()
