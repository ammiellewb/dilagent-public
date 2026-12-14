/* Clinician side of the patient view.
   - "Patient view" shares a plain-language brief of this visit (no risk estimate) and shows a QR code the patient scans.
   - The patient's survey answers come back here: a card on the Risk view and a line on the board.
   - Answers that match model inputs (chest discomfort, pain spreading, sweating, cough or fever) are shown as
     suggestions. Nothing changes until a clinician approves; approving re-scores with the trained model.
   The brief is re-shared whenever the record is drawn, so the patient's page keeps up with results. */

const SURVEY_LABELS = {chest_pain: 'Chest pain, pressure or tightness', spreading_pain: 'Pain spreading to arm, jaw, neck, back or shoulder',
  breathless: 'Trouble breathing', sweating: 'Sweating', nausea: 'Nausea', dizzy: 'Dizzy or faint', cough_or_fever: 'Cough or fever',
  tired: 'Unusually tired', none: 'None of these'};
const MODEL_INPUT_LABELS = {chest_discomfort: 'Chest discomfort', radiation: 'Pain radiating', sweating: 'Sweating', cough_or_fever: 'Cough or fever'};
const FEELING = {better: 'Better than on arrival', same: 'About the same as on arrival', worse: 'Worse than on arrival'};

/* ---------- the brief: plain words, no estimate ---------- */
// "Rohan Shah" -> "Rohan"; "Mr. Shah" -> "Mr. Shah" (a title needs the surname with it).
function greetingName(name) {
  const parts = String(name || '').trim().split(/\s+/);
  return /^(mr|mrs|ms|miss|mx|dr)\.?$/i.test(parts[0] || '') ? parts.slice(0, 2).join(' ') : parts[0] || 'there';
}
function patientBrief(p) {
  const h = elapsedHours(p), trops = visibleTroponins(p, h), r = repeatStatus(p, h), s = careStatus(p, h);
  const when = hrs => hrs <= 0.25 ? 'soon after you arrived' : `about ${minutesLabel(hrs)} after you arrived`;
  const tests = [];
  if (trops[0]) tests.push({key: 'troponin', name: 'Heart blood test (troponin)', status: 'done', when: when(trops[0].availableAt)});
  else tests.push({key: 'troponin', name: 'Heart blood test (troponin)', status: p.extraction ? 'not_ordered' : 'pending', when: ''});
  if (trops[1]) tests.push({key: 'troponin_repeat', name: 'Repeat heart blood test', status: 'done', when: when(trops[1].availableAt)});
  else if (trops[0] && (r.state === 'due' || r.state === 'overdue')) tests.push({key: 'troponin_repeat', name: 'Repeat heart blood test', status: 'due',
    when: r.state === 'overdue' || r.dueIn <= 0.1 ? 'now' : `in about ${minutesLabel(r.dueIn)}`});
  if (p.input) tests.push({key: 'ecg', name: 'Heart tracing (ECG)', status: p.input.ecg ? 'done' : 'not_ordered', when: ''});
  const next = [];
  if (tests.some(x => x.key === 'troponin_repeat' && x.status === 'due')) next.push(`A second heart blood test ${tests.find(x => x.key === 'troponin_repeat').when === 'now' ? 'now' : tests.find(x => x.key === 'troponin_repeat').when}. A nurse will take it.`);
  const byStatus = {consult: 'A heart specialist (cardiologist) will come and see you.', cathlab: 'Your care team will explain a heart procedure to you before anything happens.',
    admit: 'You will be moved to a hospital ward. A nurse will tell you when.', discharge: 'Your doctor will talk with you about going home.'};
  if (byStatus[s.id]) next.push(byStatus[s.id]);
  next.push('Your doctor will go through your results with you.');
  const ok = !!p.confirmed;   // patients only see results from a confirmed chart, and never the estimate
  return {patient_id: p.id, first_name: greetingName(p.name), bed: p.bed, arrived_at: Date.parse(p.arrivedAt) - clockOffsetMs, tests, next_steps: next.slice(0, 4),
    results_confirmed: ok, troponins: ok ? trops.map(o => ({hours: o.takenAt, value: o.value})) : [], ecg_documented: ok && !!p.input?.ecg,
    conditions: ok ? [...(p.input?.comorbidities || []), ...(p.input?.prior_ischemic_heart_disease ? ['Prior heart disease'] : [])] : [],
    sex: ['M', 'F'].includes(p.input?.sex) ? p.input.sex : null};
}
const shareTimers = new Map();
async function sharePatientView(p) {
  const r = await api('/patient-view/share', {...patientBrief(p), token: p.patientLink?.token || null});
  p.patientLink = {token: r.token, path: r.path, lan: r.lan_origin, at: Date.now()};
  persist();
  return p.patientLink;
}
function refreshPatientView(p) {           // keep the patient's page current; debounced, silent on failure
  if (!p?.patientLink) return;
  clearTimeout(shareTimers.get(p.id));
  shareTimers.set(p.id, setTimeout(() => sharePatientView(p).catch(() => {}), 800));
}

