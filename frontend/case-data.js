'use strict';
// Hold the other inputs fixed and set this centered logistic-model term to zero.
function driverComparison(probability, contribution, logit) {
  if (!Number.isFinite(probability) || !Number.isFinite(contribution)) return null;
  if (!Number.isFinite(logit)) {
    if (probability <= 0 || probability >= 1) return null;
    logit = Math.log(probability / (1 - probability));
  }
  const full = 1 / (1 + Math.exp(-logit));
  const reference = 1 / (1 + Math.exp(contribution - logit));
  return {reference, points: 100 * (full - reference)};
}
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function clinicalStorageKey(selection) {
  return selection === 'mock' ? 'six-hour-development-mock-v1' : 'six-hour-clinical-v1';
}

function troponinObservations(p, at = 6) {
  return (p.temporal?.observations || []).filter(o => !o.retraction && /troponin/i.test(o.test) && Number.isFinite(o.value) &&
    o.value >= 0 && (o.unit ?? '').replace(/\s/g, '').toLowerCase() === 'ng/l' &&
    Number.isFinite(o.takenAt) && Number.isFinite(o.availableAt) &&
    o.takenAt >= 0 && o.availableAt >= o.takenAt && o.availableAt <= Math.min(at, 6))
    .sort((a, b) => a.takenAt - b.takenAt);
}

/* ---- Timing shared by the physician roster and the care views ---- */
const WINDOW_HOURS = 6, REPEAT_AFTER_HOURS = 3;

/* Demo clock: real time plus an offset the "+30 min" button adds to. Reset demo sets it to 0. */
const clockKey = 'better-clock-offset-v1';
let clockOffsetMs = 0;
try { clockOffsetMs = Number(localStorage.getItem(clockKey)) || 0; } catch {}
const nowMs = () => Date.now() + clockOffsetMs;
function setClockOffset(ms) { clockOffsetMs = ms; try { localStorage.setItem(clockKey, String(ms)); } catch {} }

function elapsedHours(p) {
  const t = Date.parse(p.arrivedAt || '');
  return Number.isFinite(t) ? Math.max(0, (nowMs() - t) / 3.6e6) : null;
}
function minutesLabel(hours) {
  const m = Math.max(0, Math.round(Math.abs(hours) * 60));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}

/* What the care team could see at h hours after arrival. */
const visibleTroponins = (p, h) => troponinObservations(p, h ?? WINDOW_HOURS);
const allTroponins = p => troponinObservations(p, Infinity);

/* Repeat troponin: 3 h after the first result (0/3 h pathway). Before the chart is pulled,
   the first sample is assumed to be at arrival and the time is marked as an estimate. */
function repeatStatus(p, h) {
  if (h === null) return {state: 'unknown'};
  const vis = visibleTroponins(p, h), all = allTroponins(p);
  if (vis.length >= 2) return {state: 'done', values: vis.map(o => o.value)};
  if (all.filter(o => Number.isFinite(o.takenAt) && o.takenAt <= h).length >= 2) return {state: 'processing'};
  if (p.extraction && !all.length) return {state: 'none'};
  const first = vis[0] || all[0];
  const dueAt = (first ? (first.takenAt ?? first.availableAt ?? 0) : 0) + REPEAT_AFTER_HOURS;
  if (h >= WINDOW_HOURS) return {state: 'missed'};
  return {state: h < dueAt ? 'due' : 'overdue', dueIn: dueAt - h, estimate: !p.extraction};
}


/* Care status labels: [id, label, tone]. The roster sets them; the care views show them. */
const CARE_STATUSES = [
  ['workup', 'In assessment', 'neutral'], ['pending', 'Pending results', 'amber'],
  ['monitoring', 'Monitoring', 'blue'], ['stable', 'Stable', 'green'],
  ['review', 'In review', 'blue'],
  ['admit', 'Admitted', 'blue'], ['discharge', 'Ready for discharge', 'green'],
  ['discharged', 'Discharged', 'neutral'],
];
const isOnActiveRoster = p => p.careStatus?.id !== 'discharged' && (elapsedHours(p) ?? 0) < WINDOW_HOURS;
const currentStatusId = id => ({consult: 'review', cathlab: 'monitoring'}[id] || id);
const careStatusInfo = id => CARE_STATUSES.find(s => s[0] === currentStatusId(id)) || CARE_STATUSES[0];

/* Role switcher "Physician | Nurse | Patient": plain same-tab links, so the back button works and the same
   patient stays open. With no patient open, Physician goes to the roster, Nurse to the board, Patient is off. */
function roleLinks(caseId, active) {
  const id = caseId ? encodeURIComponent(caseId) : '';
  const links = [
    ['physician', 'Physician', id ? `index.html?view=physician&case=${id}` : 'index.html?view=physician'],
    ['nurse', 'Nurse', id ? `care.html?view=nurse&case=${id}` : 'care.html?view=nurse'],
    ['patient', 'Patient', id ? `care.html?view=patient&case=${id}` : null],
  ];
  return `<nav class="role-switch" aria-label="Workspace">${links.map(([key, label, href]) => key === active
    ? `<span class="role on" aria-current="page">${label}</span>`
    : href ? `<a class="role" href="${href}">${label}</a>` : `<span class="role off" aria-disabled="true" title="Open a patient first">${label}</span>`).join('')}</nav>`;
}

const FEATURE_LABELS = {age: 'Age', male: 'Male sex', cm_count: 'Number of comorbidities', cm_ckd: 'Chronic kidney disease', cm_heart_failure: 'Heart failure',
  hx_ischemic_heart_disease: 'Prior ischemic heart disease', trop_measured: 'Troponin measured', trop_repeated: 'Troponin repeated', trop_log_max: 'Peak troponin',
  trop_abs_log_change: 'Troponin change', ecg_done: 'ECG done', ecg_st_elevation: 'ST elevation', ecg_st_depression: 'ST depression', ecg_t_inverted: 'T-wave inversion',
  ecg_q_pathological: 'Pathological Q waves', sx_chest_discomfort: 'Chest discomfort', sx_radiation: 'Radiating pain', sx_sweating: 'Sweating',
  sx_cough_fever: 'Cough or fever', resp_rate_first: 'First respiratory rate'};
