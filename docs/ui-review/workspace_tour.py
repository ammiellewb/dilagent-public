"""Rehearse the in-product spotlight tour against a running instance using a fresh browser profile."""
import os
from pathlib import Path

from playwright.sync_api import sync_playwright

base = os.getenv("APP_URL", "http://127.0.0.1:8135")
out = Path(os.getenv("UI_REVIEW_OUTPUT", ".evaluation/workspace-tour"))
out.mkdir(parents=True, exist_ok=True)
with sync_playwright() as pw:
    exe = Path(os.getenv("CHROME_BINARY", pw.chromium.executable_path))
    if not exe.exists() and os.getenv("LOCALAPPDATA"):
        exe = next((Path(os.environ["LOCALAPPDATA"]) / "ms-playwright").glob("chromium-*/chrome-win64/chrome.exe"))
    browser = pw.chromium.launch(executable_path=str(exe))
    for width, height in [(1366,768), (390,844), (320,650)]:
        p = browser.new_page(viewport={"width":width,"height":height},
                             reduced_motion="no-preference" if width==1366 else "reduce")
        errors = []
        p.on("pageerror", lambda error: errors.append(str(error)))
        p.goto(base if width==1366 else base+"/?tour=1")
        if width==1366:
            p.get_by_role('button',name='Start tour').click()
        guide=p.locator("#workspace-guide")
        guide.get_by_role("heading",name="Prepare Shah’s chart").wait_for()
        assert not p.evaluate("current().confirmed")
        if width==320:
            guide.get_by_role("button",name="Begin tour").click()
            assert p.locator(".reading .numeric").count()==0
            guide.get_by_role("button",name="Review chart").click()
        p.locator("#inputForm .review-foot button").click()
        p.wait_for_function("scoreIsCurrent(current())")
        guide.get_by_role("button",name="Begin tour").click()
        for i in range(16):
            if i:
                guide.locator('[data-guide=next]').click()
            p.wait_for_function("document.querySelector('.guide-status')?.textContent === ''", timeout=14000)
            assert guide.locator(".guide-count").inner_text() == f"{i+1:02d} / 16"
            timing = guide.locator(".guide-credit strong").inner_text()
            assert timing[:1].isdigit() and "·" not in timing, timing
            assert guide.locator('.guide-script').get_attribute('href').endswith(f'#stop-{i+1}')
            try:
                p.wait_for_function("document.querySelector('.guide-ring')?.getBoundingClientRect().height > 5", timeout=12000)
            except Exception as error:
                p.screenshot(path=out/f'{width}-{i+1:02d}-missing.png')
                raise AssertionError((width,i+1,guide.inner_text(),p.frames[-1].url.split('?')[0])) from error
            assert p.evaluate("document.documentElement.scrollWidth <= innerWidth"), (width,i)
            if i==0:
                p.wait_for_function("document.querySelector('.guide-card p').textContent.includes(document.querySelector('.reading .numeric').textContent.trim())")
                assert "0:00" in guide.locator(".guide-credit").inner_text()
                guide.get_by_role('button',name='Hide guide to explore').click()
                guide.locator('.guide-resume').click()
            if i in (1,2):
                state=p.evaluate("({points:modelAssessments(current()),input:current().input})")
                values=[185] if i==1 else [185,342]
                live=p.request.post(base+"/predict",data=dict(state["input"],troponin_ng_l=values)).json()
                assert p.locator(".cutoff-prob").inner_text() == f'{live["probability"]:.1%}'
                assert str(values[-1]) in p.locator("#cutoffReading").inner_text()
                if live["model"]["kind"]=="mock":
                    assert "Illustrative prediction" in p.locator("#cutoffReading").inner_text()
                assert ("342" in p.locator("#timedEvidence").inner_text()) == (i==2)
                if i==2:
                    assert "percentage points" in p.locator(".cutoff-change").inner_text()
                    slider=p.locator("#evidenceCutoff")
                    slider.fill("0")
                    assert "342" not in p.locator("#timedEvidence").inner_text()
                    slider.fill("3")
            if i==3:
                field=p.locator('#physicianVoice textarea').first
                guide.get_by_role('button',name='Use case question').click()
                assert "?" in field.input_value()
                field.press('ArrowRight')
                assert guide.locator(".guide-count").inner_text().startswith('04')
                if width==1366 and os.getenv("TOUR_LIVE_UPDATE")=="1":
                    revision=p.evaluate("current().revision")
                    p.locator('[data-voice=submit]').click()
                    p.locator('[data-voice=output] details').first.wait_for(timeout=90000)
                    assert p.evaluate("current().revision")==revision
            if i==4:
                field=p.locator('#physicianVoice textarea').first
                field.fill('')
                guide.get_by_role('button',name='Use sample request').click()
                assert '342 ng/L' in field.input_value()
                if width==1366 and os.getenv("TOUR_LIVE_UPDATE")=="1":
                    revision=p.evaluate("current().revision")
                    p.locator('[data-voice=submit]').click()
                    p.locator('[data-voice=apply]').wait_for(timeout=60000)
                    assert p.evaluate("current().revision")==revision
                    p.locator('[data-voice=apply]').click()
                    p.wait_for_function("current().revision > "+str(revision))
            if i in (5,6):
                if width==1366 and os.getenv("TOUR_LIVE_UPDATE")=="1":
                    assert p.locator(".revision-comparison" if i==5 else "#voiceAssessment").first.is_visible()
                    if i==6:
                        p.wait_for_function("current().voiceAssessment?.status==='draft' && current().voiceAssessment.case_revision===current().revision",timeout=90000)
                else:
                    proof=p.frames[-1].locator(".trace-proof").inner_text()
                    assert ("185 ng/L remains active" if i==5 else "Prior troponin rise removed") in proof
                    assert "Passed" in proof and "pending" in proof
            if i==7:
                scope=p.locator('.guideline-scope[open]')
                quotes=scope.locator('blockquote').all_text_contents()
                assert quotes and quotes == p.evaluate("Array.from(new Set(factsOf(current()).filter(f=>f.field==='ecg_st_elevation').map(f=>f.source_text).filter(Boolean)))")
                assert '2019-STEMI-Guidelines.pdf' in scope.locator('a').get_attribute('href')
                if width==1366 and os.getenv("TOUR_LIVE_UPDATE")=="1":
                    with p.expect_response(lambda r: r.url.endswith('/evidence/search'),timeout=90000) as result:
                        p.get_by_role('button', name='Find guidance').click()
                    assert result.value.ok
                    if result.value.json()['passages']:
                        p.locator('#guidancePanel .card-body .guidance-source').first.wait_for(state='attached',timeout=90000)
            if i in (10, 11):
                # A late assessment or survey can replace the entire physician surface.
                p.evaluate("render()")
                p.wait_for_function("document.querySelector('#model-validation')?.open && !document.querySelector('#explanation').hidden", timeout=4000)
            if i==10:
                p.wait_for_function("""() => {
                    const img = document.querySelector('#model-validation img');
                    if (!img?.complete || !img.naturalWidth) return false;
                    const r = img.getBoundingClientRect();
                    return r.width >= 180 && document.elementFromPoint(r.x+r.width/2, r.y+r.height/2) === img;
                }""", timeout=4000)
            if i==11:
                assert "1.17%" in p.locator(".timing-study").inner_text()
            if i==12:
                assert 'NEWS2' in p.frames[-1].locator('.news2-now').inner_text()
                history = p.frames[-1].locator('#checkinHistory')
                status = p.request.get(base + '/pain-checks/shah-demo').json() or {}
                visit = p.request.get(base + '/patient-view/by-patient/shah-demo')
                if not (status.get('messages') or status.get('ratings') or (visit.ok and visit.json()['submissions'])):
                    history.get_by_text('Pain 2/10 → 5/10').wait_for()
                    guide.get_by_text('Rehearsal example.', exact=False).wait_for()
                    assert 'synthetic survey responses' in history.inner_text()
                    assert 'Recorded locally · no text sent' in history.inner_text()
                    assert 'Pain spreading' in history.locator('li').first.inner_text()
            if i==13:
                assert 'SBAR' in p.frames[-1].locator('.handoff-summary').inner_text()
            if i==14:
                result=p.frames[-1].locator('.result, .result-letter').first
                result.locator('.numbers summary').first.click()
                assert 'ng/L' in result.inner_text()
            if i==15:
                assert "5:00" in guide.locator(".guide-credit").inner_text()
            if width!=320:
                p.screenshot(path=out/f'{width}-{i+1:02d}.png',animations='disabled')
        guide.get_by_role('button',name='Finish').click()
        assert guide.count()==0 and p.locator('.guide-workspace').count()==0
        assert p.locator('#directoryRows').is_visible()
        p.get_by_role('button',name='Start tour').click()
        p.keyboard.press('ArrowRight')
        p.keyboard.press('ArrowLeft')
        assert guide.locator('.guide-count').inner_text()=='01 / 16'
        if width==1366 and os.getenv("TOUR_LIVE_UPDATE")=="1":
            p.keyboard.press('ArrowRight')
            p.keyboard.press('ArrowRight')
            guide.get_by_role("heading",name="Where does the evidence stop?").wait_for()
            assert "342" not in p.locator("#timedEvidence").inner_text()
            assert "percentage points" not in p.locator(".cutoff-change").inner_text()
        p.keyboard.press('Escape')
        assert guide.count()==0
        # A teammate can also launch the tour from another chart and return to it.
        p.locator('#directoryRows [data-patient]').last.click()
        origin=p.evaluate('current().id')
        launch=p.get_by_role('button', name='Start tour')
        bounds=launch.bounding_box()
        assert bounds and bounds['x'] >= 0 and bounds['x'] + bounds['width'] <= width
        launch.click()
        guide.locator('.guide-count').wait_for()
        p.keyboard.press('Escape')
        assert p.evaluate('current().id') == origin
        assert launch.evaluate('button => button === document.activeElement')
        assert not errors, errors
        p.close()
    # A missing feature must leave the presentation controls usable.
    p=browser.new_page()
    p.route("**/care.html?view=nurse*", lambda route: route.fulfill(status=503, body="Nurse page unavailable"))
    p.goto(base+"/?tour=1")
    guide=p.locator("#workspace-guide")
    for _ in range(14):
        guide.locator("[data-guide=next]").click()
    guide.get_by_text("This feature is unavailable",exact=False).wait_for(timeout=16000)
    guide.locator("[data-guide=next]").click()
    guide.locator("[data-guide=next]").click()
    assert "how are you feeling" in guide.locator("h2").inner_text()
    guide.get_by_role("button",name="Finish").click()
    assert p.locator("#directoryRows").is_visible()
    p.goto(base+"/tour-notes.html#stop-11")
    assert p.locator("#tour-run-sheet section").count()==16
    assert p.locator(".presenter-cue").count()==16
    assert "0:00" in p.locator("#tour-run-sheet section small").first.inner_text()
    assert "5:00" in p.locator("#tour-run-sheet section small").last.inner_text()
    assert p.locator('#stop-11 h2').bounding_box()['y'] < 150
    # The actual feature and opening must handle a genuinely missing scoring response.
    p=browser.new_page()
    p.route("**/predict",lambda route:route.fulfill(status=503,body="unavailable"))
    p.goto(base+"/?tour=1")
    p.locator("#inputForm .review-foot button").click()
    p.wait_for_function("current().confirmed && !busy.has(current().id)")
    guide=p.locator("#workspace-guide")
    guide.get_by_role("button",name="Begin tour").click()
    assert p.locator(".reading .numeric").count()==0
    guide.locator("[data-guide=next]").click()
    assert p.locator(".cutoff-prob").inner_text()=="—"
    assert p.locator(".response-scale").is_hidden()
    assert "unavailable" in p.locator(".cutoff-change").inner_text().lower()
    browser.close()
print("16 live presentation stops verified at 1366, 390 and 320 px.")