/* ---------- QR dialog ---------- */
function patientLinkHost() {
  let h = document.getElementById('patientLinkHost');
  if (!h) { h = document.createElement('div'); h.id = 'patientLinkHost'; document.body.appendChild(h); }
  return h;
}
async function openPatientViewDialog(p) {
  const host = patientLinkHost();
  host.innerHTML = `<dialog class="pv-dialog" id="pvDialog" aria-labelledby="pvTitle"><div class="dialog-head"><div><p class="eyebrow">PATIENT VIEW</p><h2 id="pvTitle">${escapeHtml(p.name)}’s phone</h2>
      <p class="pv-sub">The patient scans this to see their tests in plain language and answer how they’re feeling. It never shows the risk estimate.</p></div>
      <button type="button" class="icon-button" id="pvClose" aria-label="Close">×</button></div><div class="pv-body" id="pvBody"><span class="spinner" aria-hidden="true"></span> Preparing the link…</div></dialog>`;
  const d = document.getElementById('pvDialog');
  document.getElementById('pvClose').onclick = () => d.close();
  d.showModal();
  try {
    const link = await sharePatientView(p);
    const phoneUrl = (link.lan || location.origin) + link.path, here = location.origin + link.path;
    const onLocalhost = /^(localhost|127\.|\[::1\])/.test(location.hostname);
    document.getElementById('pvBody').innerHTML = `<div class="pv-qr">${typeof qrcode === 'function' ? (() => { const q = qrcode(0, 'M'); q.addData(phoneUrl); q.make(); return q.createSvgTag({cellSize: 5, margin: 2, scalable: true, alt: 'QR code for the patient view'}); })() : ''}</div>
      <div class="pv-side"><p class="pv-url"><code>${escapeHtml(phoneUrl)}</code></p>
        <div class="pv-actions"><button class="button primary" id="pvOpen">Open patient view here</button><button class="button" id="pvCopy">Copy link</button></div>
        <ul class="pv-notes"><li>Shows: tests done and coming up, what each one is for, what happens next, and a 5-question survey.</li>
          <li>Answers appear on this record and the board. Symptom answers become suggestions you approve.</li>
          ${onLocalhost && link.lan ? '<li><strong>For a phone:</strong> it must be on the same Wi-Fi, and the server must be started with <code>--host 0.0.0.0</code>. Voice answers need the laptop (browsers only allow the microphone on https or localhost).</li>' : ''}
          ${!link.lan ? '<li>No local network address found, so the QR only works on this laptop.</li>' : ''}
          <li>The link expires after 12 hours and nothing is kept after the server restarts.</li></ul></div>`;
    document.getElementById('pvOpen').onclick = () => window.open(here, 'dilPatientView', 'width=420,height=860');
    document.getElementById('pvCopy').onclick = async () => { try { await navigator.clipboard.writeText(phoneUrl); toast('Patient view link copied.'); } catch { toast(phoneUrl); } };
    pollPatientSurveys();
  } catch (e) {
    document.getElementById('pvBody').innerHTML = `<p class="err-text">Couldn’t create the patient link: ${escapeHtml(e.message)}</p>`;
  }
}

