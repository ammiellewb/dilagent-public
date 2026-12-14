'use strict';
/* Nursing workspace: the patient list and one patient's page (vitals with NEWS2, red flags, what's due next,
   observations, SBAR with a cited Dil draft). Rendering only; state and events live in care.js.
   Rules: red flags and NEWS2 are code (nursing.js), not AI. Missing is never normal. Nurse vitals are kept in the
   nursing store and never change the physician's chart. */

let nstore = loadNursing();
let aiDraft = null;          // {key, busy, error, result}
let vitalsOpen = false;
let vitalsError = '';
let vitalsDraft = {};
let escalating = null;       // {flagIndex, note} while the escalation form is open
let voice = {state: 'idle'}; // idle | recording | working | pending | error; pending holds {transcript, vitals, observations}

const isoNow = () => new Date(nowMs()).toISOString();
const hoursAt = (p, iso) => {
  const a = Date.parse(p.arrivedAt || ''), t = Date.parse(iso || '');
  return Number.isFinite(a) && Number.isFinite(t) ? Math.max(0, (t - a) / 3.6e6) : null;
};
const ageSexText = p => p.input ? [p.input.age != null ? p.input.age + ' y' : '', p.input.sex || ''].filter(Boolean).join(' · ') : '';
const LEVEL_LABEL = {call: 'Call now', urgent: 'Urgent', watch: 'Watch'};
const factList = (p, fields) => fields.flatMap(f => (p.extraction?.facts || []).filter(x => x.field === f && x.status === 'present'));
const factLine = f => [f.value, f.unit && !String(f.value).endsWith(f.unit) ? f.unit : ''].filter(Boolean).join(' ');

/* ---------------------------------------------------------------- patient list */
const nurseHref = p => `care.html?view=nurse&amp;case=${encodeURIComponent(p.id)}`;
const pullHref = p => `index.html?view=physician&amp;case=${encodeURIComponent(p.id)}&amp;pull=1`;
/* No chart pulled and nothing recorded by a nurse: one quiet line, so the patients with findings stand out. */
const isQuiet = p => !p.extraction && !nurseEntries(nstore, p.id).length && !troponinObservations(p).length
  && !redFlags(p, nstore).some(f => f.level !== 'watch');
function quietRow(p) {
  const h = elapsedHours(p);
  return `<div class="pt-quiet"><a href="${nurseHref(p)}"><strong>${esc(p.name)}</strong> · ${esc(p.bed.replace(/^ED · /, ''))} · ${esc(p.reason || 'Reason unrecorded')}${h !== null ? ' · ' + esc(minutesLabel(h)) + ' since arrival' : ''}</a>
    <span>Chart not pulled · no vitals</span><a class="pull" href="${pullHref(p)}">Pull chart</a></div>`;
}
function patientRow(p) {
  const h = elapsedHours(p), flags = redFlags(p, nstore, h), top = flags[0], v = latestVitals(p, nstore), s = news2(v);
  const vitTask = nursingTasks(p, nstore, h).find(t => t.kind === 'vitals');
  const trop = troponinTrend(p, h);
  const status = p.careStatus?.id ? careStatusInfo(p.careStatus.id)[1] : '';
  const win = h === null ? '' : `<span class="win-bar" aria-hidden="true"><i style="width:${Math.min(100, h / WINDOW_HOURS * 100)}%"></i></span>`;
  return `<a class="pt-row ${top?.level || 'clear'}" href="${nurseHref(p)}">
    <span class="pt-who"><strong>${esc(p.name)}</strong><small>${esc([p.bed.replace(/^ED · /, ''), ageSexText(p)].filter(Boolean).join(' · '))}</small><small>${esc(p.reason || '')}${status ? ' · ' + esc(status) : ''}</small></span>
    <span class="pt-time"><b>${h === null ? '—' : minutesLabel(h)}</b><small>since arrival</small>${win}</span>
    <span class="pt-news ${s ? (s.incomplete.length ? 'partial ' : '') + s.level : 'none'}"><b>${v ? esc(news2Label(s)) : 'No vitals'}</b><small>${s?.incomplete.length ? esc(s.incomplete.length > 2 ? s.incomplete.length + ' values not recorded' : news2Missing(s)) : !p.extraction && !v ? 'Chart not pulled' : vitTask ? 'Vitals ' + esc(dueText(vitTask)) : ''}</small></span>
    <span class="pt-trop ${trop.tone}"><b>${esc(trop.text)}</b><small>${esc(trop.sub || 'troponin')}</small></span>
    <span class="pt-flag">${top ? `<i class="lvl ${top.level}">${LEVEL_LABEL[top.level]}</i>${esc(top.text)}` : '<small>No red flags</small>'}</span></a>`;
}
function sortForNurse(list) {
  const key = p => {
    const h = elapsedHours(p), f = redFlags(p, nstore, h), s = news2(latestVitals(p, nstore));
    const overdue = nursingTasks(p, nstore, h).some(t => t.kind !== 'window' && t.dueIn < 0);
    return [f.some(x => x.level === 'call') ? 0 : 1, f.some(x => x.level === 'urgent') || overdue ? 0 : 1, -(s?.total ?? -1), -(h ?? 0)];
  };
  return list.map(p => [key(p), p]).sort((a, b) => { for (let i = 0; i < 4; i++) if (a[0][i] !== b[0][i]) return a[0][i] - b[0][i]; return 0; }).map(x => x[1]);
}
function listPage(all) {
  const mine = Array.isArray(nstore.assignment) ? all.filter(p => nstore.assignment.includes(p.id)) : all;
  const calls = mine.filter(p => redFlags(p, nstore)[0]?.level === 'call').length;
  return `<div class="nurse-page"><header class="nurse-head"><div class="eyebrow">Nursing workspace</div><h1>My patients</h1>
    <p>${mine.length} patient${mine.length === 1 ? '' : 's'} · as of ${new Date(nowMs()).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'})}${calls ? ` · <strong class="calls">${calls} need${calls === 1 ? 's' : ''} the physician now</strong>` : ''}</p></header>
    <details class="assign chip"><summary>Showing ${mine.length} of ${all.length} <span aria-hidden="true">▾</span></summary><div class="assign-list">${all.map(p => `<label><input type="checkbox" data-assign="${esc(p.id)}" ${!Array.isArray(nstore.assignment) || nstore.assignment.includes(p.id) ? 'checked' : ''}> ${esc(p.name)} · ${esc(p.bed.replace(/^ED · /, ''))}</label>`).join('')}</div></details>
    <div class="pt-head" aria-hidden="true"><span>Patient</span><span>Since arrival</span><span>Early warning</span><span>Troponin</span><span>Top flag</span></div>
    <nav class="pt-list" aria-label="My patients">${mine.length ? sortForNurse(mine.filter(p => !isQuiet(p))).map(patientRow).join('') : '<p class="empty-value">No patients chosen. Open “Showing 0 of …” to choose.</p>'}</nav>
    ${(() => { const quiet = mine.filter(isQuiet); return quiet.length ? `<section class="pt-quiet-list" aria-label="Charts not pulled"><h2>Nothing recorded yet <small>${quiet.length}</small></h2>${quiet.map(quietRow).join('')}</section>` : ''; })()}
    <p class="foot">Sorted by who needs the physician now, then overdue care, then NEWS2. Red flags, NEWS2 and troponin direction are calculated by rules, not AI. Troponin is amber when rising; green only below the assay limit set in the physician Settings${loadTroponinLimit().value ? ` (${loadTroponinLimit().value} ng/L)` : ', which is not set'}.</p></div>`;
}

