"""Capture a disposable case on the development model and check keyboard, touch layout and motion."""
import os
from pathlib import Path
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[2]
dest = Path(os.environ.get('UI_REVIEW_OUTPUT', root / 'docs/ui-review/copilot'))
dest.mkdir(parents=True, exist_ok=True)

with sync_playwright() as pw:
    executable = os.environ.get('CHROME_BINARY') or pw.chromium.executable_path
    if not Path(executable).exists():
        executable = next((Path(os.environ['LOCALAPPDATA']) / 'ms-playwright').glob('chromium-*/chrome-win64/chrome.exe'))
    browser = pw.chromium.launch(executable_path=str(executable))
    errors = []
    for device, width, height in [('laptop',1366,768), ('mobile',390,844)]:
        page = browser.new_page(viewport={'width':width, 'height':height}, has_touch=device=='mobile', reduced_motion='reduce')
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto(os.environ.get('APP_URL','http://127.0.0.1:8128'))
        page.locator('#directoryRows [data-patient="shah-demo"]').click()
        page.wait_for_function("typeof current==='function' && current()?.extraction && window.modelHealth?.model_selection==='mock'")
        page.locator('[data-tab=chart]').click()
        page.locator('#inputForm .review-foot button').click()
        page.wait_for_function("current().confirmed && current().prediction?.model?.kind==='mock'")
        page.locator('[data-tab=summary]').click()
        page.locator('.numeric').wait_for()
        page.wait_for_function("document.querySelector('copilot-ribbon canvas')?.width>0")
        page.wait_for_function("!document.querySelector('#toast').classList.contains('visible')")
        page.screenshot(path=dest/f'risk-{device}.png')
        assert 'Illustrative prediction' in page.locator('.reading .micro').inner_text().capitalize()
        page.locator('#explain').click()
        assert page.locator('#explanation .driver').count()
        page.screenshot(path=dest/f'drivers-{device}.png')
        page.locator('[data-tab=overtime]').click()
        slider=page.locator('#measurementInspector input')
        slider.focus()
        slider.press('Home')
        assert '185' in page.locator('#measurementInspector output').inner_text()
        slider.press('End')
        assert '342' in page.locator('#measurementInspector output').inner_text()
        assert '342' in page.locator('#measurementInspector blockquote').inner_text()
        page.screenshot(path=dest/f'evidence-{device}.png')
        if not page.locator('#physicianVoice').is_visible(): page.keyboard.press('Control+k')
        page.locator('[data-voice=record]').wait_for()
        page.screenshot(path=dest/f'copilot-{device}.png')
        revision = page.evaluate('current().revision')
        page.evaluate("focusVoiceTarget('troponin_trend')")
        assert page.locator('#physicianVoice').is_visible()
        assert page.locator('#resultTrend').evaluate('el=>el===document.activeElement')
        page.evaluate("focusVoiceTarget('risk_summary')")
        assert page.locator('.numeric').evaluate('el=>el===document.activeElement')
        assert page.evaluate('current().revision') == revision
        for w in ([320,390] if device=='mobile' else [834,1366,1440]):
            page.set_viewport_size({'width':w,'height':height})
            for view in ['summary','overtime','assessment','chart','encounter','history']:
                page.locator(f'[data-tab={view}]').click()
                assert page.evaluate('document.documentElement.scrollWidth<=innerWidth'),(w,view)
        page.locator('[data-tab=summary]').click()
        page.locator('#closeVoice').click()
        page.emulate_media(reduced_motion='no-preference')
        phase=page.locator('.copilot-stage copilot-ribbon').evaluate('el=>el.phase')
        page.wait_for_function('phase=>document.querySelector(".copilot-stage copilot-ribbon").phase>phase',arg=phase)
        page.locator('[data-open-copilot]').hover(position={'x':10,'y':20})
        page.wait_for_function('Math.abs(document.querySelector(".copilot-stage copilot-ribbon").x)>.01')
        if device == 'mobile':
            page.wait_for_function("['draft','error','awaiting_review'].includes(current().voiceAssessment?.status)",timeout=90000)
            page.locator('#devOpen').click()
            tilt = page.locator('#tiltControl')
            tilt.click()
            assert tilt.get_attribute('aria-pressed') == 'true'
            page.locator('#devDialog form button').click()
            # Synthetic orientation events exercise the same handler as device hardware.
            page.evaluate('''() => {
                for(const gamma of [0, 18])
                    window.dispatchEvent(new DeviceOrientationEvent('deviceorientation',{beta:15,gamma}));
            }''')
            assert page.evaluate('copilotTilt.x') > .4
            page.locator('#devOpen').click()
            tilt.click()
            assert page.evaluate('copilotTilt.x') == 0
            page.locator('#devDialog form button').click()
        page.emulate_media(reduced_motion='reduce')
        page.wait_for_function('document.querySelector(".copilot-stage copilot-ribbon").phase===0')
        print(device,'passed',flush=True)
        page.close()
    assert not errors, errors
    browser.close()
