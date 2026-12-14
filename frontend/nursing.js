'use strict';
/* Nursing logic shared by the nurse view (care.js) and the physician roster (roster.js).
   Everything here is deterministic code: NEWS2, how often to re-check vitals, red flags and what's due next.
   No AI. Missing is never normal: an unrecorded NEWS2 parameter makes the score incomplete, it is not scored 0.

   Nurse-recorded vitals live in their own store (NURSING_KEY), never in the physician's clinical store, so they
   cannot change the chart or the model input. Loaded after case-data.js (uses troponinObservations, the demo
   clock, elapsedHours, minutesLabel and repeatStatus). */

const NURSING_KEY = 'dil-nursing-v1';

function loadNursing() {
  try {
    const raw = JSON.parse(localStorage.getItem(NURSING_KEY) || 'null');
    if (raw && raw.version === 1 && raw.patients && typeof raw.patients === 'object') return {escalations: [], ...raw};
  } catch {}
  return {version: 1, assignment: null, patients: {}, escalations: []};
}
function saveNursing(store) {
  try { localStorage.setItem(NURSING_KEY, JSON.stringify(store)); return true; } catch { return false; }
}
const nurseEntries = (store, id) => store.patients[id]?.vitals || [];
const nurseObservations = (store, id) => store.patients[id]?.observations || [];
const escalationsFor = (store, id) => (store.escalations || []).filter(e => e.patientId === id);

/* Assay 99th-percentile upper reference limit (ng/L). None ships with the app: the team enters it on the
   physician Settings page. Until it is set, no troponin result is ever shown as reassuring (green). */
const TROPONIN_LIMIT_KEY = 'dil-troponin-limit-v1';
function loadTroponinLimit() {
  try {
    const s = JSON.parse(localStorage.getItem(TROPONIN_LIMIT_KEY) || 'null');
    if (s && Number.isFinite(s.value) && s.value > 0) return s;
  } catch {}
  return {value: null, setBy: '', setAt: null};
}
function saveTroponinLimit(value, setBy = '') {
  const v = value === null || value === '' ? null : Number(value);
  try { localStorage.setItem(TROPONIN_LIMIT_KEY, JSON.stringify({value: Number.isFinite(v) && v > 0 ? v : null, setBy, setAt: new Date().toISOString()})); } catch {}
}

/* ---- vitals ---- */
const VITAL_PARAMS = [
  ['rr', 'Respiration rate', 'breaths/min'], ['spo2', 'SpO₂', '%'], ['onO2', 'Air or oxygen', ''],
  ['sbp', 'Systolic BP', 'mmHg'], ['hr', 'Pulse', 'beats/min'], ['acvpu', 'Consciousness', ''], ['temp', 'Temperature', '°C'],
];
const firstNumber = s => { const m = String(s ?? '').match(/-?\d+(?:\.\d+)?/); return m ? Number(m[0]) : null; };
const presentFact = (p, field) => (p.extraction?.facts || []).find(f => f.field === field && f.status === 'present');

/* Vital-sign facts (from a note or from the nurse's spoken words) into a vitals set. Values are the extractor's
   quote-checked values; nothing is inferred. */
function vitalsFromFacts(facts, base) {
  const v = {quotes: {}, rr: null, spo2: null, onO2: null, sbp: null, dbp: null, hr: null, temp: null, acvpu: null, chestPain: null, ...base};
  const find = field => facts.find(f => f.field === field && f.status === 'present');
  const bp = find('blood_pressure');
  if (bp) { const m = `${bp.value} ${bp.source_text}`.match(/(\d{2,3})\s*(?:\/|over)\s*(\d{2,3})/i); if (m) { v.sbp = +m[1]; v.dbp = +m[2]; v.quotes.sbp = bp.source_text; } }
  for (const [key, field] of [['hr', 'heart_rate'], ['rr', 'respiratory_rate'], ['spo2', 'oxygen_saturation'], ['temp', 'temperature']]) {
    const f = find(field);
    if (f && firstNumber(f.value) !== null) { v[key] = firstNumber(f.value); v.quotes[key] = f.source_text; }
  }
  const sat = find('oxygen_saturation');
  if (sat) {
    const q = `${sat.value} ${sat.source_text}`;
    if (/room air|\bRA\b/i.test(q)) { v.onO2 = false; v.quotes.onO2 = sat.source_text; }
    else if (/\d+\s*L\b|oxygen|O2 via|nasal cannula|mask/i.test(q)) { v.onO2 = true; v.quotes.onO2 = sat.source_text; }
  }
  return v;
}
const VITAL_FIELDS = ['blood_pressure', 'heart_rate', 'respiratory_rate', 'oxygen_saturation', 'temperature'];

