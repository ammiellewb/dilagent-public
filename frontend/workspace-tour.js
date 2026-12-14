/* Guided screenshare. Clinical controls remain owned by their respective workspaces. */
(() => {
  'use strict';
  const shah = 'shah-demo';
  const nurse = 'care.html?view=nurse&case=shah-demo';
  const patient = 'care.html?view=patient&case=shah-demo';
  const chapters = [
    { title: 'Bed 12 · Evening shift', rubric: 'Clinical impact' },
    { title: 'Cohere · Chart correction', rubric: 'Use of Cohere' },
    { title: 'The evidence for the model', rubric: 'Prediction task' },
    { title: 'At the bedside', rubric: 'Creativity & ambition' },
  ];
  const preparation = {
    who: 'Presenter',
    title: 'Prepare Shah’s chart',
    text: 'Before sharing your screen, review the admission findings. Choose Confirm chart & score, then begin the five-minute case.',
    tab: 'chart',
    target: '.review-foot, #pullChart',
    action: 'prepare',
  };
  const steps = [
    {
      who: "Mahek",
      title: "5:30 p.m. Who needs a second look?",
      text: "Dr. White is about to hand over bed 12. What do Shah’s first six hours tell him about a possible heart attack?",
      tab: "summary",
      action: "opening",
      target: ".risk-field",
      script: "It’s five thirty. Shah came in short of breath. Before handover, Dr. White wants to know whether a heart attack could explain it. Here is the estimate from his chart and the findings driving it.",
      cue: "Read the percentage and one named driver on Risk. If scoring is unavailable, say so.",
      seconds: 19,
    },
    {
      who: "Mahek",
      title: "What did the first sample tell us?",
      text: "Only troponin changes in this replay. The rest of Shah’s confirmed inputs stay fixed.",
      tab: "overtime",
      action: "first",
      target: "#evidenceReplay",
      script: "Let’s rewind the blood tests. This is the first result the team could see. We can ask the same model what it would estimate with just this sample.",
      cue: "Point to the first troponin in ng/L and its estimate.",
      seconds: 14,
    },
    {
      who: "Mahek",
      title: "What did the repeat add?",
      text: "Move the evidence cutoff. A result only enters the comparison once it was available to the team.",
      tab: "overtime",
      action: "latest",
      target: "#evidenceReplay",
      script: "Now the repeat is available. Watch the change in percentage points. That gives Dr. White a reason to look at the trend alongside Shah’s ECG before handover.",
      cue: "Drag the cutoff back once, then return to the latest sample. If there is only one result time, explain why there is no comparison.",
      seconds: 17,
    },
    {
      who: "Mahek",
      title: "How should we interpret Shah’s troponin?",
      text: "Ask the copilot about Shah’s troponin. Follow up by asking which chart finding supports its answer.",
      tab: "summary",
      action: "voice",
      target: "#physicianVoice",
      script: "Shah also has kidney disease. How does that affect the troponin interpretation? Cohere Transcribe handles dictated questions. I can also type, then ask which chart finding supports the answer. Anirudh, suppose the lab calls back.",
      cue: "Use case question, then Send. Point to one returned source if available. Advance on time if the service is slow.",
      seconds: 25,
    },
    {
      who: "Anirudh",
      title: "“That repeat belongs to another encounter.”",
      text: "Send the fictional correction. Check the sample, value and collection time before choosing Apply update.",
      tab: "summary",
      action: "correction",
      target: "#physicianVoice",
      script: "The lab calls. The three-hour troponin belongs to another encounter. Our default router, Command A+, turns that correction into a proposal. I check the value and timestamp before applying it to Shah’s chart.",
      cue: "Use sample request, Send, then inspect the proposal. Only apply it if it identifies the intended result.",
      seconds: 24,
    },
    {
      who: "Anirudh",
      title: "Which result survives the correction?",
      text: "Recorded Command A+ test on the synthetic case. Inspect the checks on the retained sample and the revision history.",
      page: "how.html#revision",
      action: "withdraw",
      target: ".trace-proof",
      script: "The first sample belongs to Shah. The repeat was withdrawn. Keeping the original entry in the history lets the next clinician see why the interpretation changed. Ananya, what happens to the assessment?",
      cue: "Show the live comparison after Apply, or identify the recorded workflow checks on screen.",
      seconds: 16,
    },
    {
      who: "Ananya",
      title: "Can the old rise still support the assessment?",
      text: "Recorded Command A+ test. Inspect which assessment items survived and whether a new prediction was available.",
      page: "how.html#revision",
      action: "refresh",
      target: ".trace-proof",
      script: "The old rise can no longer support the interpretation. Look at the assessment for the corrected revision. We can retain the ECG and kidney findings while removing the claim that depended on the repeat.",
      cue: "Read the live refresh status or the recorded assessment checks. In the recorded run, prediction stayed pending.",
      seconds: 17,
    },
    {
      who: "Ananya",
      title: "Would this guideline apply to Shah?",
      text: "Compare the guideline’s population with Shah’s ECG wording. Choose Find guidance to retrieve passages for his confirmed chart.",
      tab: "assessment",
      action: "guidance",
      target: "#guidancePanel .review-item.drafted, #guidancePanel .time-alert, #guidancePanel .guidance-empty, #guidancePanel .guidance-intro",
      script: "Does this reperfusion guideline apply to Shah? We check his ECG for ST elevation. Cohere Embed 4 retrieves Canadian guidance and Rerank 5 Pro ranks the passages. The physician can open the source. Ammielle, show us the ECG wording.",
      cue: "Choose Find guidance. Open one returned citation or read its exclusion. If retrieval is unavailable, continue to the original note.",
      seconds: 18,
    },
    {
      who: "Ammielle",
      title: "Cohere reads the note. The model does the maths.",
      text: "Cohere turns the note into model inputs, each with its quote, such as “No ST-segment elevation.” The physician confirms them. Only those 20 inputs reach the prediction model. Cohere never produces the percentage.",
      tab: "chart",
      action: "source",
      target: "#sourceMark, #sourceBody, #pullChart",
      script: "Here is that wording: “no ST-segment elevation.” This is where the two systems split. Cohere reads the whole note and fills in the model’s inputs, each with its quote, and the physician confirms them. Only those twenty inputs go to our logistic regression. Cohere never produces the number.",
      cue: "Point to the highlighted quote, then to the input beside it. The release uses only the supplied synthetic note for this case.",
      seconds: 16,
    },
    {
      who: "Ammielle",
      title: "Why this percentage for this patient?",
      text: "Each bar is one finding and how many percentage points it adds to Shah’s estimate. The longest bar is the biggest reason for the number.",
      tab: "summary",
      action: "explain",
      target: "#explanation .panel, #explanation",
      script: "We trained a logistic regression inside Health Data Nexus and exported only its weights. Each bar is one finding. Troponin is the longest, so it adds the most to Mr. Shah’s estimate. A physician can see why the number is high.",
      cue: "Point to the leading driver and its reference percentage. If scoring is unavailable, show the model status.",
      seconds: 19,
    },
    {
      who: "Ammielle",
      title: "How did it perform on unseen encounters?",
      text: "Tested on 3,000 patients the model had never seen. AUROC 0.889 (1.0 is perfect, 0.5 is a coin flip). It predicted 5.33% on average and 5.30% had a heart attack.",
      tab: "summary",
      action: "validation",
      target: "#model-validation img",
      script: "We froze the model before opening the test labels. On 3,000 unseen patients the AUROC was 0.889. The curve follows the diagonal, so when the model says 20 percent, about 20 percent had a heart attack.",
      cue: "Point to the curve against the diagonal. These figures describe the approved six-hour model, including when the workspace is running the illustrative model.",
      seconds: 22,
    },
    {
      who: "Ammielle",
      title: "Why does the six-hour window matter?",
      text: "Before any test result, the six-hour model predicts 1.2% on average, but 5.3% have a heart attack. A model refit for arrival predicts 5.3%.",
      tab: "summary",
      action: "timing-study",
      target: ".timing-study",
      script: "Then we gave the six-hour model only arrival data. It predicted 1.2 percent on average when 5.3 percent had a heart attack, because it reads a missing test as a test nobody needed. Refitting for arrival fixed that: 5.3 percent. Maggie, what should the nurse check now?",
      cue: "Trace the three bars. The arrival-specific model is a separate research experiment.",
      seconds: 18,
    },
    {
      who: "Maggie",
      title: "How have Shah’s symptoms changed?",
      text: "Compare Shah’s time-stamped survey answers and the status of the SMS reminder.",
      page: nurse + "&checkins=rehearsal",
      action: "observations",
      target: "#checkinHistory",
      script: "At the bedside, I want to know what changed. Here’s the SMS reminder. Compare the two surveys for pain, where it spreads, and sweating. These are Shah’s reports. The physician reviews suggested symptom changes before they affect the estimate.",
      cue: "If the rehearsal example opens, identify it aloud. Read the SMS status, then compare the pain scores and reported symptoms.",
      seconds: 17,
    },
    {
      who: "Maggie",
      title: "What reaches the next shift?",
      text: "The handoff uses the confirmed chart revision. The nurse adds a bedside assessment and a request for the receiving clinician.",
      page: nurse,
      action: "handoff",
      target: ".handoff-summary, .nurse-content .ledger",
      script: "Here’s the handoff for the same revision. The receiving clinician can see which blood results are on the record. The nurse can add what they observed and what they want reviewed.",
      cue: "Read the revision and Situation. Show where the nurse adds the request.",
      seconds: 21,
    },
    {
      who: "Maggie",
      title: "What does Shah hear about his blood test?",
      text: "Open the numbers beneath the plain-language explanation. Shah can see which results the team has shared.",
      page: patient,
      target: ".result",
      character: "patient",
      script: "Shah gets a different explanation of the same visit. He can read what the blood test means, and open the measurements if he wants them. Read the sentence he sees here.",
      cue: "Open the blood test numbers when available. Read what was actually shared.",
      seconds: 17,
    },
    {
      who: "Maggie",
      title: "“Mr. Shah, how are you feeling now?”",
      text: "A change Shah reports goes back to the care team. The physician reviews any suggested change to a model input.",
      page: patient,
      target: "#surveyBody .feel3, #surveyBody, #surveyHost .done",
      character: "patient",
      script: "At five thirty, Dr. White had a percentage and a question. Now he can explain which result he trusts, hand that evidence to the nurse, and hear from Shah in his own words. What Shah reports next comes back to the team for review.",
      cue: "Point to Shah’s check-in or his submission receipt. Pause here for questions.",
      seconds: 20,
    },
  ];

  let host, card, frame, framePage, index, generation, anchor, updateId, origin, returnFocus;
  let currentStep, initialEdits, preparedSurface, openingScore;
  let loading = false,
    suspended = false,
    unavailable = false,
    frameListeners,
    observer;
  const q = (selector, root = document) => root.querySelector(selector);
  const fmt = (sec) => Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
  const rect = (left, top, width, height) => ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
  });
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const activeDoc = () => (frame ? frame.contentDocument : document);
  function visible(selector, doc = activeDoc()) {
    if (!doc) return null;
    for (const s of selector.split(', ')) {
      const node = q(s, doc);
      if (node?.tagName === 'IMG' && (!node.complete || !node.naturalWidth)) continue;
      if (node?.getBoundingClientRect().width && node.getBoundingClientRect().height) return node;
    }
    return null;
  }
  if (q('#tour-run-sheet')) {
    let elapsed = 0;
    for (const [i, step] of steps.entries()) {
      const section = document.createElement('section');
      const timing = document.createElement('small');
      const title = document.createElement('h2');
      const words = document.createElement('p');
      const cue = document.createElement('aside');
      section.id = 'stop-' + (i + 1);
      timing.textContent =
        fmt(elapsed) +
        '–' +
        fmt(elapsed + step.seconds) +
        ' · ' +
        step.who +
        ' · ' +
        chapters[Math.floor(elapsed / 75)].rubric;
      title.textContent = String(i + 1).padStart(2, '0') + '  ' + step.title;
      words.textContent = step.script;
      cue.className = 'presenter-cue';
      cue.textContent = step.cue;
      section.append(timing, title, words, cue);
      q('#tour-run-sheet').append(section);
      elapsed += step.seconds;
    }
    q('#print-script').onclick = () => window.print();
    document.getElementById(location.hash.slice(1))?.scrollIntoView();
    return;
  }
  function mount() {
    host = document.createElement('div');
    host.id = 'workspace-guide';
    host.innerHTML = `<div class="guide-backdrop"></div><div class="guide-ring"></div><svg class="guide-leader" aria-hidden="true"><path/></svg>
      <section class="guide-card" aria-label="Workspace walkthrough"><header><div class="guide-character" aria-hidden="true"></div><div class="guide-credit"><small></small><strong></strong></div><button type="button" data-guide="hide" title="Hide guide to explore" aria-label="Hide guide to explore">−</button><button type="button" data-guide="exit" title="Exit tour" aria-label="Exit tour">×</button></header>
      <div aria-live="polite" aria-atomic="true"><h2></h2><p></p><small class="guide-status"></small><button data-guide="prepare" type="button" hidden>Review chart</button><button data-guide="sample" type="button" hidden>Use sample request</button></div>
      <footer><span class="guide-count"></span><a class="guide-script" href="tour-notes.html" target="_blank" rel="noopener">Script ↗</a><button type="button" data-guide="back" aria-label="Previous feature">←</button><button type="button" data-guide="next"></button></footer></section>
      <button type="button" class="guide-resume" data-guide="resume">Resume guide ↑</button>`;
    document.body.append(host);
    card = q('.guide-card', host);
    host.onclick = (e) => {
      const command = e.target.closest('[data-guide]')?.dataset.guide;
      if (command === 'next') index === steps.length - 1 ? end() : move(index + 1);
      if (command === 'back') move(index - 1);
      if (command === 'exit') end();
      if (command === 'prepare') move(-1);
      if (command === 'sample') {
        const field = q('#physicianVoice textarea');
        if (field && !field.disabled && !field.value.trim()) {
          field.value =
            currentStep.action === 'voice'
              ? q('#askClinicalQuestion')?.textContent.replace('↗', '').trim() ||
                'What do the available troponin results tell us?'
              : 'Withdraw the 3-hour troponin of 342 ng/L. It belongs to a different encounter.';
          field.dispatchEvent(new Event('input', { bubbles: true }));
          field.focus({ preventScroll: true });
        } else if (field) {
          q('.guide-status', card).textContent = 'Clear the existing request to insert the sample.';
          field.focus();
        }
      }
      if (command === 'hide' || command === 'resume') pause(command === 'hide');
    };
    window.addEventListener('scroll', schedule, true);
    window.addEventListener('resize', schedule);
    document.addEventListener('keydown', keyboard, true);
    document.addEventListener('load', schedule, true);
    observer = new MutationObserver(schedule);
    observe(document.querySelector('#main'));
  }
  function observe(node) {
    observer.disconnect();
    if (node)
      observer.observe(node, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['hidden', 'open', 'class'],
      });
  }
  function schedule() {
    if (host && !updateId)
      updateId = requestAnimationFrame(() => {
        updateId = 0;
        layout();
      });
  }
  function keyboard(e) {
    if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing || e.defaultPrevented) return;
    if (e.target.ownerDocument?.querySelector('dialog[open]')) return;
    if (e.key === 'Tab' && !suspended) {
      const controls =
        'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex="0"]';
      const candidates = [
        ...(anchor?.matches(controls) ? [anchor] : []),
        ...Array.from(anchor?.querySelectorAll(controls) || []),
        ...card.querySelectorAll(controls),
      ];
      const stops = candidates.filter(
        (node) => node.getClientRects().length && !node.closest('[inert]'),
      );
      if (stops.length) {
        e.preventDefault();
        const at = stops.indexOf(e.target);
        stops[(at + (e.shiftKey ? -1 : 1) + stops.length) % stops.length].focus();
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      end();
      return;
    }
    if (suspended || e.target.closest?.('input,textarea,select,[contenteditable=true],[role=slider]'))
      return;
    if (!['ArrowRight', 'ArrowLeft'].includes(e.key)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.key === 'ArrowRight' && index === steps.length - 1) end();
    else if (e.key === 'ArrowRight' || index > 0) move(index + (e.key === 'ArrowRight' ? 1 : -1));
  }
  function pause(value) {
    suspended = value;
    host.classList.toggle('guide-paused', value);
    if (!value) move(index);
    q(value ? '.guide-resume' : '[data-guide=next]', host).focus({ preventScroll: true });
  }
  function removeFrame() {
    frameListeners?.abort();
    frameListeners = null;
    frame?.remove();
    frame = null;
    framePage = null;
  }
  function attachFrame(doc) {
    frameListeners?.abort();
    frameListeners = new AbortController();
    const opts = { capture: true, signal: frameListeners.signal };
    doc.addEventListener('keydown', keyboard, opts);
    doc.addEventListener('scroll', schedule, opts);
    observe(doc.body);
  }
  function openPage(page) {
    if (framePage === page) return;
    removeFrame();
    frame = document.createElement('iframe');
    frame.className = 'guide-workspace';
    frame.title = steps[index].title;
    framePage = page;
    frame.src = page;
    frame.addEventListener('load', () => {
      if (!frame?.contentDocument) return;
      attachFrame(frame.contentDocument);
      schedule();
    });
    document.body.insertBefore(frame, host);
  }
  function showWorkspace(step) {
    if (step.page) {
      openPage(step.page);
      return;
    }
    removeFrame();
    observe(q('#main'));
    if (!step.tab) {
      if (selectedId || view !== 'patients') showPatients();
      return;
    }
    if (selectedId !== shah) openPatient(shah);
    setTab(step.tab);
    prepareControls(step);
  }
  function prepareControls(step) {
    preparedSurface = q('#patientContent')?.firstElementChild;
    if (step.action === 'guidance' && q('.guideline-scope')) q('.guideline-scope').open = true;
    if (['explain', 'validation', 'timing-study'].includes(step.action)) {
      if (q('#explanation')?.hidden) q('#explain')?.click();
      if (['validation', 'timing-study'].includes(step.action) && q('#model-validation'))
        q('#model-validation').open = true;
    }
    if (step.action === 'first' || step.action === 'latest')
      q('[data-sample-cutoff="' + step.action + '"]')?.click();
    if (step.action === 'source') {
      const finding = factsOf(current()).find(f => f.field === 'ecg_st_elevation');
      if (finding) q('[data-fact="' + CSS.escape(finding.id) + '"]')?.click();
    }
    if (step.action === 'voice' && q('#model-validation')?.open) {
      q('#model-validation').open = false;
      if (!q('#explanation').hidden) q('#explain').click();
    }
    if (
      ['voice', 'correction'].includes(step.action) &&
      q('#openPhysicianVoice')?.getAttribute('aria-expanded') === 'false'
    )
      q('#openPhysicianVoice').click();
  }
  function showFrameStep(step, doc) {
    if (!doc) return false;
    if (step.action === 'withdraw' || step.action === 'refresh') {
      const select = q('#traceSelect', doc);
      const option = Array.from(select?.options || []).find(
        (o) => o.text.includes('holdout-withdraw') && o.text.includes('command-'),
      );
      if (!option) return false;
      if (select.value !== option.value) {
        select.value = option.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
      const buttons = [...doc.querySelectorAll('[data-trace]')];
      const stage =
        step.action === 'withdraw'
          ? buttons.find((b) => b.textContent.includes('predict'))
          : buttons.at(-1);
      if (!stage) return false;
      if (stage.getAttribute('aria-pressed') !== 'true') stage.click();
    }
    if (step.action === 'handoff' || step.action === 'observations') {
      const button = q('[data-tab="' + step.action + '"]', doc);
      if (!button) return false;
      if (button.getAttribute('aria-pressed') !== 'true') button.click();
    }
    return true;
  }
  async function move(next) {
    if (next < -1 || next >= steps.length) return;
    index = next;
    const seq = ++generation;
    currentStep = index === -1 ? preparation : steps[index];
    const caseRecord = patients.find((p) => p.id === shah);
    if (
      currentStep.action === 'latest' &&
      new Set(troponinObservations(caseRecord).map((o) => o.availableAt)).size < 2
    ) {
      currentStep = {
        ...currentStep,
        title: 'Where does the evidence stop?',
        text: 'This revision has fewer than two result times. Dil shows the available measurement and leaves the change unquantified.',
      };
    }
    const latestEdit = caseRecord?.voiceSourceEvents?.slice(initialEdits).at(-1);
    const applied = latestEdit?.withdrawn_observations?.some(
      sample => sample.taken_at === 3 && sample.value === 342 && sample.unit === 'ng/L',
    );
    if (applied && currentStep.action === 'withdraw') {
      currentStep = {
        ...currentStep,
        page: null,
        tab: 'summary',
        action: null,
        target: '.revision-comparison .withdrawal-track, .revision-comparison',
        text: 'Live chart revision. Read the confirmed changes and the results that remain active.',
      };
    } else if (applied && currentStep.action === 'refresh') {
      currentStep = {
        ...currentStep,
        page: null,
        tab: 'history',
        action: null,
        target: '#voiceAssessment',
        text: 'Live assessment. Check the refresh status for this revision before reading the interpretation.',
      };
    }
    const step = currentStep;
    host.classList.toggle('guide-setup', step.action === 'prepare');
    host.classList.toggle(
      'guide-context',
      ['#evidenceReplay', '.risk-field', '#physicianVoice', '.vitals, .nurse-head'].includes(
        step.target,
      ),
    );
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      q('.guide-character', card).animate(
        [{ transform: 'translateY(3px) scale(.92)' }, { transform: 'none' }],
        { duration: 240, easing: 'ease-out' },
      );
    }
    q('[data-guide=prepare]', card).hidden = step.action !== 'opening' || !!caseRecord?.confirmed;
    const sampleButton = q('[data-guide=sample]', card);
    const canWithdraw =
      step.action === 'correction' &&
      caseRecord?.confirmed &&
      troponinObservations(caseRecord).some((o) => o.takenAt === 3 && o.value === 342);
    sampleButton.hidden = !(step.action === 'voice' || canWithdraw);
    sampleButton.textContent = step.action === 'voice' ? 'Use case question' : 'Use sample request';
    anchor = null;
    loading = true;
    unavailable = false;
    const seconds = steps.slice(0, Math.max(0, index)).reduce((n, s) => n + s.seconds, 0);
    q('.guide-credit small', host).textContent =
      index === -1 ? 'Before the presentation' : chapters[Math.floor(seconds / 75)].title;
    q('.guide-credit strong', host).textContent =
      index === -1
        ? 'Synthetic encounter · Bed 12'
        : fmt(seconds) + '–' + fmt(seconds + step.seconds);
    card.dataset.character = step.character || 'physician';
    q('h2', card).textContent = step.title;
    q('.guide-script', card).href = index < 0 ? 'tour-notes.html' : 'tour-notes.html#stop-' + (index + 1);
    q('p', card).textContent =
      step.action === 'correction' && !canWithdraw
        ? 'The original repeat is unavailable for a new correction on this chart. Advance to inspect the recorded withdrawal test.'
        : step.text;
    q('.guide-count', card).textContent =
      index === -1 ? 'Setup' : String(index + 1).padStart(2, '0') + ' / ' + steps.length;
    q('[data-guide=back]', card).disabled = index <= 0;
    const advance = q('[data-guide=next]', card);
    advance.textContent =
      index === -1 ? 'Begin tour →' : index === steps.length - 1 ? 'Finish ✓' : 'Next →';
    q('.guide-status', card).textContent = 'Opening feature…';
    schedule();
    showWorkspace(step);
    advance.focus({ preventScroll: true });
    for (let n = 0; n < 80 && seq === generation; n++) {
      const doc = activeDoc();
      if ((!step.page || showFrameStep(step, doc)) && visible(step.target, doc)) {
        anchor = visible(step.target, doc);
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (seq !== generation) return;
    loading = false;
    unavailable = !anchor;
    q('.guide-status', card).textContent = unavailable
      ? 'This feature is unavailable in the current view. Use Back to retry or continue.'
      : '';
    scrollToAnchor();
    schedule();
  }
  function scrollToAnchor() {
    if (!anchor || suspended) return;
    anchor.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  }
  function layout() {
    if (!host || suspended) return;
    // Async results can rebuild the active tab with disclosures and controls reset.
    if (!currentStep.page && currentStep.tab === activeTab && selectedId === shah &&
        q('#patientContent')?.firstElementChild !== preparedSurface) {
      prepareControls(currentStep);
    }
    if (currentStep.action === 'prepare' && current()?.confirmed) {
      const state = scoreIsCurrent(current())
        ? 'Shah’s chart is confirmed and scored. Begin the presentation on his live estimate.'
        : busy.has(shah)
          ? 'Chart confirmed. The model is scoring the eligible results.'
          : 'Chart confirmed. The opening will show the current model status.';
      if (q('p', card).textContent !== state) q('p', card).textContent = state;
    }
    if (currentStep.action === 'explain') {
      // A correction applied earlier in the tour changes the estimate; say so, so the screen and the speaker agree.
      const now = q('.reading .numeric')?.textContent.trim();
      const edited = (current()?.voiceSourceEvents?.length || 0) > initialEdits;
      const message =
        (edited && now && openingScore && now !== openingScore
          ? 'The chart was corrected earlier in this tour, so the estimate is now ' +
            now +
            '. It was ' +
            openingScore +
            ' with the repeat troponin. '
          : '') + currentStep.text;
      if (q('p', card).textContent !== message) q('p', card).textContent = message;
    }
    if (currentStep.action === 'opening') {
      const score = q('.reading .numeric')?.textContent.trim();
      if (score && (current()?.voiceSourceEvents?.length || 0) <= initialEdits) openingScore = score;
      const source = current()?.prediction?.model?.kind;
      const chestPain = factsOf(current()).filter((f) => f.field === 'chest_pain');
      const presentation =
        chestPain.length && chestPain.every((f) => f.status === 'absent')
          ? 'Shah is short of breath and denies chest pain.'
          : 'Shah came in short of breath.';
      const message = score
        ? presentation +
          ' ' +
          (source === 'mock' ? 'Illustrative prediction: ' : 'Dil estimates a ') +
          score +
          ' probability of MI at presentation. Read the leading drivers beside his results.'
        : presentation + ' ' + (q('.reading p')?.textContent || 'The current estimate is unavailable.');
      if (q('p', card).textContent !== message) q('p', card).textContent = message;
    }
    if (currentStep.action === 'guidance') {
      const panel = q('#guidancePanel');
      let message = currentStep.text;
      if (panel?.querySelector('.review-item.drafted')) {
        message = 'Read the returned review question, check its cited findings and open the quoted passage. The clinician decides whether it applies.';
      } else if (panel?.querySelector('.time-alert, .guidance-empty')) {
        message = 'Read the retrieval or draft status shown here. Continue to the original ECG wording on the next stop.';
      }
      if (q('p', card).textContent !== message) q('p', card).textContent = message;
    }
    if (currentStep.action === 'observations') {
      const preview = activeDoc()?.querySelector('#checkinHistory .example-label');
      const message = preview
        ? 'Rehearsal example. The SMS was recorded locally. Compare the two pain scores and the later report of spreading pain.'
        : currentStep.text;
      if (q('p', card).textContent !== message) q('p', card).textContent = message;
    }
    // The app can replace the entire case surface when a prediction or a voice reply arrives.
    if (!loading) {
      const match = visible(currentStep.target);
      if (match && match !== anchor) {
        anchor = match;
        if (unavailable) {
          unavailable = false;
          q('.guide-status', card).textContent = '';
        }
        scrollToAnchor();
      }
      if (!match && anchor) {
        anchor = null;
        unavailable = true;
        q('.guide-status', card).textContent =
          'Feature outside this view. Use Back to revisit it or continue.';
      }
    }
    const w = innerWidth,
      h = innerHeight,
      pad = 12,
      gap = 20;
    const cw = card.offsetWidth,
      ch = card.offsetHeight;
    let r = anchor?.getBoundingClientRect();
    if (r && (r.bottom <= 0 || r.top >= h || r.right <= 0 || r.left >= w)) {
      scrollToAnchor();
      r = anchor.getBoundingClientRect();
    }
    let area = null;
    if (r && r.right > 0 && r.left < w && r.bottom > 0 && r.top < h) {
      const l = clamp(r.left - 5, 3, w - 3),
        t = clamp(r.top - 5, 3, h - 3);
      area = rect(l, t, clamp(r.right + 5, 3, w - 3) - l, clamp(r.bottom + 5, 3, h - 3) - t);
    }
    const clampBox = (x, y) => rect(clamp(x, pad, w - cw - pad), clamp(y, pad, h - ch - pad), cw, ch);
    let box = clampBox((w - cw) / 2, h - ch - pad);
    if (area) {
      const midX = area.left + area.width / 2,
        midY = area.top + area.height / 2;
      const choices = [
        clampBox(area.right + gap, midY - ch / 2),
        clampBox(area.left - cw - gap, midY - ch / 2),
        clampBox(midX - cw / 2, area.bottom + gap),
        clampBox(midX - cw / 2, area.top - ch - gap),
      ];
      const overlap = (b) =>
        Math.max(0, Math.min(b.right, area.right) - Math.max(b.left, area.left)) *
        Math.max(0, Math.min(b.bottom, area.bottom) - Math.max(b.top, area.top));
      box = choices.sort((a, b) => overlap(a) - overlap(b))[0];
      if (overlap(box) > 0) {
        // A side-by-side card may touch only a few pixels of the target's edge.
        // Keep the largest exposed rectangle on any side of the card.
        const exposed = [
          rect(area.left, area.top, Math.max(0, box.left - area.left - 8), area.height),
          rect(box.right + 8, area.top, Math.max(0, area.right - box.right - 8), area.height),
          rect(area.left, area.top, area.width, Math.max(0, box.top - area.top - 8)),
          rect(area.left, box.bottom + 8, area.width, Math.max(0, area.bottom - box.bottom - 8)),
        ];
        area = exposed.sort((a, b) => b.width * b.height - a.width * a.height)[0];
      }
    }
    card.style.left = box.left + 'px';
    card.style.top = box.top + 'px';
    const ring = q('.guide-ring', host),
      shade = q('.guide-backdrop', host),
      line = q('.guide-leader path', host);
    ring.hidden = !area || area.height < 2;
    if (ring.hidden) {
      shade.style.clipPath = 'none';
      line.setAttribute('d', '');
      return;
    }
    const { left: l, top: t, right: rgt, bottom: b } = area;
    Object.assign(ring.style, {
      left: l + 'px',
      top: t + 'px',
      width: area.width + 'px',
      height: area.height + 'px',
    });
    shade.style.clipPath = `polygon(evenodd,0 0,100% 0,100% 100%,0 100%,0 0,${l}px ${t}px,${l}px ${b}px,${rgt}px ${b}px,${rgt}px ${t}px,${l}px ${t}px)`;
    const ax = clamp(box.left + cw / 2, l + 2, rgt - 2),
      ay = clamp(box.top + ch / 2, t + 2, b - 2);
    const bx = clamp(ax, box.left, box.right),
      by = clamp(ay, box.top, box.bottom);
    const angle = Math.atan2(ay - by, ax - bx),
      arrow = 7;
    line.setAttribute(
      'd',
      `M${bx} ${by} L${ax} ${ay} m${-arrow * Math.cos(angle - 0.55)} ${-arrow * Math.sin(angle - 0.55)} L${ax} ${ay} l${-arrow * Math.cos(angle + 0.55)} ${-arrow * Math.sin(angle + 0.55)}`,
    );
  }
  function start(trigger) {
    if (host || typeof openPatient !== 'function') return;
    returnFocus = trigger;
    origin = { id: selectedId, tab: activeTab, view, y: scrollY };
    generation = (generation || 0) + 1;
    initialEdits = patients.find((p) => p.id === shah)?.voiceSourceEvents?.length || 0;
    openingScore = '';
    suspended = false;
    mount();
    move(patients.find((p) => p.id === shah)?.confirmed ? 0 : -1);
  }
  function end() {
    if (!host) return;
    generation++;
    observer.disconnect();
    removeFrame();
    cancelAnimationFrame(updateId);
    updateId = 0;
    window.removeEventListener('scroll', schedule, true);
    window.removeEventListener('resize', schedule);
    document.removeEventListener('keydown', keyboard, true);
    document.removeEventListener('load', schedule, true);
    host.remove();
    host = null;
    anchor = null;
    if (origin.id) {
      if (selectedId !== origin.id) openPatient(origin.id);
      setTab(origin.tab);
    } else if (origin.view === 'settings') showSettings();
    else showPatients();
    window.scrollTo({ top: origin.y, behavior: 'instant' });
    (returnFocus?.isConnected
      ? returnFocus
      : q(selectedId ? '.desk-actions [data-start-guide]' : '.top-actions [data-start-guide]')
    )?.focus({ preventScroll: true });
    if (new URLSearchParams(location.search).has('tour')) {
      const url = new URL(location.href);
      url.searchParams.delete('tour');
      history.replaceState(null, '', url);
    }
  }
  document.addEventListener('click', (e) => {
    const link = e.target.closest('[data-start-guide]');
    if (link && typeof openPatient === 'function' && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      start(link);
    }
  });
  const startFromUrl = () => {
    if (typeof openPatient !== 'function') return;
    const launcher = q('.top-actions [data-start-guide]');
    if (launcher) launcher.disabled = false;
    if (new URLSearchParams(location.search).get('tour') === '1') start();
  };
  document.addEventListener('workspace-ready', startFromUrl);
  startFromUrl();
})();