/* ---------- answers coming back ---------- */
let surveyPolling = false;
async function pollPatientSurveys() {
  if (surveyPolling) return;
  surveyPolling = true;
  try {
    // One call for every open link: it may have been created here, in the patient view or on a phone.
    let all;
    try { all = await api('/patient-view/links'); } catch { return; }
    try {   // pain check-ins by text: keep the latest status for the board
      const checks = await api('/pain-checks');
      let changed = false;
      for (const p of patients) {
        const c = checks.find(x => x.patient_id === p.id) || null, before = JSON.stringify(p.painCheck || null);
        if (JSON.stringify(c) !== before) {
          const newFlag = c?.flags?.find(f => !(p.painCheck?.flags || []).includes(f));
          p.painCheck = c; changed = true;
          if (newFlag) toast(`${p.name}: ${newFlag}`);
        }
      }
      if (changed) {
        persist();
        if (view === 'patients' && !selectedId && document.getElementById('directoryRows')) renderRows();
        const open = selectedId && patients.find(p => p.id === selectedId);
        const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
        if (view === 'patients' && open && activeTab === 'summary' && !typing) {   // redraw just the pain card
          const old = document.getElementById('pvPain'), html = painTrendMarkup(open);
          if (old) html ? old.outerHTML = html : old.remove();
          else if (html) { const host = document.getElementById('pvCard'); host ? host.insertAdjacentHTML('afterend', html) : document.getElementById('patientContent')?.insertAdjacentHTML('afterbegin', html); }
        }
      }
    } catch {}
    const byPatient = new Map(all.map(l => [l.patient_id, l]));
    for (const p of patients) {
      const found = byPatient.get(p.id);
      if (!found) { if (p.patientLink) { delete p.patientLink; persist(); } continue; }
      if (p.patientLink?.token !== found.token) { p.patientLink = {token: found.token, path: found.path, lan: found.lan_origin, at: Date.now()}; persist(); }
      const list = found.submissions;
      const known = new Set((p.patientSurveys || []).map(s => s.id));
      const fresh = list.filter(s => !known.has(s.id));
      if (!fresh.length) continue;
      const decided = Object.fromEntries((p.patientSurveys || []).map(s => [s.id, s.decisions || {}]));
      p.patientSurveys = list.map(s => ({...s, decisions: decided[s.id] || {}}));
      persist();
      const last = fresh.at(-1);
      toast(`${p.name} answered the bedside survey${last.flags.length ? ': ' + last.flags.join(', ') : '.'}`);
      if (view === 'patients' && selectedId === p.id) render();
      else if (view === 'patients' && !selectedId && document.getElementById('directoryRows')) renderRows();
    }
  } finally { surveyPolling = false; }
}
setInterval(() => { if (!document.hidden) pollPatientSurveys(); }, 15000);

