'use strict';
/* Backend client and category settings. Serve the workspace from the same origin as its API. */
const API = location.protocol.startsWith('http') ? location.origin : 'http://localhost:8000';

async function api(path, body) {
  let r;
  try {
    r = await fetch(API + path, body === undefined ? {} : {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
  } catch {
    throw new Error('Backend not reachable at ' + API);
  }
  if (!r.ok) {
    let detail = r.statusText;
    try { const j = await r.json(); detail = typeof j.detail === 'string' ? j.detail : j.detail?.message || JSON.stringify(j.detail); } catch {}
    throw new Error(detail || 'HTTP ' + r.status);
  }
  const result = await r.json();
  if (path === '/predict' && result.model && window.modelHealth?.model_version !== result.model.version) {
    location.reload();
    throw new Error('The active model changed. Reloading the workspace.');
  }
  return result;
}

/* The 14 comorbidity categories the model was trained on (backend/schemas.py, comorbidities.csv). */
const COMORBIDITIES = ['AIDS/HIV', 'Cerebrovascular disease', 'Chronic kidney disease', 'Chronic pulmonary disease, including COPD',
  'Congestive heart failure', 'Dementia', 'Diabetes', 'Hemiplegia or paraplegia', 'Malignancy', 'Mild liver disease',
  'Moderate or severe liver disease', 'Peptic ulcer disease', 'Peripheral vascular disease', 'Rheumatic/connective-tissue disease'];

/* ---- Category settings -------------------------------------------------------------
   The model returns a probability. A Low / Intermediate / High label needs two cut-offs,
   and none ship with the app: they are set on the Settings page and stored in this browser.
   mode 'relative': cut-offs are multiples of the group average (the MI rate in the model's
   training data), so they follow the model file. mode 'absolute': cut-offs are probabilities in %. */
const settingsKey = 'better-settings-v1';
const defaultSettings = () => ({mode:'relative', low:null, high:null, setBy:'', setAt:null});
const demoCategorySettings = Object.freeze({mode:'absolute', low:5, high:20, setBy:'Illustrative demo', setAt:null});
let settings = defaultSettings();
function loadCategorySettings(useDemoModel) {
  if (useDemoModel) {
    settings = demoCategorySettings;
    return;
  }
  settings = defaultSettings();
  try {
    const saved = JSON.parse(localStorage.getItem(settingsKey));
    if (saved && ['relative', 'absolute'].includes(saved.mode)) settings = {...settings, ...saved};
  } catch { /* Use defaults when browser storage is unavailable. */ }
}
function saveSettings() { try { localStorage.setItem(settingsKey, JSON.stringify(settings)); } catch {} }

/* Cut-offs as probabilities (0-1), or null when not set or not usable. */
function cutoffs(prevalence) {
  const {mode, low, high} = settings;
  if (!(low > 0) || !(high > 0) || !(low < high)) return null;
  if (mode === 'absolute') return high <= 100 ? {low: low / 100, high: high / 100} : null;
  if (!(prevalence > 0)) return null;
  return {low: Math.min(1, low * prevalence), high: Math.min(1, high * prevalence)};
}
function categoryFor(probability, prevalence) {
  const c = cutoffs(prevalence);
  if (probability === null || probability === undefined || !c) return null;
  return probability < c.low ? 'low' : probability >= c.high ? 'high' : 'intermediate';
}
const pct = (x, digits = 0) => x === null || x === undefined ? '—' : (x * 100).toFixed(digits) + '%';
/* "11.6× the group average": the probability against the MI rate in the training data. */
function timesAverage(probability, prevalence) {
  if (!(probability >= 0) || !(prevalence > 0)) return null;
  const r = probability / prevalence;
  return (r >= 10 ? r.toFixed(0) : r.toFixed(1)) + '×';
}