/* ---------------------------------------------------------------- one patient */
const sentFor = (p, f) => escalationsFor(nstore, p.id).filter(e => e.flagText === f.text && e.trigger === f.trigger).at(-1);
function escalationText(p, f) {
  const v = latestVitals(p, nstore);
  return `${f.text}. ${f.trigger} (source: ${f.source}).${v ? ' Latest vitals — ' + vitalsSentence(v) : ''}`;
}
function flagBanner(p) {
  const flags = redFlags(p, nstore);
  if (!flags.length) return `<section class="flags none" aria-label="Red flags"><p>No red flags from the latest vitals, ECG or troponin.</p></section>`;
  return `<section class="flags" aria-label="Red flags">${flags.map((f, i) => {
    const sent = f.level !== 'watch' && sentFor(p, f);
    const action = f.level === 'watch' ? '' : sent ? `<span class="sent" title="${esc(sent.note)}">Sent ${esc(clock(sent.at))} ✓</span>`
      : escalating?.flagIndex === i ? '' : `<button class="escalate" data-escalate="${i}">Escalate to physician</button>`;
    const form = escalating?.flagIndex === i && !sent ? `<form id="escalateForm" class="escalate-form"><label for="escNote">Note to the physician <small>(prefilled from the flag and its source; edit before sending)</small></label>
      <textarea id="escNote" rows="3" maxlength="1200">${esc(escalating.note)}</textarea>
      <div class="form-row"><button type="submit">Send to physician</button><button type="button" id="cancelEscalate" class="ghost">Cancel</button><small>Nothing is sent until you press Send. It appears on the physician’s list.</small></div></form>` : '';
    return `<div class="flag ${f.level}"><span class="lvl ${f.level}">${LEVEL_LABEL[f.level]}</span><div><b>${esc(f.text)}</b><small>${esc(f.trigger)} · ${esc(f.source)}</small>${form}</div>${action}</div>`;
  }).join('')}</section>`;
}
function sendEscalation(p) {
  const f = redFlags(p, nstore)[escalating?.flagIndex];
  const note = (root.querySelector('#escNote')?.value ?? escalating?.note ?? '').trim();
  if (!f || !note) return;
  nstore = loadNursing();
  const at = isoNow();
  nstore.escalations.push({id: 'e' + Date.now().toString(36), patientId: p.id, flagText: f.text, trigger: f.trigger, source: f.source, note, at});
  if (!saveNursing(nstore)) { announce('Browser storage unavailable: escalation not sent.'); return; }
  escalating = null;
  announce(`Escalation sent to the physician at ${clock(at)}.`);
  draw();
}
function dueStrip(p) {
  const tasks = nursingTasks(p, nstore);
  if (!tasks.length) return '';
  return `<section class="due" aria-label="Due next"><h2>Due next</h2><ol>${tasks.map(t => `<li class="${t.continuous || t.dueIn < -1 / 60 ? 'over' : t.dueIn <= .25 ? 'soon' : ''}"><span>${esc(t.label)}</span><b>${esc(dueText(t))}</b></li>`).join('')}</ol></section>`;
}
function vitalCell(v, s, key, text) {
  const score = s.parts[key];
  const quote = key === 'acvpu' && v.acvpuAt ? `Recorded by the nurse at ${clock(v.acvpuAt)}` : v.source === 'note' && v.quotes?.[key] ? v.quotes[key] : '';
  return score === null ? '<td class="missing" title="Not recorded: never assumed normal">—</td>'
    : `<td class="s${score}"${quote ? ` title="${esc(quote)}"` : ''}>${esc(text)}</td>`;
}
function vitalsForm() {
  const d = vitalsDraft, val = k => d[k] != null ? ` value="${esc(d[k])}"` : '';
  const sel = (k, opts) => `<select name="${k}" id="vf-${k}">${opts.map(([v, t]) => `<option value="${v}"${(d[k] ?? '') === v ? ' selected' : ''}>${t}</option>`).join('')}</select>`;
  const num = (k, label, attrs) => `<label for="vf-${k}">${label}<input id="vf-${k}" name="${k}" type="number" inputmode="decimal" ${attrs}${val(k)}></label>`;
  return `<form id="vitalsForm" class="vitals-form" novalidate>
    ${num('rr', 'Resp. rate <small>/min</small>', 'min="0" max="80"')}${num('spo2', 'SpO₂ <small>%</small>', 'min="50" max="100"')}
    <label for="vf-onO2">Air or oxygen${sel('onO2', [['', 'Not recorded'], ['air', 'Room air'], ['o2', 'On oxygen']])}</label>
    ${num('sbp', 'Systolic <small>mmHg</small>', 'min="40" max="300"')}${num('dbp', 'Diastolic <small>mmHg</small>', 'min="20" max="200"')}
    ${num('hr', 'Pulse <small>/min</small>', 'min="20" max="250"')}${num('temp', 'Temp <small>°C</small>', 'min="30" max="44" step="0.1"')}
    <label for="vf-acvpu">Consciousness${sel('acvpu', [['', 'Not recorded'], ['A', 'Alert'], ['C', 'New confusion'], ['V', 'Voice'], ['P', 'Pain'], ['U', 'Unresponsive']])}</label>
    <label for="vf-chestPain">Chest pain now${sel('chestPain', [['', 'Not asked'], ['none', 'Denies'], ['unchanged', 'Unchanged'], ['new', 'New'], ['worse', 'Worse']])}</label>
    <label for="vf-note" class="wide">Note <small>(optional)</small><input id="vf-note" name="note" maxlength="300"${val('note')}></label>
    <div class="form-row wide"><button type="submit">Save vitals</button><button type="button" id="cancelVitals" class="ghost">Cancel</button><small role="alert">${esc(vitalsError)}</small></div></form>`;
}
function painCell(v) {
  const l = painLabel(v), alarm = v.chestPain === 'new' || v.chestPain === 'worse' ? 's3' : '';
  if (!l) return '<td class="missing" title="Not asked or not recorded: never assumed absent">—</td>';
  const q = v.source === 'note' ? v.quotes?.chestPain : '';
  return q ? `<td class="pain ${alarm}"><details class="cell-src"><summary>${esc(l[0])}<small>${esc(l[1])}</small></summary><q>${esc(q)}</q></details></td>`
    : `<td class="pain ${alarm}">${esc(l[0])}<small>${esc(l[1])}</small></td>`;
}
const ACVPU_NAMES = {A: 'Alert', C: 'New confusion', V: 'Responds to voice', P: 'Responds to pain', U: 'Unresponsive'};
function acvpuQuick(v) {
  if (!v || v.acvpu) return '';
  return `<div class="acvpu-quick" role="group" aria-label="Record consciousness"><span>Consciousness not recorded for the ${v.source === 'note' ? 'arrival set' : clock(v.at) + ' set'}. Record it now:</span>
    ${Object.entries(ACVPU_NAMES).map(([k, name]) => `<button type="button" data-acvpu="${k}" title="${name}" aria-label="${name}">${k}</button>`).join('')}</div>`;
}
function recordAcvpu(p, value) {
  if (!ACVPU_NAMES[value]) return;
  nstore = loadNursing();
  const v = latestVitals(p, nstore), at = isoNow();
  if (!v || v.acvpu) return;
  const rec = (nstore.patients[p.id] ||= {vitals: []});
  if (v.source === 'note') rec.admissionAddenda = {...(rec.admissionAddenda || {}), acvpu: value, at};
  else { const e = rec.vitals.find(x => x.id === v.id); if (!e) return; e.acvpu = value; e.acvpuAt = at; }
  if (!saveNursing(nstore)) { announce('Browser storage unavailable: not saved.'); return; }
  announce(`Consciousness recorded: ${ACVPU_NAMES[value]}. ${news2Label(news2(latestVitals(p, nstore)))}.`);
  draw();
}