/* The admission vitals from the extracted note facts, with the quote each came from. A consciousness level the
   nurse tapped later (store addendum) is merged in and attributed to the nurse. */
function admissionVitals(p, store = null) {
  const facts = p.extraction?.facts;
  if (!facts?.length) return null;
  const v = vitalsFromFacts(facts, {id: 'admission', at: p.arrivedAt || null, hour: 0, source: 'note', confirmed: !!p.confirmed});
  const pain = facts.find(f => f.field === 'chest_pain');
  if (pain?.status === 'absent') { v.chestPain = 'none'; v.quotes.chestPain = pain.source_text; }
  else if (pain?.status === 'present') { v.chestPain = 'present'; v.quotes.chestPain = pain.source_text; }
  const add = store?.patients?.[p.id]?.admissionAddenda;
  if (add?.acvpu) { v.acvpu = add.acvpu; v.acvpuAt = add.at; }
  return v;
}
/* Admission set plus nurse entries, oldest first. */
function allVitals(p, store) {
  const adm = admissionVitals(p, store);
  return [...(adm ? [adm] : []), ...nurseEntries(store, p.id)].sort((a, b) => (a.hour ?? 0) - (b.hour ?? 0));
}
const latestVitals = (p, store) => allVitals(p, store).at(-1) || null;

/* ---- NEWS2 (Royal College of Physicians, 2017; SpO2 scale 1) ---- */
const band = (x, rows) => { for (const [max, score] of rows) if (x <= max) return score; return rows.at(-1)[1]; };
const NEWS2_SCORE = {
  rr: x => band(x, [[8, 3], [11, 1], [20, 0], [24, 2], [Infinity, 3]]),
  spo2: x => band(x, [[91, 3], [93, 2], [95, 1], [Infinity, 0]]),
  onO2: x => x ? 2 : 0,
  sbp: x => band(x, [[90, 3], [100, 2], [110, 1], [219, 0], [Infinity, 3]]),
  hr: x => band(x, [[40, 3], [50, 1], [90, 0], [110, 1], [130, 2], [Infinity, 3]]),
  acvpu: x => x === 'A' ? 0 : 3,
  temp: x => band(x, [[35.0, 3], [36.0, 1], [38.0, 0], [39.0, 1], [Infinity, 2]]),
};
function news2(v) {
  if (!v) return null;
  const parts = {}, incomplete = [];
  for (const [key, label] of VITAL_PARAMS) {
    const x = v[key];
    if (x === null || x === undefined || x === '' || (typeof x === 'number' && !Number.isFinite(x))) { parts[key] = null; incomplete.push(label); }
    else parts[key] = NEWS2_SCORE[key](x);
  }
  const known = Object.values(parts).filter(s => s !== null);
  const total = known.reduce((a, b) => a + b, 0);
  const anySingle3 = known.some(s => s === 3);
  const level = total >= 7 ? 'high' : total >= 5 ? 'medium' : anySingle3 ? 'low-medium' : total >= 1 ? 'low' : 'zero';
  return {total, parts, incomplete, anySingle3, level};
}
const NEWS2_LEVEL_TEXT = {high: 'High', medium: 'Medium', 'low-medium': 'Low–medium', low: 'Low', zero: 'Low'};
/* Plain wording: the total of what was recorded, and what was not. Never a "≥" the reader has to decode. */
const news2Label = s => !s ? 'NEWS2 —' : `NEWS2 ${s.total}${s.incomplete.length ? ' so far' : ''}`;
const news2Missing = s => s?.incomplete.length ? s.incomplete.map(x => x.toLowerCase()).join(', ') + ' not recorded' : '';

/* Chest pain words: absent is "Denies", with where that came from. Never "None". */
function painLabel(v) {
  const where = v.source === 'note' ? 'admission note' : v.at ? 'asked ' + clock(v.at) : 'nurse entry';
  return {none: ['Denies', where], present: ['Present', where], unchanged: ['Unchanged', where], new: ['New', where], worse: ['Worse', where]}[v.chestPain] || null;
}

/* Troponin for the board: value and direction. Amber when rising. Green only when a limit has been set by the
   team and every visible result is below it and not rising. */