function latestSurvey(p) { return (p.patientSurveys || []).at(-1) || null; }
/* Model-input suggestions: only where the patient's answer differs from what the record holds now. */
function surveySuggestions(p, s) {
  if (!s || !p.input) return [];
  return Object.entries(s.model_inputs || {}).filter(([k, v]) => (p.input.symptoms?.[k] ?? false) !== v && !s.decisions?.[k])
    .map(([k, v]) => ({key: k, label: MODEL_INPUT_LABELS[k], now: p.input.symptoms?.[k] ?? false, patient: v}));
}
function patientSaysMarkup(p) {          // one line on the board
  const pc = p.painCheck, pcLast = pc?.ratings?.filter(r => r.score != null).at(-1) || (pc?.ratings?.at(-1) && {note: true});
  const text = pc && (pc.flags.length || pcLast) ? `<span class="pv-chip ${pc.flags.length ? 'worry' : ''}" title="Pain check-ins by text${pc.active ? ' every ' + pc.interval_min + ' min' : ' (off)'}">📱 ${escapeHtml(pc.flags.length ? pc.flags.join(' · ') : (pcLast.score != null ? 'Pain ' + pcLast.score + '/5 by text' : 'Note from the patient'))}</span>` : '';
  return text + patientSurveyChip(p);
}
function patientSurveyChip(p) {
  const s = latestSurvey(p);
  if (!s) return p.patientLink ? '<span class="pv-chip quiet" title="Patient view shared; no answers yet">▦ Patient view shared</span>' : '';
  const worry = s.flags.length > 0;
  return `<span class="pv-chip ${worry ? 'worry' : ''}" title="Bedside survey at ${new Date(s.at).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'})}">🗨 Patient: ${escapeHtml(worry ? s.flags.join(' · ') : FEELING[s.feeling] || 'answered the survey')}</span>`;
}
function surveyCardMarkup(p) {
  const s = latestSurvey(p);
  if (!s) return '';
  const at = new Date(s.at).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'});
  const sym = s.symptoms.length ? s.symptoms.map(k => `<span class="pv-sym ${['chest_pain', 'spreading_pain', 'breathless', 'dizzy'].includes(k) ? 'warn' : ''}">${escapeHtml(SURVEY_LABELS[k] || k)}</span>`).join('') : '<span class="muted">Not answered</span>';
  const sugg = surveySuggestions(p, s);
  const note = s.note_en || s.note, said = s.said_en || s.said;
  return `<section class="panel pv-card" id="pvCard"><div class="panel-head"><div><h2>From the patient</h2><p>Bedside survey · ${at}${s.language !== 'en' ? ' · answered in ' + escapeHtml({fr: 'French', es: 'Spanish', hi: 'Hindi', pa: 'Punjabi', gu: 'Gujarati'}[s.language] || s.language) + ', shown in English' : ''}${(p.patientSurveys || []).length > 1 ? ` · ${(p.patientSurveys || []).length} answers so far` : ''}</p></div>
      ${s.flags.length ? `<span class="pv-flag">${escapeHtml(s.flags.join(' · '))}</span>` : ''}</div><div class="card-body">
    <dl class="pv-answers"><div><dt>Feeling</dt><dd>${escapeHtml(FEELING[s.feeling] || 'Not answered')}</dd></div>
      <div><dt>Pain now</dt><dd>${s.pain_score != null ? s.pain_score + ' / 10' : '—'}</dd></div>
      <div><dt>Own health today</dt><dd>${s.health_today != null ? s.health_today + ' / 100' : '—'}</dd></div></dl>
    <div class="pv-syms">${sym}</div>
    ${said ? `<blockquote class="pv-quote"><small>In their words</small>${escapeHtml(said)}</blockquote>` : ''}
    ${note ? `<blockquote class="pv-quote"><small>Note for the care team</small>${escapeHtml(note)}</blockquote>` : ''}
    ${sugg.length ? `<div class="pv-sugg"><p class="section-label">SUGGESTED MODEL INPUTS · NEED YOUR APPROVAL</p>
      ${sugg.map(g => `<div class="pv-sugg-row"><span><strong>${escapeHtml(g.label)}</strong>: record says ${g.now ? 'yes' : 'no'}, patient now says <b>${g.patient ? 'yes' : 'no'}</b></span>
        <span class="pv-sugg-btns"><button class="button small primary" data-pv-apply="${g.key}">Approve</button><button class="button small" data-pv-skip="${g.key}">Keep record</button></span></div>`).join('')}
      ${sugg.length > 1 ? '<button class="button small" data-pv-apply-all>Approve all and re-score</button>' : ''}
      <p class="tool-hint">The model was trained on symptoms at presentation. Use what the patient reports now only if it reflects the presentation.</p></div>` : ''}
    </div></section>`;
}
function painTrendMarkup(p) {             // pain over time from text check-ins and survey answers
  if (typeof painPoints !== 'function') return '';
  const pts = painPoints(p.painCheck?.ratings);
  if (!pts.length && !(p.painCheck?.ratings || []).some(r => r.note || r.said)) return '';
  const pc = p.painCheck;
  return `<section class="panel pv-card" id="pvPain"><div class="panel-head"><div><h2>Pain check-ins by text</h2><p>${pc?.active ? `Every ${pc.interval_min} min · 1 = none or mild, 5 = worst · nurse can turn these off` : '1 = none or mild, 5 = worst'}</p></div>
      ${pc?.flags?.length ? `<span class="pv-flag">${escapeHtml(pc.flags.join(' · '))}</span>` : ''}</div><div class="card-body">${pts.length ? painChartMarkup(pts, {title: 'Chest pain, 1–5'}) : ''}${painNotesMarkup(pc?.ratings, {limit: 4})}</div></section>`;
}
function applySurveySuggestions(p, keys) {
  const s = latestSurvey(p); if (!s || !p.input) return;
  const symptoms = {...(p.input.symptoms || {})}, changed = [];
  keys.forEach(k => { if (k in (s.model_inputs || {})) { symptoms[k] = s.model_inputs[k]; s.decisions[k] = 'applied'; changed.push(`${MODEL_INPUT_LABELS[k]} ${s.model_inputs[k] ? 'yes' : 'no'}`); } });
  if (!changed.length) return;
  p.input = {...p.input, symptoms};
  p.modelOverrides = {...(p.modelOverrides ?? {}), symptoms};
  p.revision++; p.completed = false;
  p.notes.push({type: 'Chart correction', text: `Symptoms updated from the patient's bedside survey (approved by the clinician): ${changed.join(', ')}.`, revision: p.revision, time: new Date().toISOString()});
  persist();
  if (p.confirmed) runPredictions(p).then(() => { render(); toast(`${p.name}: symptoms updated from the survey and re-scored.`); });
  else { render(); toast('Symptoms updated. Confirm the chart to re-score.'); }
}

