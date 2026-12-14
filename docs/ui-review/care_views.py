"""Check the patient and nursing workspaces with disposable same-origin browser storage."""
import os
import time
from urllib.parse import parse_qs, urlsplit
from pathlib import Path
from playwright.sync_api import sync_playwright

out = Path(os.getenv("UI_REVIEW_OUTPUT", ".evaluation/care-views"))
out.mkdir(exist_ok=True, parents=True)
url = os.getenv("APP_URL", "http://127.0.0.1:8128")
with sync_playwright() as pw:
    exe = Path(pw.chromium.executable_path)
    if not exe.exists():
        exe = next((Path(os.environ["LOCALAPPDATA"]) / "ms-playwright").glob("chromium-*/chrome-win64/chrome.exe"))
    browser = pw.chromium.launch(executable_path=str(exe))
    context = browser.new_context(viewport={"width":1366,"height":850}, reduced_motion="reduce",
                                  permissions=["clipboard-read", "clipboard-write"])
    errors = []
    context.on("page", lambda p: p.on("pageerror", lambda e: errors.append(str(e))))
    physician = context.new_page()
    physician.goto(url)
    physician.locator("#advanceClock").click()  # The 3 h sample is now available to the phone brief.
    physician.locator('#directoryRows [data-patient="shah-demo"]').click()
    physician.wait_for_function("typeof current==='function' && current()?.extraction")
    physician.locator('#pvBtn').click()
    physician.locator('#pvOpen').wait_for()
    physician.locator('#pvClose').click()
    # Role switcher: same-tab links that keep the open patient. Opened here in their own pages so the
    # physician, patient and nurse views can be watched side by side.
    tabs = []
    for label in ("Patient", "Nurse"):
        href = physician.locator('.desk-actions .role-switch a', has_text=label).get_attribute('href')
        assert f"case={physician.evaluate('current().id')}" in href, href
        page = context.new_page(); page.goto(url.rstrip('/') + '/' + href)
        if label == "Nurse":                     # the patient view becomes the patient's own phone page (no clinician switcher)
            page.locator('main h1').wait_for()
            assert page.locator('#roleSwitch .role.on').inner_text() == label
        tabs.append(page)
    patient,nurse = tabs
    patient.wait_for_url("**/patient.html?t=*")
    assert "not ready to share" in patient.locator('.result').inner_text()
    assert "185" not in patient.locator('main').inner_text()
    nurse.get_by_role("button", name="Prepare handoff").click()
    assert "confirmation pending" in nurse.locator('.nurse-content .ledger h2').inner_text()
    physician.locator('[data-tab=chart]').click()
    physician.locator('#inputForm .review-foot button').click()
    physician.wait_for_function("current().prediction?.model?.kind==='mock'")
    brief_url = url + "/patient-view/" + parse_qs(urlsplit(patient.url).query)["t"][0]
    def wait_for_shared_results(count):
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            brief = patient.request.get(brief_url).json()
            if brief["results_confirmed"] and len(brief["troponins"]) == count:
                patient.reload()
                return
            time.sleep(.2)
        raise AssertionError("Phone brief did not receive the confirmed chart revision")
    wait_for_shared_results(2)
    patient.get_by_text("Your latest troponin level was higher than your first.",exact=True).wait_for()
    assert "%" not in patient.locator('main').inner_text()
    patient.locator('.numbers summary').first.click()
    assert '342' in patient.locator('.numbers ol').inner_text()
    patient.locator('[data-q]').first.check()
    patient.locator('#ownQ').fill('Can we go over the timing together?')
    patient.locator('#showQs').click()
    assert patient.locator('dialog[open] li').count()==2
    patient.locator('dialog button').click()
    nurse.locator('#bedside').fill('Patient asks to review the blood test timing.')
    nurse.locator('#request').fill('Please review the serial results at handover.')
    nurse.locator('#copyHandoff').click()
    nurse.get_by_text('Copied to clipboard',exact=False).wait_for()
    copied=nurse.evaluate("navigator.clipboard.readText()")
    assert '342 ng/L' in copied and 'Please review' in copied and 'Patient asks' in copied
    nurse.evaluate("Object.defineProperty(navigator.clipboard,'writeText',{configurable:true,value:async()=>{throw Error('test clipboard denied')}})")
    nurse.locator('#copyHandoff').click()
    nurse.get_by_text('Clipboard unavailable.',exact=False).wait_for()
    nurse.evaluate("delete navigator.clipboard.writeText")
    nurse.get_by_role("button", name="Bedside",exact=True).click()
    # Nurse vitals: NEWS2, red flags, and the flag on the physician roster.
    assert "consciousness not recorded" in nurse.locator('.flags').inner_text()   # unrecorded ACVPU: NEWS2 incomplete, not normal
    assert "4 so far" in nurse.locator('.news2-now').inner_text()                 # partial total stated plainly
    assert nurse.locator('.acvpu-quick [data-acvpu]').count() == 5               # one-tap ACVPU offered
    assert nurse.locator('td.pain', has_text='Denies').count() == 1               # never "None"
    assert not nurse.locator('.phys-detail').evaluate("d => d.open")             # physician detail closed by default
    nurse.locator('#openVitals').click()
    for k, v in {"rr": "22", "spo2": "91", "sbp": "130", "dbp": "80", "hr": "104", "temp": "37"}.items():
        nurse.locator(f'#vf-{k}').fill(v)
    nurse.locator('#vf-onO2').select_option('air'); nurse.locator('#vf-acvpu').select_option('A'); nurse.locator('#vf-chestPain').select_option('new')
    nurse.locator('#vitalsForm button[type=submit]').click()
    nurse.locator('.flag.call', has_text='New chest pain').wait_for()
    assert nurse.locator('.flag.call', has_text='Low oxygen').count() == 1
    assert 'NEWS2 6' in nurse.locator('.news2-now').inner_text()
    physician.evaluate("showPatients()")
    physician.locator('.roster-flag.nurse.call', has_text='NEWS2 6').wait_for()
    assert not physician.evaluate("localStorage.getItem(storageKey).includes('chestPain')")  # nurse vitals never enter the chart store
    physician.evaluate("openPatient('shah-demo')")
    listing = context.new_page()
    listing.goto(url+'/care.html?view=nurse')
    listing.locator('.pt-row').first.wait_for()
    total = listing.evaluate('CASES.length')
    assert listing.locator('.pt-row').count() + listing.locator('.pt-quiet').count() == total
    assert listing.locator('.pt-quiet a.pull').count() == listing.locator('.pt-quiet').count()   # unpulled charts: one quiet line + Pull chart
    assert f'Showing {total} of {total}' in listing.locator('.assign.chip summary').inner_text()
    assert listing.locator('.pt-quiet a.pull').count() == listing.locator('.pt-quiet').count()   # unpulled charts: one quiet line + Pull chart
    assert 'call' in listing.locator('.pt-row').first.get_attribute('class')          # call-level flags sort first
    assert 'call' in listing.locator('.pt-row', has_text='Shah').get_attribute('class')  # Shah's new chest pain is call-level
    listing.screenshot(path=out/"nurse-list.png", full_page=True)
    listing.close()
    if os.getenv("CARE_LIVE_DRAFT") == "1":
        nurse.get_by_role("button", name="Prepare handoff").click()
        nurse.locator('#draftSbar').click()
        nurse.locator('.ai-draft .sbar-line').first.wait_for(timeout=120000)
        nurse.wait_for_function("!document.querySelector('.conf .wait')", timeout=90000)
        assert 'AI confidence' in nurse.locator('.conf').inner_text()
        nurse.get_by_role("button", name="Bedside",exact=True).click()
    for width, device in [(1366,"desktop"),(390,"mobile"),(320,"compact")]:
        for p, role in [(patient,"patient"),(nurse,"nurse")]:
            p.set_viewport_size({"width":width,"height":850})
            assert p.evaluate("document.documentElement.scrollWidth<=innerWidth"), (device,role)
            if width!=320:
                p.screenshot(path=out/f"{role}-{device}.png",full_page=True)
    nurse.get_by_role("button", name="Prepare handoff").click()
    nurse.set_viewport_size({"width":980,"height":820})
    nurse.screenshot(path=out/"nurse-handoff.png",full_page=True)
    if os.getenv("CARE_LIVE_UPDATE") == "1":
        physician.locator('[data-tab=summary]').click()
        if not physician.locator('#physicianVoice').is_visible():
            physician.locator('#openPhysicianVoice').click()
        physician.locator('[data-voice=text]').fill('Withdraw the 342 ng/L three-hour troponin result because it was filed under the wrong encounter.')
        physician.locator('[data-voice=submit]').click()
        physician.locator('[data-voice=apply]:visible, [data-voice=retry]:visible').first.wait_for(timeout=90000)
        if physician.locator('[data-voice=retry]').is_visible():
            physician.locator('[data-voice=retry]').click(timeout=90000)
        physician.locator('[data-voice=apply]').click(timeout=90000)
        nurse.get_by_text('One troponin result was withdrawn in this revision.',exact=False).wait_for(timeout=90000)
    else:
        # Simulate another tab persisting the next confirmed revision. The physician reducer
        # and the actual proposal workflow have their own tests. This checks reactivity at the storage boundary.
        physician.evaluate("""() => {
          const p=current();
          p.revision++;
          for (const o of p.temporal.observations) if (o.value===342 && /troponin/i.test(o.test)) o.retraction={revision:p.revision};
          persist(); render();
        }""")
    wait_for_shared_results(1)
    patient.get_by_text("Your first heart blood test is back.",exact=True).wait_for()
    assert '342' not in patient.locator('.numbers ol').inner_text()
    assert nurse.locator('#bedside').input_value()==''
    assert nurse.locator('#request').input_value()==''
    assert nurse.locator('#copyHandoff').is_disabled()
    assert 'previous draft was cleared' in nurse.locator('#copyStatus').inner_text()
    assert '342 ng/L' not in nurse.locator('.handoff').inner_text()
    other=context.new_page()
    other.goto(url+'/care.html?view=patient&case=missing')
    other.get_by_text('Encounter unavailable',exact=True).wait_for()
    assert 'Mr. Shah' not in other.locator('main').inner_text()
    # Isolated contract fixture for the unavailable approved-model export.
    approved = browser.new_context()
    # Isolate the original care component's approved-score contract from the phone-page redirect.
    # The normal phone route was exercised above and always omits the probability.
    approved.route("**/care-survey.js", lambda route: route.fulfill(content_type="text/javascript", body=""))
    approved.route("**/health", lambda route: route.fulfill(json={
        "model_selection":"approved","model_version":"fixture-version","model_status":"ready"
    }))
    fixture = approved.new_page()
    fixture.goto(url+'/care.html?view=patient&case=contract')
    fixture.evaluate("""() => {
      const p={id:'contract',name:'Contract fixture',revision:3,confirmed:true,
               predictedRevision:3, prediction:{model_status:'ready', probability:0.12,
               model:{kind:'approved',version:'fixture-version'}}};
      localStorage.setItem(clinicalStorageKey('approved'),JSON.stringify({version:2,patients:[p]}));
    }""")
    fixture.reload()
    fixture.get_by_text('See my computer estimate',exact=True).click()
    assert '12%' in fixture.locator('.numbers').inner_text()
    for field,value in [('version','earlier-version'),('kind','mock')]:
        fixture.evaluate("""([field,value]) => {
          const key=clinicalStorageKey('approved'), s=JSON.parse(localStorage.getItem(key));
          s.patients[0].prediction.model={kind:'approved',version:'fixture-version',[field]:value};
          localStorage.setItem(key,JSON.stringify(s));
        }""", [field,value])
        fixture.reload()
        fixture.locator('.visit-head').wait_for()
        assert not fixture.get_by_text('See my computer estimate').count()
    fixture.route("**/health", lambda route: route.fulfill(status=503))
    fixture.reload()
    fixture.get_by_text('Encounter unavailable',exact=True).wait_for()
    assert '12%' not in fixture.locator('main').inner_text()
    approved.close()
    if os.getenv("CARE_LOG_CHECKINS") == "1":
        # Exercise the real survey and SMS APIs on a disposable local log-sender instance.
        assert urlsplit(url).hostname in {"127.0.0.1", "localhost"}
        endpoint = url + "/pain-checks/shah-demo/survey"
        setup = nurse.request.post(endpoint, data={"on": False, "phone": "4165550123"}).json()
        assert setup["sender"] == "log"
        assert nurse.request.post(endpoint, data={"on": True}).json()["messages"][-1]["outcome"] == "recorded"
        assert nurse.request.post(endpoint, data={"on": False}).ok
        for answers in [
            {"feeling": "same", "symptoms": ["none"], "pain_score": 0},
            {"feeling": "worse", "symptoms": ["spreading_pain", "sweating"], "pain_score": 4, "health_today": 52},
        ]:
            assert patient.request.post(brief_url + "/survey", data=answers).ok
        nurse.reload()
        history = nurse.locator("#checkinHistory")
        history.get_by_text("Pain 0/10 → 4/10").wait_for()
        rows = history.locator("li")
        assert "Pain spreading" in rows.nth(0).inner_text() and "Health 52/100" in rows.nth(0).inner_text()
        assert "Health not rated" in rows.nth(1).inner_text()
        assert "Recorded locally · no text sent" in rows.nth(2).inner_text()
        assert not history.locator("#checkinExample").count()
        history.screenshot(path=out/"nurse-checkins-live.png")
    assert not errors,errors
    print("Desktop, mobile, handoff, revision change and case isolation passed.")
    browser.close()