function troponinTrend(p, h = elapsedHours(p)) {
  const vis = h === null ? [] : visibleTroponins(p, h), r = h === null ? {state: 'unknown'} : repeatStatus(p, h);
  const limit = loadTroponinLimit().value;
  const repeat = r.state === 'due' ? `repeat due in ${minutesLabel(r.dueIn)}` : r.state === 'overdue' ? `repeat overdue ${minutesLabel(-r.dueIn)}`
    : r.state === 'missed' ? 'not repeated in 6 h' : '';
  if (!vis.length) return {text: r.state === 'none' ? 'Not measured' : 'No result yet', tone: r.state === 'overdue' && !r.estimate ? 'red' : '', sub: repeat + (r.estimate ? ' (est.)' : '')};
  if (vis.length === 1) return {text: `${vis[0].value} ng/L`, tone: r.state === 'overdue' || r.state === 'missed' ? 'red' : '', sub: repeat || 'one result'};
  const first = vis[0].value, last = vis.at(-1).value, diff = last - first;
  const below = limit !== null && vis.every(o => o.value < limit);
  return {text: diff > 0 ? `${last} ↑ from ${first}` : diff < 0 ? `${last} ↓ from ${first}` : `${first} → ${last}`,
    tone: diff > 0 ? 'amber' : below ? 'green' : '', sub: below && diff <= 0 ? `ng/L · below the set limit (${limit})` : 'ng/L'};
}

/* How often to re-check vitals, from the NEWS2 response chart. ED cap: at least every 4 h. */
function vitalsDue(score, lastHour) {
  if (!score) return {continuous: false, interval: 0, dueAt: 0};
  if (score.level === 'high') return {continuous: true, interval: 0, dueAt: lastHour};
  const interval = score.level === 'medium' || score.level === 'low-medium' ? 1 : 4;
  return {continuous: false, interval, dueAt: (lastHour ?? 0) + interval};
}