/* ---------- mounting into the physician workspace ---------- */
function mountPatientLink(p) {
  const state = document.querySelector('.record-state');
  if (state && !state.querySelector('#pvBtn')) state.insertAdjacentHTML('beforeend', `<button class="button small pv-btn" id="pvBtn" title="Show a QR code the patient scans on their phone to answer how they feel">▦ Patient QR${latestSurvey(p) ? ' <i class="pv-dot" aria-label="has answers"></i>' : ''}</button>`);
  document.getElementById('pvBtn')?.addEventListener('click', () => openPatientViewDialog(p));
  if (activeTab === 'summary') {
    const host = document.getElementById('patientContent');
    const card = surveyCardMarkup(p);
    if (host && card) host.insertAdjacentHTML('afterbegin', card);
    const chart = painTrendMarkup(p);
    if (host && chart) (document.getElementById('pvCard') || host).insertAdjacentHTML(document.getElementById('pvCard') ? 'afterend' : 'afterbegin', chart);
  }
  const card = document.getElementById('pvCard');
  card?.querySelectorAll('[data-pv-apply]').forEach(b => b.onclick = () => applySurveySuggestions(p, [b.dataset.pvApply]));
  card?.querySelector('[data-pv-apply-all]')?.addEventListener('click', () => applySurveySuggestions(p, surveySuggestions(p, latestSurvey(p)).map(g => g.key)));
  card?.querySelectorAll('[data-pv-skip]').forEach(b => b.onclick = () => { const s = latestSurvey(p); s.decisions[b.dataset.pvSkip] = 'kept'; persist(); render(); });
  refreshPatientView(p);
}
