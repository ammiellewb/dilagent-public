"""Browser checks for review priorities, evidence cutoff, and a manual chart correction."""
import os
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT=Path(__file__).resolve().parents[2]
OUT=Path(os.environ.get("UI_REVIEW_OUTPUT",ROOT/"docs/ui-review/decision-review"))
OUT.mkdir(parents=True,exist_ok=True)

with sync_playwright() as pw:
    exe=os.environ.get("CHROME_BINARY") or pw.chromium.executable_path
    if not Path(exe).exists():
        exe=next((Path(os.environ["LOCALAPPDATA"])/"ms-playwright").glob("chromium-*/chrome-win64/chrome.exe"))
    browser=pw.chromium.launch(executable_path=str(exe))
    for device,width,height in [('laptop',1366,768),('mobile',390,844)]:
        page=browser.new_page(viewport={'width':width,'height':height},reduced_motion='reduce')
        errors=[]
        page.on('pageerror',lambda err:errors.append(str(err)))
        page.goto(os.getenv('APP_URL','http://127.0.0.1:8128'))
        page.locator('#directoryRows [data-patient="shah-demo"]').click()
        page.wait_for_function("typeof current==='function' && current()?.extraction")
        page.locator('[data-tab=chart]').click()
        first=page.locator('.review-priorities')
        assert '342' in first.inner_text()
        first.locator('button[data-fact]').first.click()
        assert page.locator('#sourceMark').count()
        first.scroll_into_view_if_needed()
        first.screenshot(path=OUT/f'review-first-{device}.png')
        page.locator('#inputForm .review-foot button').click()
        page.wait_for_function("current().prediction?.model?.kind==='mock'")
        page.locator('[data-tab=overtime]').click()
        cutoff=page.locator('#evidenceCutoff')
        cutoff.focus()
        cutoff.press('Home')
        assert '185' in page.locator('#timedEvidence').inner_text()
        assert '342' not in page.locator('#timedEvidence').inner_text()
        page.wait_for_function("!document.querySelector('#toast').classList.contains('visible')")
        page.locator('#patientContent .case-sheet').screenshot(path=OUT/f'arrival-{device}.png')
        cutoff.press('End')
        assert '342' in page.locator('#timedEvidence').inner_text()
        assert 'Available +3h' in page.locator('#timedEvidence').inner_text()
        page.locator('[data-tab=chart]').click()
        page.locator('input[name=age]').fill('65')
        page.evaluate('render()')
        assert page.locator('input[name=age]').input_value() == '65'
        page.locator('#inputForm .review-foot button').click()
        page.wait_for_function("current().confirmedReviews?.length===2 && current().confirmedReviews.at(-1).score")
        page.locator('[data-tab=history]').click()
        comparison=page.locator('.revision-comparison').first
        assert '65' in comparison.inner_text() and '64' in comparison.inner_text()
        page.reload()
        page.locator('#directoryRows [data-patient="shah-demo"]').click()
        page.wait_for_function("typeof current==='function' && current()?.confirmedReviews?.length===2")
        page.locator('[data-tab=history]').click()
        assert '65' in page.locator('.revision-comparison').first.inner_text()
        # Explicit synthetic timing variation. The collected sample is pending until 4 h.
        page.evaluate("current().temporal.observations.find(o=>o.value===342 && /troponin/i.test(o.test)).availableAt=4")
        page.locator('[data-tab=overtime]').click()
        cutoff=page.locator('#evidenceCutoff')
        cutoff.focus()
        cutoff.press('Home')
        for _ in range(3):
            cutoff.press('ArrowRight')
        assert '342' not in page.locator('#timedEvidence').inner_text()
        assert 'result unavailable' in page.locator('#timedEvidence').inner_text()
        page.locator('#fullTimeline').click()
        assert not page.locator('#fullWindowStrip').is_visible()
        assert all('342' not in value for value in page.locator('#observationsTable .time-result').all_inner_texts())
        page.locator('[data-tab=summary]').click()
        page.locator('[data-tab=overtime]').click()
        cutoff.focus()
        cutoff.press('ArrowRight')
        assert '342' in page.locator('#timedEvidence').inner_text()
        assert 'Available +4h' in page.locator('#timedEvidence').inner_text()
        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
        assert not errors, errors
        page.close()
        print(device,'confirmed',flush=True)
    browser.close()