/* ---- red flags ---- */
const clock = iso => { const t = Date.parse(iso || ''); return Number.isFinite(t) ? new Date(t).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'}) : ''; };
function vitalsSource(v, key) {
  if (v.source === 'nurse') return `Nurse entry${v.at ? ' · ' + clock(v.at) : ''}`;
  if (key === 'acvpu' && v.acvpuAt) return `Nurse · ${clock(v.acvpuAt)}`;
  const q = v.quotes?.[key];
  return `Admission note${v.confirmed ? '' : ' (unconfirmed)'}${q ? ' · “' + q + '”' : ''}`;
}
const LEVEL_ORDER = {call: 0, urgent: 1, watch: 2};

function redFlags(p, store, h = elapsedHours(p)) {
  const flags = [], v = latestVitals(p, store), s = news2(v);
  const add = (level, text, trigger, source) => flags.push({level, text, trigger, source});
  if (v && s) {
    if (s.total >= 7) add('call', 'NEWS2 7 or more: call the physician now', `${news2Label(s)}`, vitalsSource(v));
    if (v.chestPain === 'new') add('call', 'New chest pain: call the physician now and get an ECG', 'Chest pain: new', vitalsSource(v, 'chestPain'));
    if (v.chestPain === 'worse') add('call', 'Chest pain is worse: call the physician now and get an ECG', 'Chest pain: worse', vitalsSource(v, 'chestPain'));
    if (v.spo2 !== null && v.spo2 <= 91) add('call', 'Low oxygen saturation: call the physician now', `SpO₂ ${v.spo2}%`, vitalsSource(v, 'spo2'));
    if (v.sbp !== null && v.sbp <= 90) add('call', 'Low blood pressure: call the physician now', `Systolic ${v.sbp} mmHg`, vitalsSource(v, 'sbp'));
    if (s.total >= 5 && s.total < 7) add('urgent', 'NEWS2 5–6: urgent review by the physician', news2Label(s), vitalsSource(v));
    const single = Object.entries(s.parts).filter(([k, x]) => x === 3 && k !== 'spo2' && !(k === 'sbp' && v.sbp <= 90));
    if (single.length && s.total < 5) {
      const names = single.map(([k]) => VITAL_PARAMS.find(r => r[0] === k)[1]).join(', ');
      add('urgent', 'A single vital sign scores 3: urgent review', names, vitalsSource(v));
    }
    if (s.incomplete.length) add('watch', `NEWS2 is ${s.total} so far`, news2Missing(s), vitalsSource(v));
  }
  const st = presentFact(p, 'ecg_st_elevation');
  if (st) add('call', 'ST elevation on the ECG: call the physician now', 'ECG: ST elevation present', `Chart${p.confirmed ? '' : ' (unconfirmed)'} · “${st.source_text}”`);
  if (h !== null) {
    const r = repeatStatus(p, h);
    if (r.state === 'overdue') {
      if (r.estimate) add('watch', 'Repeat troponin may be due: chart not pulled yet', `Estimated from arrival · ${minutesLabel(-r.dueIn)} past 3 h`, '0/3 h troponin pathway');
      else add('urgent', 'Repeat troponin is overdue', `Overdue ${minutesLabel(-r.dueIn)}`, '0/3 h troponin pathway');
    }
    const trop = visibleTroponins(p, h);
    if (trop.length >= 2 && trop.at(-1).value > trop[0].value) {
      const unseen = p.seen && !p.seen.tropIds?.includes(trop.at(-1).id);
      add(unseen ? 'urgent' : 'watch', unseen ? 'Troponin is rising and the physician has not opened the new result' : 'Troponin is rising',
        trop.map(o => o.value).join(' → ') + ' ng/L', 'Chart · troponin results');
    }
    if (h >= WINDOW_HOURS - 1 && h < WINDOW_HOURS) add('watch', 'The 6-hour window closes soon', `${minutesLabel(WINDOW_HOURS - h)} left`, 'Time since arrival');
  }
  return flags.sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
}

/* ---- what's due next ---- */
function nursingTasks(p, store, h = elapsedHours(p)) {
  const tasks = [], v = latestVitals(p, store), s = news2(v);
  if (h === null) return tasks;
  if (!v) tasks.push({kind: 'vitals', label: 'Record a first set of vitals', dueIn: 0});
  else {
    const due = vitalsDue(s, v.hour ?? 0);
    if (due.continuous) tasks.push({kind: 'vitals', label: 'Continuous monitoring (NEWS2 7+)', dueIn: 0, continuous: true});
    else tasks.push({kind: 'vitals', label: `Vitals every ${due.interval} h (${NEWS2_LEVEL_TEXT[s.level].toLowerCase()} NEWS2)`, dueIn: due.dueAt - h});
    if (s.incomplete.length) tasks.push({kind: 'news2', label: 'Complete NEWS2: record ' + s.incomplete.join(', ').toLowerCase(), dueIn: 0});
  }
  const r = repeatStatus(p, h);
  if (r.state === 'due' || r.state === 'overdue') tasks.push({kind: 'troponin', label: 'Repeat troponin' + (r.estimate ? ' (estimated time)' : ''), dueIn: r.dueIn});
  if (h < WINDOW_HOURS) tasks.push({kind: 'window', label: '6-hour window closes', dueIn: WINDOW_HOURS - h});
  return tasks.sort((a, b) => a.dueIn - b.dueIn);
}
const dueText = t => t.continuous ? 'now' : t.dueIn <= -1 / 60 ? `overdue ${minutesLabel(-t.dueIn)}` : t.dueIn < 1 / 60 ? 'due now' : `in ${minutesLabel(t.dueIn)}`;

/* ---- physician roster flag: only when a nurse has recorded vitals or escalated ---- */
function nursingSummary(p, store = loadNursing()) {
  const entries = nurseEntries(store, p.id), esc = escalationsFor(store, p.id).filter(e => !p.escalationsSeen?.includes(e.id)).at(-1);
  if (esc) return {level: 'call', escalation: esc, flag: {level: 'call', text: esc.flagText, trigger: esc.trigger},
    text: `Escalated by nurse ${clock(esc.at)} · ${esc.flagText.replace(/:.*$/, '')}`};
  if (!entries.length) return null;
  const v = entries.slice().sort((a, b) => (a.hour ?? 0) - (b.hour ?? 0)).at(-1), s = news2(v);
  const top = redFlags(p, store)[0];
  const bits = [news2Label(s)];
  if (v.spo2 !== null && v.spo2 <= 93) bits.push(`SpO₂ ${v.spo2}%`);
  if (v.chestPain === 'new' || v.chestPain === 'worse') bits.push(`chest pain ${v.chestPain}`);
  bits.push(clock(v.at));
  return {level: top?.level || null, text: 'Nurse · ' + bits.filter(Boolean).join(' · '), flag: top || null};
}

