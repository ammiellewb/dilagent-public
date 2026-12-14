'use strict';
/* Adds the bedside survey to the care views without changing them.
   Patient view: a "How are you feeling?" card with "Answer here" and a QR code for the patient's own phone. Both open
   patient.html, which has the five questions (tap or own words), translation and voice.
   Nurse view: "From the patient", the latest answers with anything to act on first.
   One link per encounter is shared through the server, so the physician workspace, these views and the phone see the
   same answers. Reads `record` and `role` from care.js. */
(() => {
  if (!['patient', 'nurse'].includes(role) || !caseId) return;
  const SYM = {chest_pain: 'Chest pain, pressure or tightness', spreading_pain: 'Pain spreading to arm, jaw, neck, back or shoulder', breathless: 'Trouble breathing',
    sweating: 'Sweating', nausea: 'Nausea', dizzy: 'Dizzy or faint', cough_or_fever: 'Cough or fever', tired: 'Unusually tired', none: 'None of these'};
  const FEEL = {better: 'Better than on arrival', same: 'About the same as on arrival', worse: 'Worse than on arrival'};
  const LANGS = 'English · Français · Español · हिन्दी · ਪੰਜਾਬੀ · ગુજરાતી';
  let link = null, busy = false, failed = '';
  let example = null, showingExample = false, exampleError = '', historyExpanded = false;
  let openTourExample = new URLSearchParams(location.search).get('checkins') === 'rehearsal';
  let pain = null, painPhone = '', painEvery = '30', painBusy = false, painErr = '';

  const time = ms => new Date(ms).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'});
  async function getJSON(url, body) {
    const r = await fetch(url, body ? {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)} : {});
    if (!r.ok) { const e = new Error((await r.json().catch(() => ({}))).detail || r.statusText); e.status = r.status; throw e; }
    return r.json();
  }
  /* A plain brief for the phone page, used only if the physician workspace hasn't shared a richer one yet. */
  function careBrief(p) {
    let offset = 0; try { offset = Number(localStorage.getItem('better-clock-offset-v1')) || 0; } catch {}
    const hoursIn = Math.max(0, (Date.now() + offset - (Date.parse(p.arrivedAt) || Date.now())) / 3.6e6);
    const rows = troponinObservations(p, Math.min(6, hoursIn));   // only results that exist by now on the demo clock
    const tests = [{key: 'troponin', name: 'Heart blood test (troponin)', status: rows.length ? 'done' : 'pending', when: ''}];
    if (rows.length > 1) tests.push({key: 'troponin_repeat', name: 'Repeat heart blood test', status: 'done', when: ''});
    else if (rows.length === 1) tests.push({key: 'troponin_repeat', name: 'Repeat heart blood test', status: 'due', when: 'in the next few hours'});
    if (p.input) tests.push({key: 'ecg', name: 'Heart tracing (ECG)', status: p.input.ecg ? 'done' : 'not_ordered', when: ''});
    const parts = String(p.name || '').trim().split(/\s+/);
    return {patient_id: p.id, first_name: /^(mr|mrs|ms|miss|mx|dr)\.?$/i.test(parts[0] || '') ? parts.slice(0, 2).join(' ') : parts[0] || 'there',
      bed: p.bed || '', arrived_at: (Date.parse(p.arrivedAt) || Date.now()) - offset, tests, next_steps: ['Your doctor will go through your results with you.'],
      results_confirmed: !!p.confirmed, troponins: p.confirmed ? rows.map(o => ({hours: o.takenAt, value: o.value})) : [], ecg_documented: !!(p.confirmed && p.input?.ecg),
      conditions: p.confirmed ? [...(p.input?.comorbidities || [])] : [], sex: ['M', 'F'].includes(p.input?.sex) ? p.input.sex : null};
  }
  async function refresh(create = false) {
    if (busy) return;
    busy = true;
    try {
      link = await visitLink(); failed = '';
      if (!link && create && record) { await getJSON('/patient-view/share', careBrief(record)); link = await visitLink(); }
      if (role === 'nurse') pain = await getJSON('/pain-checks/' + encodeURIComponent(caseId));
    } catch (e) { failed = e.message; }
    finally { busy = false; }
    if (openTourExample && role === 'nurse' && caseId === 'shah-demo' && !failed) {
      openTourExample = false;
      if (!link?.submissions?.length && !pain?.ratings?.length && !pain?.messages?.length) await loadExample();
    }
    inject(true);
  }
  async function visitLink() {
    try { return await getJSON('/patient-view/by-patient/' + encodeURIComponent(caseId)); }
    catch (error) { if (error.status === 404) return null; throw error; }
  }
  async function loadExample() {
    try {
      example ||= await getJSON('notes/cardiac-checkin-rehearsal.json');
      showingExample = true;
      exampleError = '';
    } catch (error) { exampleError = error.message; showingExample = false; }
  }
  function qrSvg(text) {
    if (typeof qrcode !== 'function') return '';
    const q = qrcode(0, 'M'); q.addData(text); q.make();
    return q.createSvgTag({cellSize: 4, margin: 2, scalable: true, alt: 'QR code to open this on your phone'});
  }

  function patientCard() {
    const last = link?.submissions?.at(-1);
    const here = link ? link.path : '#', phone = link ? (link.lan_origin || location.origin) + link.path : '';
    return `<section class="feel-card" id="feelCard" aria-labelledby="feelTitle"><div class="feel-text"><span class="eyebrow">Tell your care team</span>
        <h2 id="feelTitle">How are you feeling?</h2>
        <p>Five quick questions, by tapping or in your own words. Your answers go straight to your nurse and doctor.</p>
        <p class="feel-langs">${LANGS}</p>
        ${last ? `<p class="feel-done">✓ Your care team has your answers from ${time(last.at)}. You can update them any time.</p>` : ''}
        ${failed ? `<p class="feel-err">The questions are unavailable right now. Tell your nurse how you feel.</p>` : ''}
        <a class="feel-btn ${link ? '' : 'disabled'}" id="feelAnswer" href="${here}" target="_blank" rel="noopener" ${link ? '' : 'aria-disabled="true"'}>${last ? 'Update my answers' : 'Answer here'}</a></div>
      ${link ? `<div class="feel-qr"><div>${qrSvg(phone)}</div><small>Or scan with your phone</small></div>` : ''}</section>`;
  }
  function nurseCard() {
    const subs = link?.submissions || [], last = subs.at(-1);
    if (!last) return `<section class="from-patient quiet" id="fromPatient"><h2>From the patient</h2>
      <p>${link ? 'The patient has the questions but hasn’t answered yet.' : 'No answers yet. The patient can answer from the Patient view, or by scanning its QR code with their phone.'}</p></section>`;
    const note = last.note_en || last.note, said = last.said_en || last.said;
    return `<section class="from-patient ${last.flags.length ? 'worry' : ''}" id="fromPatient" aria-labelledby="fpTitle"><div class="fp-head"><h2 id="fpTitle">From the patient</h2>
        <small>Bedside survey · ${time(last.at)}${last.language !== 'en' ? ' · translated to English' : ''}${subs.length > 1 ? ' · ' + subs.length + ' answers' : ''}</small></div>
      ${last.flags.length ? `<p class="fp-flags"><strong>Check first:</strong> ${esc(last.flags.join(' · '))}</p>` : ''}
      <dl class="fp-grid"><div><dt>Feeling</dt><dd>${esc(FEEL[last.feeling] || 'Not answered')}</dd></div>
        <div><dt>Pain now</dt><dd>${last.pain_score != null ? last.pain_score + ' / 10' : '—'}</dd></div>
        <div><dt>Own health today</dt><dd>${last.health_today != null ? last.health_today + ' / 100' : '—'}</dd></div></dl>
      <p class="fp-syms">${last.symptoms.length ? last.symptoms.map(s => `<span>${esc(SYM[s] || s)}</span>`).join('') : '<span>Symptoms not answered</span>'}</p>
      ${said ? `<blockquote><small>In their words</small>${esc(said)}</blockquote>` : ''}${note ? `<blockquote><small>Note for the care team</small>${esc(note)}</blockquote>` : ''}
      <p class="fp-hint">Symptom answers go to the physician as suggestions to approve before the risk model uses them.</p></section>`;
  }
  function checkinHistory() {
    const surveys = link?.submissions || [], messages = pain?.messages || [];
    const replies = pain?.ratings || [];
    const canPreview = caseId === 'shah-demo' && !busy && !failed && !surveys.length && !messages.length && !replies.length;
    const preview = canPreview && showingExample && example;
    const answers = preview ? example.submissions : surveys;
    const texts = preview ? example.messages : messages;
    const stamp = at => new Date(at).toLocaleString([], {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'});
    const entries = [
      ...answers.map(data => ({type: 'survey', data})),
      ...texts.map(data => ({type: 'message', data})),
      ...replies.map(data => ({type: 'reply', data})),
    ].sort((a, b) => b.data.at - a.data.at);
    const outcome = {recorded: 'Recorded locally · no text sent', submitted: 'Submitted to Messages', failed: 'Send failed'};
    const row = ({type, data}) => {
      let body, title;
      if (type === 'message') {
        title = data.kind === 'pain' ? 'Chest pain check-in · SMS' : 'Survey reminder · SMS';
        body = `<p class="message-copy">${esc(data.body)}</p><small>${esc(outcome[data.outcome] || 'Status unavailable')}</small>`;
      } else if (type === 'reply') {
        title = 'Patient response · check-in link';
        body = `<p>${data.score == null ? 'Pain not rated' : 'Chest pain ' + esc(data.score) + '/5'}</p>
          ${data.said ? '<blockquote>' + esc(data.said) + '</blockquote>' : ''}
          ${data.note ? '<blockquote>' + esc(data.note) + '</blockquote>' : ''}`;
      } else {
        title = 'Patient survey';
        const symptoms = (data.symptoms || []).map(s => SYM[s] || s).join(' · ') || 'Symptoms not answered';
        const painScore = data.pain_score;
        const note = [data.said_en || data.said, data.note_en || data.note].filter(Boolean).join(' · ');
        body = `<p>${esc(FEEL[data.feeling] || 'Feeling not answered')} · ${esc(symptoms)}</p>
          <p class="survey-measures"><strong>${painScore == null ? 'Pain not rated' : 'Pain ' + esc(painScore) + '/10'}</strong>
          ${painScore == null ? '' : `<meter min="0" max="10" value="${esc(painScore)}" aria-label="Survey pain out of ten"></meter>`}
          <span>${data.health_today == null ? 'Health not rated' : 'Health ' + esc(data.health_today) + '/100'}</span></p>
          ${note ? `<blockquote>${esc(note)}</blockquote>` : ''}`;
      }
      return `<li><time>${esc(stamp(data.at))}</time><div><strong>${title}</strong>${body}</div></li>`;
    };
    const [prior, latest] = answers.slice(-2);
    const trend = latest && prior.pain_score != null && latest.pain_score != null
      ? `<p class="history-trend">Last two surveys <strong>Pain ${esc(prior.pain_score)}/10 → ${esc(latest.pain_score)}/10</strong></p>` : '';
    const previewButton = canPreview ? `<button type="button" id="checkinExample" aria-pressed="${!!preview}">${preview ? 'Return to current encounter' : 'View rehearsal example'}</button>` : '';
    return `<section id="checkinHistory" class="from-patient checkin-history" aria-labelledby="historyTitle">
      <div class="fp-head"><h2 id="historyTitle">Cardiac symptom check-ins</h2>${previewButton}</div>
      ${preview ? '<p class="example-label">Rehearsal example · synthetic survey responses and times · SMS recorded locally</p>' : ''}
      ${trend}
      ${texts.length ? `<p class="sms-summary">Latest SMS · ${esc(stamp(texts.at(-1).at))} · ${esc(outcome[texts.at(-1).outcome] || 'Status unavailable')}</p>` : ''}
      ${failed ? '<p role="status">Check-in history could not refresh. Previously loaded entries are shown when available.</p>' : ''}
      ${exampleError && canPreview ? '<p role="status">The rehearsal example could not load.</p>' : ''}
      ${entries.length ? `<ol>${(historyExpanded ? entries : entries.slice(0, 4)).map(row).join('')}</ol>
        ${entries.length > 4 ? `<button type="button" id="historyMore" aria-expanded="${historyExpanded}">${historyExpanded ? 'Show recent entries' : 'Show all ' + entries.length + ' entries'}</button>` : ''}`
        : !failed ? '<p>Survey answers and outgoing SMS messages appear here as they are recorded for this visit.</p>' : ''}
      </section>`;
  }
  /* ---------- texts to the patient (nurse): pain check-ins and survey reminders ---------- */
  const clock = ms => ms ? new Date(ms).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'}) : '';
  let surveyEvery = '120';
  const opts = (list, cur) => list.map(([v, l]) => `<option value="${v}" ${cur === v ? 'selected' : ''}>${l}</option>`).join('');
  const PAIN_EVERY = [['30', 'Every 30 min'], ['15', 'Every 15 min'], ['60', 'Every hour'], ['2', 'Every 2 min (testing)']];
  const SURVEY_EVERY = [['120', 'Every 2 hours'], ['60', 'Every hour'], ['240', 'Every 4 hours'], ['3', 'Every 3 min (testing)']];
  const firstName = () => (String(record?.name || '').trim().split(/\s+/)[0] || '').replace(/^(mr|mrs|ms|dr)\.?$/i, '');
  function painCard() {
    const on = !!pain?.active, son = !!pain?.survey_on, anyOn = on || son, flags = pain?.flags || [];
    const pts = typeof painPoints === 'function' ? painPoints(pain?.ratings) : [];
    const sw = (id, checked, label) => `<button type="button" class="pc-switch" role="switch" aria-checked="${checked}" id="${id}" ${painBusy ? 'disabled' : ''}><span aria-hidden="true"></span>${checked ? 'On' : 'Off'}<b class="sr-only"> ${label}</b></button>`;
    return `<section class="pain-card ${flags.length ? 'worry' : ''}" id="painCard" aria-labelledby="pcTitle">
      <div class="pc-head"><div><h2 id="pcTitle">Texts to the patient</h2><small>${anyOn ? `Texting ${esc(pain.phone)}` : 'Text the patient to rate their chest pain, or to answer the bedside survey.'}</small></div></div>
      ${anyOn ? '' : `<div class="pc-form"><label>Patient’s mobile <input type="tel" id="pcPhone" inputmode="tel" autocomplete="off" placeholder="${pain?.phone ? esc(pain.phone) + ' (on file)' : '416 555 0123'}" value="${esc(painPhone)}"></label></div>`}
      <div class="pc-row"><div><strong>Pain check-ins</strong><small>${on ? `Rated 1–5 by text, every ${pain.interval_min} min${pain.next_at ? ' · next ' + clock(pain.next_at) : ''}` : 'Asks them to rate their chest pain from 1 (none or mild) to 5 (worst).'}</small></div>
        ${on ? `<button type="button" class="pc-now" id="pcNow" ${painBusy ? 'disabled' : ''}>Send now</button>` : `<select id="pcEvery" aria-label="How often to send pain check-ins">${opts(PAIN_EVERY, painEvery)}</select>`}${sw('pcToggle', on, 'pain check-ins')}</div>
      <div class="pc-row"><div><strong>Survey reminders</strong><small>${son ? `Link to the bedside survey every ${pain.survey_every_min >= 60 ? pain.survey_every_min / 60 + ' h' : pain.survey_every_min + ' min'}${pain.survey_next_at ? ' · next ' + clock(pain.survey_next_at) : ''}${pain.survey_last_sent_at ? ' · last sent ' + clock(pain.survey_last_sent_at) : ''}. Skipped if they answered recently.` : 'Texts a link to the bedside survey if they haven’t answered recently.'}</small></div>
        ${son ? `<button type="button" class="pc-now" id="pcSurveyNow" ${painBusy ? 'disabled' : ''}>Send now</button>` : `<select id="pcSurveyEvery" aria-label="How often to send survey reminders">${opts(SURVEY_EVERY, surveyEvery)}</select>`}${sw('pcSurveyToggle', son, 'survey reminders')}</div>
      ${flags.length ? `<p class="fp-flags"><strong>Check first:</strong> ${esc(flags.join(' · '))}</p>` : ''}
      ${pain?.phone ? `<div class="pc-call ${pain.call_suggested ? 'urgent' : ''}"><div>${pain.call_suggested ? '<strong>No answer by text. Call the patient?</strong>' : '<strong>Call the patient</strong>'}
        <small>${pain.calls?.length ? `Last call started ${clock(pain.calls.at(-1))}. ` : ''}Opens the call on this laptop through the paired iPhone; click Call to dial. Text replies don’t show here, so check the phone too.</small></div>
        <button type="button" class="pc-call-btn" id="pcCall" ${painBusy ? 'disabled' : ''}>📞 Call ${esc(pain.phone)}</button></div>${pain.call_error ? `<p class="feel-err">Call not started: ${esc(pain.call_error)}</p>` : ''}` : ''}
      ${painErr ? `<p class="feel-err">${esc(painErr)}</p>` : ''}${on && pain.last_send_error ? `<p class="feel-err">Last pain text not sent: ${esc(pain.last_send_error)}</p>` : ''}${son && pain.survey_error ? `<p class="feel-err">Survey reminder: ${esc(pain.survey_error)}</p>` : ''}
      ${typeof painNotesMarkup === 'function' ? painNotesMarkup(pain?.ratings, {limit: 4}) : ''}
      ${pts.length ? painChartMarkup(pts) : on ? `<p class="fp-hint">No replies yet${pain.last_sent_at ? ' · last text ' + clock(pain.last_sent_at) : ''}.</p>` : ''}
      ${pain?.sender === 'log' && anyOn ? '<p class="fp-hint">This computer can’t send texts, so they are only recorded.</p>' : ''}</section>`;
  }
  async function painAction(kind) {
    painBusy = true; painErr = ''; inject(true);
    const base = '/pain-checks/' + encodeURIComponent(caseId);
    try {
      if ((kind === 'start' || kind === 'survey-on' || kind === 'survey-now') && !link && record) {   // check-ins and reminders link to the visit page
        await getJSON('/patient-view/share', careBrief(record)); link = await visitLink();
      }
      if (kind === 'start') pain = await getJSON(base, {phone: painPhone, interval_min: Number(painEvery), first_name: firstName(), bed: record?.bed || '', send_now: true});
      else if (kind === 'survey-on' || kind === 'survey-off' || kind === 'survey-now') {
        pain = await getJSON(base + '/survey', {on: kind !== 'survey-off', phone: pain?.active || pain?.survey_on ? '' : painPhone,
          every_min: kind === 'survey-now' ? pain.survey_every_min : Number(surveyEvery), first_name: firstName(), bed: record?.bed || '', send_now: true});
      } else pain = await getJSON(base + '/' + kind, {});
      painPhone = '';
    } catch (e) { painErr = e.message; }
    finally { painBusy = false; inject(true); }
  }
  root.addEventListener('click', async e => {
    if (e.target.closest('#checkinExample')) {
      if (showingExample) showingExample = false;
      else await loadExample();
      inject(true);
    }
    if (e.target.closest('#historyMore')) { historyExpanded = !historyExpanded; inject(true); }
    if (e.target.closest('#pcToggle')) painAction(pain?.active ? 'stop' : 'start');
    if (e.target.closest('#pcNow')) painAction('send-now');
    if (e.target.closest('#pcSurveyToggle')) painAction(pain?.survey_on ? 'survey-off' : 'survey-on');
    if (e.target.closest('#pcSurveyNow')) painAction('survey-now');
    if (e.target.closest('#pcCall')) painAction('call');
  });
  root.addEventListener('input', e => { if (e.target.id === 'pcPhone') painPhone = e.target.value; });
  root.addEventListener('change', e => { if (e.target.id === 'pcEvery') painEvery = e.target.value; if (e.target.id === 'pcSurveyEvery') surveyEvery = e.target.value; });

  function inject(force = false) {
    if (!record) return;
    const exists = document.getElementById(role === 'patient' ? 'feelCard' : 'fromPatient');
    if (exists && !force) return;
    exists?.remove();
    if (role === 'patient') document.querySelector('.patient-grid')?.insertAdjacentHTML('afterend', patientCard());
    else {
      const focusId = document.activeElement?.id, sel = focusId === 'pcPhone' ? [document.activeElement.selectionStart, document.activeElement.selectionEnd] : null;
      document.getElementById('painCard')?.remove();
      document.getElementById('checkinHistory')?.remove();
      document.querySelector('.nurse-head')?.insertAdjacentHTML('afterend', nurseCard() + checkinHistory() + painCard());
      if (focusId === 'checkinExample' || focusId === 'historyMore') document.getElementById(focusId)?.focus({preventScroll:true});
      if (focusId === 'pcPhone') { const i = document.getElementById('pcPhone'); i?.focus(); if (sel) i?.setSelectionRange(...sel); }
    }
  }
  if (role === 'patient') {
    // One patient page for every route in (this menu item or the QR code): open it once the shared link exists.
    const go = async (tries = 0) => {
      await refresh(true);
      if (link) location.replace(link.path);
      else if (tries < 20) setTimeout(() => go(tries + 1), 300);
      else root.innerHTML = '<section class="unavailable"><h1>Your visit page is unavailable</h1><p>Please ask your nurse.</p></section>';
    };
    root.innerHTML = '<p style="padding:60px 0;text-align:center">Opening your visit…</p>';
    go();
    return;
  }
  // care.js redraws by replacing the page; put the card back after each redraw.
  new MutationObserver(() => inject()).observe(root, {childList: true});
  refresh(false);
  setInterval(() => { if (!document.hidden) refresh(false); }, 15000);
})();