/* ---- voice quick entry: speech → transcript → the existing /extract → pending facts the nurse confirms ---- */
/* Same mic glyph as the physician Copilot button (instrument.js). */
const MIC_ICON = '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><rect x="7.5" y="2" width="5" height="10" rx="2.5"/><path d="M4.5 9a5.5 5.5 0 0 0 11 0M10 14.5V18M7 18h6"/></svg>';
const VOICE_LABEL = {blood_pressure: 'Blood pressure', heart_rate: 'Pulse', respiratory_rate: 'Resp. rate', oxygen_saturation: 'SpO₂', temperature: 'Temperature'};
/* Nurse copilot: opened from the Copilot button in the top bar, laid out like the physician copilot
   (recording deck on the left, prompts and a request box on the right). Speech or typing goes through the
   existing transcription and extraction; the result is a pending card that saves nothing until Confirm. */
let copilotOpen = false;
/* Prompts insert words only: never a number, so nothing can be confirmed that the nurse did not say. */
const COPILOT_PROMPTS = ['Denies chest pain', 'Chest pain worse', 'Now nauseous', 'Short of breath', 'Sweating'];
const copilotButton = () => `<button type="button" id="openNurseCopilot" class="copilot-call" aria-controls="nurseCopilot" aria-expanded="${copilotOpen}">${MIC_ICON}Copilot</button>`;
function copilotPanel(p) {
  if (!copilotOpen) return '';
  const busy = voice.state === 'working', rec = voice.state === 'recording';
  const state = rec ? 'Listening…' : busy ? esc(voice.step || 'Working…') : 'Microphone off';
  const status = voice.state === 'error' ? `<span class="err">${esc(voice.error)}</span>` : rec ? 'Say the vital signs or what you observed, then press Stop.' : 'Nothing is saved until you confirm.';
  let card = '';
  if (voice.state === 'pending') {
    const pd = voice.pending, items = [...pd.vitalItems, ...pd.observations];
    card = `<div class="voice-card"><p class="heard">Heard: “${esc(pd.transcript)}”</p>
    ${items.length ? `<ul>${items.map((it, i) => `<li><label><input type="checkbox" data-voice-keep="${i}" ${it.keep ? 'checked' : ''}> <b>${esc(it.label)}</b> ${esc(it.text)}</label><q>${esc(it.quote)}</q></li>`).join('')}</ul>`
      : '<p class="hint">No vital signs or findings could be read from that. Nothing to save.</p>'}
    <p class="hint">Pending: read from your words by the extraction and checked against them. Values are what you said, not calculated.${pd.vitalItems.length && pd.vitalItems.length < 5 ? ' Saving starts a new vitals set with only these values; NEWS2 stays incomplete until the rest are recorded (earlier values are not carried over).' : ''}</p>
    <div class="form-row">${items.length ? '<button type="button" id="voiceConfirm">Confirm and save</button>' : ''}<button type="button" id="voiceDiscard" class="ghost">Discard</button></div></div>`;
  }
  return `<section id="nurseCopilot" class="nurse-copilot" aria-label="Nurse copilot">
    <div class="nc-head"><span class="nc-ribbon" aria-hidden="true">${MIC_ICON}</span><h2>Nurse copilot</h2><span class="nc-case">${esc(p.name)}</span><button type="button" id="closeCopilot" class="nc-close">Close</button></div>
    <div class="nc-studio"><div class="nc-deck ${rec ? 'on' : ''}"><span class="nc-state">${state}</span><copilot-ribbon class="voice-ribbon" data-state="${rec ? 'recording' : busy ? 'transcribing' : 'idle'}"></copilot-ribbon>
      <button type="button" id="voiceMic" aria-pressed="${rec}" ${busy ? 'disabled' : ''}>${rec ? 'Stop recording' : 'Start recording'}</button></div>
    <div class="nc-compose"><div class="nc-prompts">${COPILOT_PROMPTS.map(t => `<button type="button" data-prompt="${esc(t)}" ${busy || rec ? 'disabled' : ''}>${esc(t)}</button>`).join('')}</div>
      <label for="voiceText">What did you observe?</label>
      <textarea id="voiceText" rows="3" maxlength="500" placeholder="Say or type the vital signs or findings, e.g. the blood pressure and how the patient feels" ${busy || rec ? 'disabled' : ''}>${esc(voice.typed || '')}</textarea>
      <div class="nc-row"><button type="button" id="voiceRead" ${busy || rec ? 'disabled' : ''}>Submit</button><small role="status">${status}</small></div></div></div>
    ${card}</section>`;
}
function voicePending(transcript, facts) {
  const vitalFacts = facts.filter(f => VITAL_FIELDS.includes(f.field) && f.status === 'present');
  const v = vitalsFromFacts(vitalFacts, {});
  const vitalItems = [];
  if (v.sbp !== null) vitalItems.push({kind: 'vital', keys: ['sbp', 'dbp'], label: VOICE_LABEL.blood_pressure, text: `${v.sbp}/${v.dbp} mmHg`, quote: v.quotes.sbp, keep: true});
  for (const [key, field, unit] of [['hr', 'heart_rate', '/min'], ['rr', 'respiratory_rate', '/min'], ['spo2', 'oxygen_saturation', '%'], ['temp', 'temperature', ' °C']])
    if (v[key] !== null) vitalItems.push({kind: 'vital', keys: key === 'spo2' && v.onO2 !== null ? ['spo2', 'onO2'] : [key], label: VOICE_LABEL[field], text: v[key] + unit + (key === 'spo2' && v.onO2 !== null ? (v.onO2 ? ' on oxygen' : ' on room air') : ''), quote: v.quotes[key], keep: true});
  const observations = facts.filter(f => !VITAL_FIELDS.includes(f.field) && ['present', 'absent'].includes(f.status) && f.source_text)
    .map(f => ({kind: 'obs', field: f.field, status: f.status, value: f.value ?? null, label: f.field.replace(/_/g, ' ').replace(/^\w/, c => c.toUpperCase()),
      text: f.status === 'absent' ? 'denies' : factLine(f) || 'present', quote: f.source_text, keep: true}));
  return {transcript, values: v, vitalItems, observations};
}
async function voiceRead(p, transcript) {
  transcript = String(transcript || '').trim();
  if (!transcript) return;
  voice = {state: 'working', step: 'Reading the facts from your words…', typed: transcript};
  draw();
  try {
    const res = await fetch('/extract', {method: 'POST', headers: {'Content-Type': 'application/json'}, signal: AbortSignal.timeout(90000), body: JSON.stringify({note_text: transcript})});
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw Error(typeof body.detail === 'string' ? body.detail : 'HTTP ' + res.status);
    voice = {state: 'pending', pending: voicePending(transcript, body.extraction?.facts || [])};
  } catch (e) { voice = {state: 'error', error: 'Could not read that: ' + (e?.message || e), typed: transcript}; }
  draw();
}
let voiceRec = null;
async function voiceMic(p) {
  if (voice.state === 'recording' && voiceRec) {
    const {recorder, mod, client} = voiceRec;
    voiceRec = null;
    voice = {state: 'working', step: 'Transcribing…'}; draw();
    try {
      const blob = await recorder.stop();
      if (!blob) throw new Error('Nothing was recorded. Try again or type.');
      const wav = await mod.convertToWav(blob, 20), id = crypto.randomUUID();
      const r = await client.transcribe(wav, {turn_id: id, request_id: id, language: 'en'});
      await voiceRead(p, r.text);
    } catch (e) { voice = {state: 'error', error: e.message}; draw(); }
    return;
  }
  try {
    const [mod, c] = await Promise.all([import('./voice-recorder.mjs'), import('./voice-client.mjs')]);
    const recorder = new mod.VoiceRecorder({maxSeconds: 20});
    voiceRec = {recorder, mod, client: c.voiceClient};
    voice = {state: 'recording'}; draw();
    await recorder.start({onLevel: ({level}) => { const r = root.querySelector('.nc-deck copilot-ribbon'); if (r) r.dataset.level = Math.min(1, level * 4); }, onLimit: () => void voiceMic(p), onFailure: e => { voiceRec = null; voice = {state: 'error', error: e.message}; draw(); }});
  } catch (e) { voiceRec = null; voice = {state: 'error', error: e.message}; draw(); }
}
function voiceConfirm(p) {
  if (voice.state !== 'pending') return;
  const pd = voice.pending, at = isoNow();
  const keepVitals = pd.vitalItems.filter(i => i.keep), keepObs = pd.observations.filter(i => i.keep);
  if (!keepVitals.length && !keepObs.length) { voice = {state: 'idle'}; draw(); return; }
  nstore = loadNursing();
  const rec = (nstore.patients[p.id] ||= {vitals: []});
  const pain = keepObs.find(o => o.field === 'chest_pain');
  if (keepVitals.length || pain) {
    const entry = {id: 'n' + Date.now().toString(36), source: 'nurse', via: 'voice', at, hour: hoursAt(p, at) ?? elapsedHours(p) ?? 0,
      rr: null, spo2: null, onO2: null, sbp: null, dbp: null, hr: null, temp: null, acvpu: null, chestPain: null, note: 'Voice: “' + pd.transcript + '”'};
    for (const it of keepVitals) for (const k of it.keys) entry[k] = pd.values[k];
    /* Chest pain said aloud: "no chest pain" is a denial; any other mention is recorded as new, so the red flag fires. */
    if (pain) entry.chestPain = pain.status === 'absent' ? 'none' : 'new';
    rec.vitals.push(entry);
  }
  (rec.observations ||= []).push(...keepObs.map(o => ({field: o.field, status: o.status, value: o.value, source_text: o.quote, at, via: 'voice'})));
  if (!saveNursing(nstore)) { voice = {state: 'error', error: 'Browser storage unavailable: nothing saved.'}; draw(); return; }
  voice = {state: 'idle'};
  const top = redFlags(p, nstore)[0];
  announce('Saved from voice. ' + news2Label(news2(latestVitals(p, nstore))) + (top?.level === 'call' ? '. ' + top.text : ''));
  draw();
}
function observationsPanel(p) {
  const obs = nurseObservations(nstore, p.id);
  if (!obs.length) return '';
  return `<section class="ledger nurse-obs"><h2>Nurse observations</h2><ul>${obs.slice().reverse().map(o => `<li><b>${esc(o.field.replace(/_/g, ' '))}</b> ${esc(o.status === 'absent' ? 'denies' : o.value || 'present')}<small>${esc(clock(o.at))} · ${o.via === 'voice' ? 'spoken' : 'entered'} · “${esc(o.source_text)}”</small></li>`).join('')}</ul></section>`;
}

