"""Exercise one disposable browser case against a running configured local server."""
import os,time,sys,wave
from pathlib import Path
from playwright.sync_api import sync_playwright

root=Path(__file__).resolve().parents[2]
mock_run=os.getenv('VERIFY_MOCK') == '1'
out=Path(os.environ.get('UI_REVIEW_OUTPUT', root/('.evaluation/mock-ui' if mock_run else 'docs/ui-review')))
out.mkdir(exist_ok=True, parents=True)
audio=os.getenv('VOICE_LIVE_WAV')
with sync_playwright() as pw:
    exe=os.getenv('CHROME_BINARY') or next((Path(os.environ['LOCALAPPDATA'])/'ms-playwright').glob('chromium-*/chrome-win64/chrome.exe'))
    args=['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--use-file-for-fake-audio-capture='+audio] if audio else []
    browser=pw.chromium.launch(executable_path=str(exe),args=args)
    page=browser.new_page(viewport={'width':1366,'height':768},permissions=['microphone'])
    page.set_default_timeout(45000)
    page.on('pageerror',lambda e:print('JS ERROR',e,flush=True))
    page.on('response',lambda r:print(r.status,r.url.split('/')[-1],flush=True) if r.request.method=='POST' else None)
    page.goto(os.getenv('APP_URL', 'http://127.0.0.1:8128' if mock_run else 'http://127.0.0.1:8130'))
    page.locator('#directoryRows [data-patient="shah-demo"]').click()
    page.wait_for_function("typeof current === 'function' && current()?.extraction")
    def click(selector):page.locator(selector).first.click()
    def capture(name):
        page.screenshot(path=out/(name+'-laptop.png'))
        if name in ['grounded-answer','proposed-withdrawal','refreshed-history','after-apply']:
            page.set_viewport_size({'width':390,'height':844})
            page.screenshot(path=out/(name+'-mobile.png'))
            page.set_viewport_size({'width':1366,'height':768})
    def ask(words):
        page.locator('[data-voice=text]').fill(words)
        click('[data-voice=submit]')
    def wait_for_proposal():
        apply = page.locator('[data-voice=apply]')
        retry = page.locator('[data-voice=retry]')
        page.locator('[data-voice=apply]:visible, [data-voice=retry]:visible').first.wait_for(timeout=90000)
        if retry.is_visible():
            print('Proposal retry via UI:', page.locator('[data-voice=status]').inner_text(), flush=True)
            retry.click(timeout=90000)
        apply.wait_for(timeout=90000)

    def wait_assessment():
        for attempt in range(2):
            page.wait_for_function("['draft','error','awaiting_review'].includes(current().voiceAssessment?.status)", timeout=90000)
            state = page.evaluate('({status:current().voiceAssessment.status,error:current().voiceAssessment.error})')
            if state['status'] == 'draft':
                return
            print('assessment refresh', state, flush=True)
            if attempt == 0:
                page.evaluate('retryVoiceAssessment(current())')
                page.wait_for_function("current().voiceAssessment?.status==='refreshing' || current().voiceAssessment?.status==='draft'")
        raise AssertionError(state)
    click('[data-tab=chart]')
    if mock_run:
        page.once('dialog',lambda d:d.accept())
        with page.expect_response(lambda r:r.url.endswith('/extract'), timeout=120000) as extracted:
            click('#repull')
        assert extracted.value.ok
        page.wait_for_function('!current().savedExtraction && !busy.has(current().id)')
    click('#inputForm .review-foot button')
    wait_assessment()
    print('assessment',page.evaluate('current().voiceAssessment.status'),flush=True)
    click('[data-tab=summary]')
    if mock_run:
        page.wait_for_function("current().prediction?.model?.kind==='mock'")
        assert page.locator('.reading .micro').inner_text().lower().startswith('illustrative prediction')
        assert '%' in page.locator('.reading h2').inner_text()
        initial_input = page.evaluate('structuredClone(current().input)')
        assert initial_input['troponin_ng_l'] == [185, 342], initial_input['troponin_ng_l']
        initial_score = page.evaluate('current().prediction.probability')
        print('model probability',initial_score,flush=True)
        page.evaluate('scrollTo(0,0)')
        capture('illustrative-risk')
        page.set_viewport_size({'width':390,'height':844})
        page.screenshot(path=out/'illustrative-risk-mobile.png')
        page.set_viewport_size({'width':1366,'height':768})
        click('#explain')
        assert page.locator('#explanation .driver').count() > 0
        capture('illustrative-explanation')
        click('#explain')
    if page.locator('#openPhysicianVoice').get_attribute('aria-expanded')=='false': click('#openPhysicianVoice')
    if audio:
        click('[data-voice=record]')
        page.locator('[data-voice=stop]').wait_for()
        capture('listening-synthetic-input')
        with wave.open(audio,'rb') as wav: page.wait_for_timeout(1000*wav.getnframes()/wav.getframerate())
        start=time.monotonic()
        click('[data-voice=stop]')
        page.locator('[data-voice=status]').filter(has_text='Transcribing').wait_for()
        capture('transcribing')
        page.wait_for_function("activeTab==='overtime'")
        print('stop to navigation seconds',round(time.monotonic()-start,2),flush=True)
        capture('spoken-trend')
        assert page.locator('#physicianVoice').is_visible()
    ask('Could his kidney disease explain these troponin results?')
    page.locator('[data-voice=output] details').first.wait_for()
    refs=page.locator('[data-voice=output] details').filter(has=page.locator('a'))
    refs.first.locator('summary').click()
    refs.first.scroll_into_view_if_needed()
    capture('grounded-answer')
    ask('We retrieved an old ECG from twelve months ago. The same T-wave inversions and Q waves were already present.')
    wait_for_proposal()
    before=page.evaluate('current().revision')
    click('[data-voice=apply]')
    page.wait_for_function('old=>current().revision>old',arg=before)
    wait_assessment()
    if mock_run:
        page.wait_for_function('current().predictedRevision===current().revision')
        assert page.evaluate('current().prediction.probability') == initial_score
        ecg_card = page.locator('[data-voice=output] .revision-comparison')
        assert 'unchanged' in ecg_card.inner_text()
        assert 'ECG' in ecg_card.inner_text().upper()
        ecg_card.screenshot(path=out/'ecg-comparison.png')
    ask('Withdraw the 342 ng/L three-hour troponin result; it was filed under the wrong encounter.')
    wait_for_proposal()
    capture('proposed-withdrawal')
    before=page.evaluate('current().revision')
    click('[data-voice=apply]')
    page.wait_for_function('old=>current().revision>old',arg=before)
    capture('after-apply')
    wait_assessment()
    assert page.evaluate('troponinObservations(current()).map(o=>o.value)')==[185]
    if mock_run:
        page.wait_for_function("current().predictedRevision===current().revision && current().prediction?.model?.kind==='mock'")
        assert page.evaluate('current().input') == {**initial_input, 'troponin_ng_l':[185]}
        print('after withdrawal',page.evaluate('current().prediction.probability'),flush=True)
    click('[data-tab=history]')
    if page.locator('#openPhysicianVoice').get_attribute('aria-expanded')=='true': click('#openPhysicianVoice')
    comparison = page.locator('#patientContent .revision-comparison').first
    assert 'Insufficient serial results' in comparison.inner_text()
    assert 'Withdrawn' in comparison.inner_text()
    comparison.locator('summary').click()
    assert any('342' in text for text in comparison.locator('blockquote').all_inner_texts())
    comparison.locator('summary').click()
    comparison.screenshot(path=out/'withdrawal-comparison.png')
    capture('refreshed-history')
    click('[data-tab=assessment]')
    page.get_by_role('button',name='Find passages').click()
    page.get_by_role('button',name='Draft review questions').click()
    page.locator('details').filter(has_text='Evidence and uncertainty').first.wait_for()
    capture('clinical-review')
    click('[data-tab=summary]')
    brief = page.locator('.encounter-brief')
    assert '185 ng/L' in brief.inner_text() and '342' not in brief.inner_text()
    assert 'rise' not in page.locator('#askClinicalQuestion').inner_text()
    capture('revised-brief')
    print('final revision',page.evaluate('current().revision'),flush=True)
    browser.close()

