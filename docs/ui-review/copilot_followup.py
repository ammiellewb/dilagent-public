"""Exercise two grounded questions against a running development preview."""
import os
import wave
from pathlib import Path
from playwright.sync_api import sync_playwright

out = Path(os.getenv("UI_REVIEW_OUTPUT", ".evaluation/copilot-followup"))
out.mkdir(parents=True, exist_ok=True)
with sync_playwright() as pw:
    exe = Path(pw.chromium.executable_path)
    if not exe.exists():
        exe = next((Path(os.environ["LOCALAPPDATA"]) / "ms-playwright").glob("chromium-*/chrome-win64/chrome.exe"))
    audio = os.getenv("FOLLOWUP_WAV")  # A synthetic recording of a follow-up question.
    args = ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
            "--use-file-for-fake-audio-capture="+audio] if audio else []
    browser = pw.chromium.launch(executable_path=str(exe), args=args)
    page = browser.new_page(viewport={"width":1366,"height":850}, reduced_motion="reduce",permissions=["microphone"])
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    if audio:
        def voice_result(response):
            if response.ok and response.url.endswith('/voice/transcribe'):
                print("Synthetic audio transcript:", response.json().get("text"), flush=True)
            if response.ok and response.url.endswith('/voice/interpret'):
                print("Routed to", response.json()["plan"]["action"], flush=True)
        page.on("response", voice_result)
    page.goto(os.getenv("APP_URL", "http://127.0.0.1:8128"))
    page.locator('#directoryRows [data-patient="shah-demo"]').click()
    page.wait_for_function("current()?.extraction")
    page.locator('[data-tab=chart]').click()
    page.locator('#inputForm .review-foot button').click()
    page.wait_for_function("current()?.prediction?.model?.kind==='mock'")
    page.locator('[data-tab=summary]').click()
    risk = page.locator('.risk-field').bounding_box()
    panel = page.locator('#physicianVoice').bounding_box()
    assert panel and panel['x'] >= risk['x'] + risk['width'] and abs(panel['y'] - risk['y']) < 10
    page.locator('#explain').click()
    row = page.locator('.numeric-driver').first
    assert '%' in row.inner_text() and ' pp' in row.inner_text()
    print("Model detail:", row.inner_text().replace('\n', ' '), flush=True)
    page.locator('#explain').click()
    page.evaluate('scrollTo(0,0)')
    page.screenshot(path=out/'risk-and-copilot.png')
    editor = page.locator('[data-voice=text]')
    for i, question in enumerate(["Does the STEMI reperfusion passage apply to this patient?", "What findings support that interpretation?"]):
        with page.expect_response(lambda r: r.url.endswith('/voice/answer'), timeout=90000) as answer:
            if i and audio:
                page.locator('[data-voice=record]').click()
                page.locator('[data-voice=stop]').wait_for()
                with wave.open(audio, 'rb') as wav:
                    page.wait_for_timeout(1000 * wav.getnframes() / wav.getframerate() + 250)
                page.locator('[data-voice=stop]').click()
            else:
                editor.fill(question)
                editor.press('Enter')
        assert answer.value.ok, answer.value.status
        assert bool(answer.value.request.post_data_json.get('previous_answer')) == bool(i)
        page.locator('[data-voice=output] details').first.wait_for()
        assert not editor.input_value() and page.locator('[data-voice=record]').is_enabled()
        assert page.locator('.previous-exchange').count() == i
    page.locator('#closeVoice').click()
    page.locator('#openPhysicianVoice').click()
    assert page.locator('.previous-exchange').count() == 2
    page.locator('.previous-exchange').last.locator('summary').first.click()
    page.screenshot(path=out/'follow-up.png')
    for width in (1024, 768, 390, 320):
        page.set_viewport_size({"width":width,"height":844})
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1"), width
        if width == 390:
            page.evaluate('scrollTo(0,0)')
            page.screenshot(path=out/'mobile.png',full_page=True)
    page.locator('#switchCase').select_option('okafor-variant')
    if not page.locator('#physicianVoice').is_visible():
        page.locator('#openPhysicianVoice').click()
    assert page.locator('.previous-exchange').count() == 0
    assert not errors, errors
    print("Grounded follow-up, evidence, reopen, case isolation and narrow layouts passed.")
    browser.close()