function vitalsPanel(p) {
  const rows = allVitals(p, nstore).slice().reverse(), latest = rows[0], s = news2(latest);
  const due = nursingTasks(p, nstore).find(t => t.kind === 'vitals');
  const table = rows.length ? `<div class="table-scroll"><table class="vitals-table"><thead><tr><th scope="col">When</th><th scope="col">Resp.</th><th scope="col">SpO₂</th><th scope="col">Air/O₂</th><th scope="col">BP</th><th scope="col">Pulse</th><th scope="col">Temp</th><th scope="col">ACVPU</th><th scope="col">Chest pain</th><th scope="col">NEWS2</th></tr></thead><tbody>${rows.map(v => {
    const sc = news2(v);
    const when = v.source === 'note' ? `Arrival<small>Admission note${v.confirmed ? '' : ' · unconfirmed'}</small>` : `${esc(clock(v.at))}<small>${v.via === 'voice' ? 'Nurse · spoken' : 'Nurse entry'}${v.note ? ' · ' + esc(v.note) : ''}</small>`;
    return `<tr><th scope="row">${when}</th>${vitalCell(v, sc, 'rr', v.rr)}${vitalCell(v, sc, 'spo2', v.spo2 + '%')}${vitalCell(v, sc, 'onO2', v.onO2 ? 'Oxygen' : 'Air')}${vitalCell(v, sc, 'sbp', v.sbp + (v.dbp != null ? '/' + v.dbp : ''))}${vitalCell(v, sc, 'hr', v.hr)}${vitalCell(v, sc, 'temp', v.temp + '°')}${vitalCell(v, sc, 'acvpu', v.acvpu)}${painCell(v)}<td class="score ${sc.level}"><b>${esc(news2Label(sc))}</b></td></tr>`;
  }).join('')}</tbody></table></div>` : '<p>No vitals recorded yet, and none were read from the note.</p>';
  return `<section class="ledger vitals-panel"><div class="section-heading"><h2>Vital signs</h2>${vitalsOpen ? '' : '<button id="openVitals">Record vitals</button>'}</div>
    ${s ? `<p class="news2-now ${s.incomplete.length ? 'partial' : s.level}"><b>${esc(news2Label(s))}</b> ${s.incomplete.length ? esc(news2Missing(s)) : esc(NEWS2_LEVEL_TEXT[s.level]) + ' risk'}${due ? ` · next vitals ${esc(dueText(due))}` : ''}</p>` : ''}
    ${acvpuQuick(latest)}
    ${vitalsOpen ? vitalsForm() : ''}${table}
    <p class="legend"><span class="s1">1</span><span class="s2">2</span><span class="s3">3</span> NEWS2 points per value · <span class="missing">—</span> not recorded (never assumed normal)</p></section>`;
}
function careFacts(p) {
  const meds = factList(p, ['home_medication', 'medication']);
  const allergies = factList(p, ['allergies', 'allergy', 'drug_allergy']);
  const item = (label, f) => f ? `<details><summary>${esc(label)} <b>${esc(factLine(f) || 'Present')}</b></summary><p>“${esc(f.source_text)}”</p></details>`
    : `<div class="row-missing"><span>${esc(label)}</span><b>Not recorded</b></div>`;
  return `<section class="ledger care-facts"><h2>Medicines and allergies</h2>
    <h3>Home medicines</h3>${meds.length ? `<details class="meds"><summary>${meds.length} home medicine${meds.length === 1 ? '' : 's'} <b>Show</b></summary><ul>${meds.map(f => `<li title="${esc(f.source_text)}">${esc(factLine(f) || f.source_text)}</li>`).join('')}</ul></details>` : '<div class="row-missing"><span>Home medicines</span><b>Not recorded</b></div>'}
    <h3>Allergies</h3>${allergies.length ? allergies.map(f => item('Allergy', f)).join('') : '<div class="row-missing"><span>Allergies</span><b>Not extracted: check the chart</b></div>'}</section>`;
}
function labsBlock(p) {
  const labs = [['potassium', 'Potassium'], ['creatinine', 'Creatinine'], ['hemoglobin', 'Haemoglobin'], ['glucose', 'Glucose']];
  const item = (label, f) => f ? `<details><summary>${esc(label)} <b>${esc(factLine(f) || 'Present')}</b></summary><p>“${esc(f.source_text)}”</p></details>`
    : `<div class="row-missing"><span>${esc(label)}</span><b>Not recorded</b></div>`;
  return `<section class="ledger care-facts"><h2>Labs</h2>${labs.map(([field, label]) => item(label, factList(p, [field])[0])).join('')}</section>`;
}
function tropLine(p) {
  const t = troponinTrend(p);
  return `<section class="trop-line ${t.tone}"><span>Troponin</span><b>${esc(t.text)}</b><small>${esc(t.sub || '')}</small></section>`;
}

/* ---------------------------------------------------------------- SBAR */
function vitalsSentence(v) {
  if (!v) return 'No vitals recorded.';
  const s = news2(v), nr = 'not recorded';
  return `${v.source === 'note' ? 'Arrival (admission note)' : 'Nurse entry ' + clock(v.at)}: RR ${v.rr ?? nr}, SpO₂ ${v.spo2 != null ? v.spo2 + '%' : nr} on ${v.onO2 == null ? 'air/oxygen ' + nr : v.onO2 ? 'oxygen' : 'room air'}, BP ${v.sbp != null ? v.sbp + '/' + (v.dbp ?? '—') : nr}, pulse ${v.hr ?? nr}, temp ${v.temp != null ? v.temp + ' °C' : nr}, ACVPU ${v.acvpu ?? nr}, chest pain: ${painLabel(v) ? painLabel(v)[0].toLowerCase() + ' (' + painLabel(v)[1] + ')' : 'not asked'}. ${news2Label(s)}${s.incomplete.length ? ' (incomplete)' : ''}.`;
}
function handoffParts(p, rows) {
  const h = elapsedHours(p);
  const history = factList(p, ['ckd', 'diabetes', 'hypertension', 'dyslipidemia', 'peripheral_vascular_disease', 'prior_mi']).map(f => f.value || f.field.replace(/_/g, ' '));
  const meds = factList(p, ['home_medication', 'medication']).map(f => f.value).filter(Boolean);
  const allergies = factList(p, ['allergies', 'allergy', 'drug_allergy']).map(f => f.value).filter(Boolean);
  const symptoms = factList(p, ['dyspnea', 'diaphoresis', 'nausea']).map(f => f.field === 'dyspnea' ? 'short of breath' : f.field === 'diaphoresis' ? 'sweating' : 'nausea');
  const pain = (p.extraction?.facts || []).find(f => f.field === 'chest_pain');
  const ecg = ['ecg_st_elevation', 'ecg_t_wave_inversion', 'ecg_q_waves'].map(field => (p.extraction?.facts || []).find(f => f.field === field))
    .filter(Boolean).map(f => `${({ecg_st_elevation: 'ST elevation', ecg_t_wave_inversion: 'T-wave inversion', ecg_q_waves: 'Q waves'})[f.field]} ${f.status}`);
  const trop = rows.length ? 'Troponin ' + rows.map(o => o.value + ' ng/L (' + timing(o.takenAt) + ')').join(', ') + '.' : 'No timed troponin results.';
  const flags = redFlags(p, nstore).filter(f => f.level !== 'watch').map(f => f.text);
  return [
    ['Situation', [p.name, ageSexText(p), p.bed, p.reason, h !== null ? minutesLabel(h) + ' since arrival' : ''].filter(Boolean).join(' · ')],
    ['Background', [history.length ? history.join(' · ') : 'No history of kidney disease, diabetes or hypertension in the extracted findings',
      'Home medicines: ' + (meds.length ? meds.slice(0, 5).join(', ') + (meds.length > 5 ? ` and ${meds.length - 5} more` : '') : 'not recorded'),
      'Allergies: ' + (allergies.length ? allergies.join(', ') : 'not extracted, check the chart')].join('. ') + '.'],
    ['Assessment', [vitalsSentence(latestVitals(p, nstore)), symptoms.length ? 'Symptoms: ' + symptoms.join(', ') + '.' : '',
      pain ? (pain.status === 'absent' ? `Denies chest pain (admission note: “${pain.source_text}”).` : `Chest pain ${pain.status} on admission (“${pain.source_text}”).`) : 'Chest pain not documented on admission.', trop, ecg.length ? 'ECG: ' + ecg.join(', ') + '.' : 'ECG not documented.',
      flags.length ? 'Red flags: ' + flags.join('; ') + '.' : '', withdrawalNote(p)].filter(Boolean).join(' ')],
  ];
}
/* Numbered items the Dil draft may cite: chart facts, vitals sets, troponins, red flags, timing. */
function sbarItems(p, rows) {
  const h = elapsedHours(p), items = [];
  const add = (id, text) => { if (text) items.push({id, text: String(text).slice(0, 1000)}); };
  add('sit', handoffParts(p, rows)[0][1]);
  for (const f of (p.extraction?.facts || []).slice(0, 70))
    add('f-' + f.id, `${f.field.replace(/_/g, ' ')}: ${factLine(f) || '(no value)'} [${f.status}]${f.observed_time ? ' at ' + f.observed_time : ''}. Note: “${f.source_text}”`);
  allVitals(p, nstore).forEach((v, i) => add('v' + (i + 1), vitalsSentence(v)));
  rows.forEach((o, i) => add('t' + (i + 1), `Troponin ${o.value} ng/L collected ${timing(o.takenAt)}`));
  redFlags(p, nstore, h).forEach((f, i) => add('rf' + (i + 1), `${LEVEL_LABEL[f.level]}: ${f.text} (${f.trigger}; ${f.source})`));
  const rep = h === null ? null : repeatStatus(p, h);
  if (h !== null) add('time', `${minutesLabel(h)} since arrival; repeat troponin: ${rep.state}${rep.dueIn != null ? ' (' + (rep.dueIn < 0 ? 'overdue ' : 'due in ') + minutesLabel(rep.dueIn) + ')' : ''}`);
  if (bedsideText.trim()) add('bed', 'Nurse bedside assessment: ' + bedsideText.trim());
  return items;
}
const draftKey = p => JSON.stringify([p.revision, nurseEntries(nstore, p.id).length]);
async function draftSbar(p) {
  const key = draftKey(p), rows = troponinObservations(p);
  aiDraft = {key, busy: true};
  draw();
  try {
    const res = await fetch('/nursing/sbar', {method: 'POST', headers: {'Content-Type': 'application/json'}, signal: AbortSignal.timeout(90000),
      body: JSON.stringify({patient_name: p.name, items: sbarItems(p, rows), as_of: new Date(nowMs()).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'})})});
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw Error(body.detail || 'HTTP ' + res.status);
    if (aiDraft?.key !== key) return;
    aiDraft = {key, result: body};
  } catch (e) {
    if (aiDraft?.key === key) aiDraft = {key, error: String(e?.message || e)};
  }
  draw();
}
function aiBlock(p) {
  if (aiDraft && aiDraft.key !== draftKey(p)) aiDraft = null;   // chart or vitals changed: an old draft is never shown
  const head = `<div class="section-heading"><h3>Dil’s draft</h3><button id="draftSbar" ${aiDraft?.busy ? 'disabled' : ''}>${aiDraft?.result ? 'Draft again' : 'Draft with Dil'}</button></div>`;
  if (!aiDraft) return `<div class="ai-draft">${head}<p class="hint">Dil drafts an assessment summary and a request from the chart, the vitals and the red flags. Every line cites them; you edit before copying.</p></div>`;
  if (aiDraft.busy) return `<div class="ai-draft">${head}<p class="hint">Drafting from ${sbarItems(p, troponinObservations(p)).length} chart items…</p></div>`;
  if (aiDraft.error) return `<div class="ai-draft">${head}<p class="hint err">Dil could not draft: ${esc(aiDraft.error)}</p></div>`;
  const r = aiDraft.result, order = [];
  const num = id => { if (!order.includes(id)) order.push(id); return order.indexOf(id) + 1; };
  const lines = ls => ls.map(l => `<p>${esc(l.text)} ${l.cites.map(c => `<sup class="cite" title="${esc(l.cited_text[c] || '')}">${num(c)}</sup>`).join('')}</p>`).join('');
  const all = [...r.assessment, ...r.recommendation];
  return `<div class="ai-draft">${head}
    <div class="sbar-line"><h3>Assessment summary</h3><div>${r.assessment.length ? lines(r.assessment) : '<p class="hint">No line passed the citation check.</p>'}</div></div>
    <div class="sbar-line"><h3>Suggested request</h3><div>${r.recommendation.length ? lines(r.recommendation) + '<button id="useRequest" class="ghost">Use as my request</button>' : '<p class="hint">No line passed the citation check.</p>'}</div></div>
    ${confidenceRow(all.length, all.length + r.dropped.length, 'drafted lines passed the citation check', all.map(l => ({text: l.text, sources: Object.values(l.cited_text)})))}
    ${r.dropped.length ? `<details class="dropped"><summary>${r.dropped.length} drafted line${r.dropped.length === 1 ? '' : 's'} removed</summary>${r.dropped.map(d => `<p>${esc(d)}</p>`).join('')}</details>` : ''}</div>`;
}
function handoff(p, rows) {
  if (!p.confirmed) return '<section class="ledger"><h2>Chart confirmation pending</h2><p>The physician confirms the extracted chart before it is used to prepare a handoff.</p></section>';
  const [situation, ...remainingParts] = handoffParts(p, rows).map(([label, value]) =>
    `<div class="sbar-line"><h3>${label}</h3><p>${esc(value)}</p></div>`);
  return `<section class="ledger handoff"><div class="handoff-summary"><div class="section-heading"><h2>SBAR handoff</h2><small>Draft · revision ${esc(p.revision)}</small></div>
    ${situation}</div>${remainingParts.join('')}
    ${aiBlock(p)}
    <label for="bedside">Bedside assessment <small>(optional)</small></label><textarea id="bedside" rows="2" maxlength="1000" placeholder="Add what you observed at the bedside.">${esc(bedsideText)}</textarea>
    <label for="request">Recommendation / request</label><textarea id="request" rows="3" maxlength="1000" placeholder="What do you need the receiving clinician to review?">${esc(requestText)}</textarea>
    <div class="copy-row"><button id="copyHandoff" ${requestText.trim() ? '' : 'disabled'}>Copy handoff</button><small id="copyStatus" role="status">${esc(handoffNotice || 'Local draft for verbal handoff.')}</small></div></section>`;
}
function handoffText(p) {
  const rows = troponinObservations(p);
  const lines = handoffParts(p, rows).map(([label, text]) => label + ' — ' + text);
  const r = aiDraft?.key === draftKey(p) ? aiDraft.result : null;
  if (r?.assessment.length) lines.push('Assessment summary (drafted by Dil) — ' + r.assessment.map(l => l.text).join(' '));
  if (bedsideText.trim()) lines.push('Nurse bedside assessment — ' + bedsideText.trim());
  return ['SBAR draft · chart revision ' + p.revision, ...lines, 'Recommendation / request — ' + requestText.trim()].join('\n');
}

function nurse(p) {
  const rows = troponinObservations(p);
  const loaded = p.extraction || rows.length;
  const state = p.confirmed ? 'Confirmed chart' : loaded ? 'Unconfirmed extraction' : 'Chart not loaded';
  const h = elapsedHours(p);
  return `<div class="nurse-page"><a class="back" href="care.html?view=nurse">← My patients</a>
    <header class="nurse-head"><div class="eyebrow">Bedside record</div><h1>${esc(p.name)}</h1><p>${esc([p.bed, ageSexText(p), p.reason || 'Presenting concern unrecorded', h !== null ? minutesLabel(h) + ' since arrival' : ''].filter(Boolean).join(' · '))}</p><div class="chart-tag">${state} · Revision ${esc(p.revision)}</div></header>
    ${copilotPanel(p)}${flagBanner(p)}${dueStrip(p)}${vitalsPanel(p)}${observationsPanel(p)}
    <nav class="nurse-tabs" aria-label="Nursing view">${[['observations', 'Bedside'], ['handoff', 'Prepare handoff']].map(([key, name]) => `<button data-tab="${key}" aria-pressed="${key === nurseTab}">${name}</button>`).join('')}</nav>
    <div class="nurse-content">${nurseTab === 'handoff' ? handoff(p, rows) : loaded || p.confirmed ? tropLine(p) + careFacts(p)
      + `<details class="phys-detail"><summary>Physician detail <small>troponin table, ECG and labs</small></summary><div class="phys-grid">${observationSheet(p, rows)}${labsBlock(p)}</div></details>`
      : `<section class="ledger"><h2>Admission findings unavailable</h2><p>The chart for this encounter has not been pulled in this browser.</p><a class="pull" href="${pullHref(p)}">Pull chart in the physician workspace</a></section>`}</div></div>`;
}

/* Save a vitals set from the form. At least one value; values outside plausible ranges are refused. */
function saveVitals(p, form) {
  const data = new FormData(form), num = k => { const x = String(data.get(k) ?? '').trim(); return x === '' ? null : Number(x); };
  const entry = {id: 'n' + Date.now().toString(36), source: 'nurse', at: isoNow(),
    rr: num('rr'), spo2: num('spo2'), sbp: num('sbp'), dbp: num('dbp'), hr: num('hr'), temp: num('temp'),
    onO2: data.get('onO2') === 'o2' ? true : data.get('onO2') === 'air' ? false : null,
    acvpu: data.get('acvpu') || null, chestPain: data.get('chestPain') || null, note: String(data.get('note') || '').trim()};
  entry.hour = hoursAt(p, entry.at) ?? elapsedHours(p) ?? 0;
  const ranges = {rr: [0, 80], spo2: [50, 100], sbp: [40, 300], dbp: [20, 200], hr: [20, 250], temp: [30, 44]};
  const bad = Object.entries(ranges).filter(([k, [lo, hi]]) => entry[k] !== null && (!Number.isFinite(entry[k]) || entry[k] < lo || entry[k] > hi)).map(([k]) => k);
  if (bad.length) { vitalsError = 'Check: ' + bad.join(', ') + ' (outside a plausible range).'; draw(); return; }
  if (['rr', 'spo2', 'sbp', 'hr', 'temp', 'acvpu', 'chestPain', 'onO2'].every(k => entry[k] === null)) { vitalsError = 'Enter at least one value.'; draw(); return; }
  nstore = loadNursing();
  (nstore.patients[p.id] ||= {vitals: []}).vitals.push(entry);
  if (!saveNursing(nstore)) { vitalsError = 'Browser storage unavailable: vitals not saved.'; draw(); return; }
  vitalsOpen = false; vitalsError = ''; vitalsDraft = {};
  const top = redFlags(p, nstore)[0];
  announce('Vitals saved. ' + news2Label(news2(entry)) + (top?.level === 'call' ? '. ' + top.text : ''));
  draw();
}
