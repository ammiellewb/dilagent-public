'use strict';
/* Summary, MI assessment and Settings pages. Everything shown about a patient comes from the
   confirmed chart (p.input, p.extraction) and the model's response (p.prediction). */

function riskCard(p) { return temporalRiskCard(p); }

function snapshotFacts(p) {
  const x = p.input;
  if (!x) return [];
  const trop = troponinObservations(p), e = x.ecg, s = x.symptoms;
  const ecg = !e ? 'Not done' : [e.st_elevation && 'ST elevation', e.st_depression && 'ST depression', e.t_inverted && 'T-wave inversion', e.q_pathological && 'Pathological Q waves'].filter(Boolean).join(', ') || 'Done · none of the four model findings';
  const sx = [s.chest_discomfort && 'Chest discomfort', s.radiation && 'Radiating pain', s.sweating && 'Sweating', s.cough_or_fever && 'Cough or fever'].filter(Boolean).join(', ') || 'None of the four model symptoms';
  return [['Age · sex', (x.age ?? 'Unknown') + (x.age !== null ? ' y' : '') + ' · ' + (x.sex || 'unknown')], ['Troponin (ng/L)', trop.length ? trop.map(o => numberLabel(o.value)).join(' → ') : 'Not measured'],
    ['ECG', ecg], ['Symptoms', sx], ['Comorbidities', x.comorbidities.join(', ') || 'None of the 14 categories'], ['First respiratory rate', x.resp_rate_first === null ? 'Unknown' : x.resp_rate_first + ' /min']];
}
/* Summary: the estimate, why, what it rests on, and the one thing to do next. Nothing else. */
function renderSummary(p) {
  const list = modelAssessments(p), a = list.at(-1), before = list.at(-2), resp = p.prediction, state = riskStateText(p);
  const next = state ? `<div class="summary-next"><div><strong>${state[0]}</strong><p>${state[1]}</p></div><button class="button primary" data-go="${state[2]}">${state[3]}</button></div>` : '';
  if (!a) { $('#patientContent').innerHTML = `${flowBanner(p)}<div class="summary-page"><p class="summary-reason">${escapeHtml(p.reason)}</p>${next}</div>`; return; }
  const category = assessmentCategory(a), iv = a.interval, x = p.input, trop = troponinObservations(p, a.at);
  const drivers = groupedDrivers(resp), unknown = (resp?.imputed || []).map(f => FEATURE_LABELS[f] || f);
  const e = x.ecg, s = x.symptoms;
  const basis = [[x.age !== null && x.age + ' y', x.sex === 'M' ? 'male' : x.sex === 'F' ? 'female' : null].filter(Boolean).join(', '),
    trop.length ? 'troponin ' + trop.map(o => numberLabel(o.value)).join(' → ') + ' ng/L' : 'no troponin result',
    !e ? 'no ECG' : 'ECG: ' + ([e.st_elevation && 'ST elevation', e.st_depression && 'ST depression', e.t_inverted && 'T-wave inversion', e.q_pathological && 'Q waves'].filter(Boolean).join(', ') || 'no ST, T or Q changes'),
    [s.chest_discomfort ? 'chest pain' : 'no chest pain', s.sweating && 'sweating', s.radiation && 'radiating pain', s.cough_or_fever && 'cough or fever'].filter(Boolean).join(', '),
    x.comorbidities.concat(x.prior_ischemic_heart_disease ? ['prior heart disease'] : []).join(', ').toLowerCase()].filter(Boolean);
  $('#patientContent').innerHTML = `${flowBanner(p)}<div class="summary-page">
  <p class="summary-reason">${escapeHtml(p.reason)}</p>${next}
  <section class="panel summary-estimate ${state ? 'stale' : ''}"><div><p class="eyebrow">CHANCE OF HEART ATTACK (MI) AT PRESENTATION</p><div class="summary-number ${category}">${pct(a.probability)}${category !== 'unassessed' ? `<span class="badge ${category}">${likelihoodLabels[category]}</span>` : ''}</div>
  <p class="summary-compare"><strong>${timesAverage(a.probability, a.prevalence)}</strong> the average emergency patient (${pct(a.prevalence, 1)})${iv ? ` · likely range ${pct(iv.low)} to ${pct(iv.high)}` : ''}</p>
  ${before ? `<p class="summary-trend">${a.probability > before.probability ? '↑ Up' : a.probability < before.probability ? '↓ Down' : 'Unchanged'} from ${pct(before.probability)} once the ${hourLabel(a.at)} troponin came back.</p>` : ''}</div></section>
  <section class="panel"><div class="panel-head"><h2>Why</h2></div><div class="card-body">${driverRows(resp, drivers.slice(0, 4))}<p class="tool-hint">${driverMethod}</p>${unknown.length ? `<p class="time-alert">Not known, so a typical value was used: ${escapeHtml(unknown.join(', ').toLowerCase())}.</p>` : ''}</div></section>
  <section class="panel"><div class="panel-head"><h2>Based on</h2><button class="text-button" data-go="chart">Check against the note →</button></div><div class="card-body"><p class="summary-basis">${basis.map(b => escapeHtml(b)).join(' · ')}</p><p class="tool-hint">An estimate from the first 6 hours of information. It supports your assessment and does not replace it.</p></div></section>
  </div>`;
}
function driverRows(resp, rows) {
  const comparisons = rows.map(row => ({...row, comparison: driverComparison(resp.probability, row.log_odds, resp.linear_predictor)}));
  const maximum = Math.max(.001, ...comparisons.map(r => Math.abs(r.comparison?.points ?? 0)));
  return comparisons.map(({label, imputed, comparison}) => {
    const points = comparison?.points;
    const change = comparison ? (points > 0 ? '+' : '') + points.toFixed(1) + ' pp' : 'Unavailable';
    const reference = comparison ? 'Reference estimate ' + (comparison.reference * 100).toFixed(1) + '%' : '';
    return `<div class="driver numeric-driver"><span>${escapeHtml(label)}<small>${reference}${imputed?' · median used':''}</small></span>
      <div class="driver-bar" aria-hidden="true"><i class="${points>=0?'up':'down'}" style="width:${Math.abs(points||0)/maximum*100}%"></i></div>
      <b>${change}</b></div>`;
  }).join('');
}
const driverMethod = 'Each row compares the full estimate with the model estimate at that driver’s training mean, keeping all other inputs fixed. Differences are in percentage points (pp). Each comparison uses the full model, so the differences do not add up.';
function driversMarkup(p) {
  const resp = p.prediction, ready = resp?.model_status === 'ready' && latestModelAssessment(p);
  if (!ready) return '<section class="panel"><div class="panel-head"><div><h2>Why this estimate</h2><p>What moved the estimate, from the model itself</p></div></div><div class="card-body"><p class="tool-hint" style="margin-top:0">Available once the chart is confirmed and scored.</p></div></section>';
  const rows = groupedDrivers(resp), max = Math.max(...rows.map(r => Math.abs(r.log_odds)), .0001), shown = rows.filter(r => Math.abs(r.log_odds) >= max * .04).slice(0, 8);
  const imputed = (resp.imputed || []).map(f => FEATURE_LABELS[f] || f);
  return `<section class="panel"><div class="panel-head"><div><h2>Why this estimate</h2><p>Full model estimate · ${(resp.probability*100).toFixed(1)}%</p></div></div><div class="card-body">${driverRows(resp, shown)}<p class="tool-hint">${driverMethod} Troponin terms are compared together.</p>${imputed.length ? `<p class="time-alert">Not known, so the training median was used: ${escapeHtml(imputed.join(', '))}.</p>` : ''}${(resp.warnings || []).map(w => `<p class="time-alert">${escapeHtml(w)}</p>`).join('')}${scoreIsCurrent(p) ? '' : '<p class="time-alert">The chart has changed since this was scored.</p>'}</div></section>`;
}

function voiceHandoverMarkup(p) {
  const draft = p.voiceAssessment;
  let body = p.confirmed ? '<button type="button" class="button small" id="retryVoiceHandover">Prepare assessment</button>' :
    '<p>Confirm the admission chart to prepare the assessment.</p>';
  if (draft?.case_revision === p.revision) {
    const entries = new Map((draft.result?.passages ?? draft.passages ?? []).map(item => [item.id, item]));
    const facts = new Map(factsOf(p).map(fact => [fact.id, fact]));
    const items = draft.items ?? draft.result?.items ?? [];
    const diff = draft.result?.diff;
    const pending = draft.status === 'refreshing';
    const unavailable = ['error', 'cancelled', 'awaiting_review'].includes(draft.status);
    body = pending ? '<p role="status">Refreshing the assessment. Affected items are awaiting review.</p><button type="button" class="button small" id="cancelVoiceHandover">Cancel refresh</button>' :
      unavailable ? `<p role="status">${escapeHtml(draft.error ?? 'Affected items are awaiting review.')}</p><button type="button" class="button small" id="retryVoiceHandover">Retry assessment</button>` :
      '<p>Current draft for clinician review.</p>';
    if (draft.change?.reason) body += `<p><strong>Confirmed correction</strong> · ${escapeHtml(draft.change.reason)}</p>`;
    const labels = {observation: 'Confirmed chart', calculation: 'Calculated', interpretation: 'Interpretation'};
    body += items.map(item => {
      if (item.review_status === 'awaiting_review') {
        return `<div class="review-item"><h3>${escapeHtml(item.title)}</h3><p>Awaiting review</p></div>`;
      }
      const source = item.supporting_fact_ids.filter(id => facts.has(id))
        .map(id => `<li>${escapeHtml(facts.get(id).source_text)}</li>`).join('');
      const passages = item.supporting_passage_ids.map(id => entries.get(id)).filter(Boolean).map(ref =>
        `<details><summary>${escapeHtml(ref.title)}</summary><blockquote>${escapeHtml(ref.relevant_span?.text ?? ref.text)}</blockquote>${ref.relevant_span ? `<details><summary>Full passage</summary><blockquote>${escapeHtml(ref.text)}</blockquote></details>` : ''}${/^https:\/\//.test(ref.url) ? `<a href="${escapeHtml(ref.url)}" target="_blank" rel="noopener noreferrer">Open source</a>` : ''}</details>`).join('');
      return `<div class="review-item"><small>${labels[item.kind]}</small><h3>${escapeHtml(item.title)}</h3><p>${escapeHtml(item.text)}</p>${source ? `<details><summary>Supporting facts</summary><ul>${source}</ul></details>` : ''}${passages}</div>`;
    }).join('');
    if (!pending && diff?.changed_items.length) body += `<details><summary>Changes in this revision</summary><ul>${diff.changed_items.map(item => `<li>${escapeHtml(item.after?.title ?? item.before?.title)} · ${escapeHtml(item.why)}</li>`).join('')}</ul></details>`;
    if (!pending && diff?.unresolved_information.length) body += `<div class="review-item"><h3>Unresolved information</h3><ul>${diff.unresolved_information.map(message => `<li>${escapeHtml(message)}</li>`).join('')}</ul></div>`;
  }
  return `<section class="panel" id="voiceAssessment"><div class="panel-head"><h2>Clinical assessment</h2></div><div class="card-body">${body}</div></section>`;
}

function renderAssessment(p) {
  const reviewed = p.reviewedRevision === p.revision, a = latestModelAssessment(p), resp = workspaceModelStatus === 'ready' ? p.prediction : null, current = scoreIsCurrent(p), rejected = p.extraction?.rejected?.length || 0;
  const estimate = a && resp?.model?.kind === 'mock' ? `Illustrative prediction · ${pct(a.probability, 1)} from the development model.` : a && resp?.model_status === 'ready' ? `The model estimates a ${pct(a.probability, 1)} probability of MI at presentation${a.interval ? ` (${Math.round(a.interval.level * 100)}% interval ${pct(a.interval.low)} to ${pct(a.interval.high)})` : ''}, which is ${timesAverage(a.probability, a.prevalence)} the group average of ${pct(a.prevalence, 1)}.${current ? '' : ' The chart has changed since; confirm it to rescore.'}` : riskStateText(p)?.[1] ?? 'No estimate yet. Confirm the chart to score this patient.';
  $('#patientContent').innerHTML = `${flowBanner(p)}<div class="workspace-grid"><div class="stack">${!p.confirmed ? '<div class="warning-box">Chart confirmation needed. Review the extracted facts before completing your assessment. <button class="text-button" data-go="chart">Review chart →</button></div>' : ''}<section class="panel"><div class="panel-head"><div><h2>Assessment workspace</h2><p>Clinician review and unresolved information</p></div><span class="badge ${reviewed ? 'low' : 'neutral'}">${reviewed ? 'Reviewed' : 'Awaiting review'}</span></div><div class="card-body">
  <div class="review-item"><h3>Model estimate</h3><p>${escapeHtml(estimate)}</p>${resp?.model ? `<span class="pill">${escapeHtml(resp.model.name)} · ${resp.model.n_features} inputs · first ${resp.model.window_hours} h</span>` : ''}</div>
  <div class="review-item"><h3>Information to reconcile</h3><p>${p.extraction ? `${factsOf(p).length} facts were kept from the notes${rejected ? ` and ${rejected} drafted fact${rejected > 1 ? 's were' : ' was'} rejected by the quote check` : ''}. ${(resp?.imputed || []).length ? 'Inputs the model did not have: ' + escapeHtml(resp.imputed.map(f => FEATURE_LABELS[f] || f).join(', ')) + '.' : ''}` : 'The chart has not been pulled.'}</p><button class="text-button" data-go="chart" style="margin-top:10px">Inspect chart & sources →</button></div>
  <div class="review-item"><h3>Disagree with the estimate?</h3><p>Record your own assessment and the reason. It is kept beside the model’s output on the timeline and never overwrites it.</p><button class="button small" id="recordOwn" style="margin-top:10px">Record my assessment</button></div>
  <details style="margin-top:20px"><summary>How likelihood categories work</summary><div class="details-body">The estimate is this patient’s own probability. Low, Intermediate and High appear only once cut-offs are set on the Settings page, either as multiples of the group average or as fixed percentages. A low estimate does not establish a rule-out decision.</div></details></div>
  <div class="approval"><label><input type="checkbox" id="reviewCheck" ${reviewed ? 'checked' : ''} ${!p.confirmed ? 'disabled' : ''}><span>I have reviewed the chart, the estimate and its limitations. This records my review, not a diagnosis or an order.</span></label><div class="editor-actions" style="margin-top:0"><button class="button primary" id="reviewAssessment" ${!p.confirmed || reviewed ? 'disabled' : ''}>${reviewed ? 'Reviewed' : 'Mark workspace reviewed'}</button><button class="button" id="completeEncounter" ${!reviewed || !p.notes.length || p.completed ? 'disabled' : ''}>${p.completed ? 'Encounter saved ✓' : 'Save encounter'}</button></div><p class="muted" style="font-size:10px;margin-top:12px">A saved encounter requires a note and review of the current assessment. New information requires renewed review.</p></div></section></div><div class="stack">${riskCard(p)}${workflow(p)}</div></div>`;
  $('#recordOwn').onclick = () => { setTab('overtime'); renderOverTime(p); openTemporalEntry(p, 'assessment'); };
  mountGuidelines(p);
  if ($('#retryVoiceHandover')) $('#retryVoiceHandover').onclick = () => retryVoiceAssessment(p);
  if ($('#cancelVoiceHandover')) $('#cancelVoiceHandover').onclick = () => cancelVoiceAssessment(p);
  $('#reviewAssessment').onclick = () => {
    if (!$('#reviewCheck').checked) { toast('Confirm the review checkbox first.'); return; }
    if (!p.confirmed) return;
    const assessment = p.voiceAssessment;
    if (assessment?.case_revision === p.revision && assessment.status !== 'draft') {
      toast('Resolve the items awaiting assessment review first.');
      return;
    }
    if (assessment?.result?.case_revision === p.revision) {
      assessment.items = assessment.result.items.map(item => ({...item, review_status: 'clinician_reviewed'}));
      assessment.result = {...assessment.result, items: assessment.items};
    }
    p.reviewedRevision = p.revision; persist(); render(); toast('Workspace reviewed.');
  };
  $('#completeEncounter').onclick = () => { if (p.reviewedRevision !== p.revision || !p.notes.length) return; p.completed = true; persist(); render(); toast('Encounter saved to ' + p.name + '’s local record.'); };
}

/* ---- Settings ---- */
let settingsRef = null; // {health, baseline} fetched from the backend when the page opens
function renderSettings() {
  $('#breadcrumb').innerHTML = 'Workspace <span>/</span> Settings';
  const draft = {...settings};
  const paint = () => {
    const ref = settingsRef, prev = ref?.baseline?.prevalence ?? null, model = ref?.baseline?.model, health = ref?.health;
    $('#main').innerHTML = `<div class="page-heading"><div><p class="eyebrow">WORKSPACE SETTINGS</p><h1>Settings</h1><p>How the model’s probability is turned into a category, and what the workspace is connected to.</p></div></div>
    <div class="workspace-grid"><div class="stack"><section class="panel"><div class="panel-head"><div><h2>Likelihood categories</h2><p>Two cut-offs split the probability into Low, Intermediate and High</p></div><span class="badge ${cutoffs(prev) ? 'low' : 'neutral'}">${cutoffs(prev) ? 'In use' : 'Not set'}</span></div>${developmentMock ? `<div class="card-body"><p class="tool-hint">Fixed illustrative demo cut-offs</p>
      <div class="data-row"><span>Low risk</span><strong>Below ${settings.low}%</strong></div>
      <div class="data-row"><span>Medium risk</span><strong>${settings.low}% to under ${settings.high}%</strong></div>
      <div class="data-row"><span>High risk</span><strong>${settings.high}% and above</strong></div></div>` : `<form id="settingsForm" class="field-editor">
      <p class="muted" style="font-size:12px;margin:0">The model gives each patient their own probability of MI. It is not a ranking against other patients. The comparison with other patients is the group average: the share of emergency patients in the model’s training data who had an MI${prev ? ` (${pct(prev, 1)})` : ''}. Set cut-offs here to display categories.</p>
      <label class="check"><input type="radio" name="mode" value="relative" ${draft.mode === 'relative' ? 'checked' : ''}><span><strong>Relative to the group average</strong> · cut-offs are multiples (for example 2 = twice the average) and follow the model file if it is retrained</span></label>
      <label class="check"><input type="radio" name="mode" value="absolute" ${draft.mode === 'absolute' ? 'checked' : ''}><span><strong>Fixed probability</strong> · cut-offs are percentages</span></label>
      <div class="form-grid"><label>Low is below (${draft.mode === 'relative' ? '× average' : '%'})<input name="low" type="number" min="0" step="any" value="${draft.low ?? ''}" placeholder="not set"></label><label>High is at or above (${draft.mode === 'relative' ? '× average' : '%'})<input name="high" type="number" min="0" step="any" value="${draft.high ?? ''}" placeholder="not set"></label></div>
      <p class="input-readout" id="cutoffReadout"></p>
      <label>Agreed by (name or group, shown with the cut-offs)<input name="setBy" maxlength="80" value="${escapeHtml(draft.setBy || '')}" placeholder="e.g. ED clinical lead"></label>
      <div class="editor-actions"><button class="button primary">Save cut-offs</button><button type="button" class="button" id="clearCutoffs">Clear</button></div>
      ${settings.setAt ? `<p class="muted" style="font-size:11px">Last saved ${new Date(settings.setAt).toLocaleString()}${settings.setBy ? ' · ' + escapeHtml(settings.setBy) : ''}. Stored in this browser only.</p>` : ''}</form>`}</section>
    <section class="panel"><div class="panel-head"><div><h2>Preview on current patients</h2><p>How the cut-offs being edited would label each scored patient</p></div></div><div id="cutoffPreview"></div></section>
    ${(() => { const t = loadTroponinLimit(); return `<section class="panel"><div class="panel-head"><div><h2>Troponin assay limit</h2><p>99th-percentile upper reference limit, used by the nurse board</p></div><span class="badge ${t.value ? 'low' : 'neutral'}">${t.value ? 'In use' : 'Not set'}</span></div><form id="tropLimitForm" class="field-editor">
      <p class="muted" style="font-size:12px;margin:0">None ships with the app: the limit depends on the assay your lab uses. Until it is set, the nurse board never shows a troponin as reassuring (green). Rising results are amber either way.</p>
      <div class="form-grid"><label>Upper reference limit (ng/L)<input name="limit" type="number" min="0" step="any" value="${t.value ?? ''}" placeholder="not set"></label><label>Agreed by<input name="setBy" maxlength="80" value="${escapeHtml(t.setBy || '')}" placeholder="e.g. lab and ED lead"></label></div>
      <div class="editor-actions"><button class="button primary">Save limit</button><button type="button" class="button" id="clearTropLimit">Clear</button></div>
      ${t.setAt ? `<p class="muted" style="font-size:11px">Last saved ${new Date(t.setAt).toLocaleString()}${t.setBy ? ' · ' + escapeHtml(t.setBy) : ''}. Stored in this browser only.</p>` : ''}</form></section>`; })()}</div>
    <div class="stack"><section class="panel"><div class="panel-head"><div><h2>Reference group</h2><p>What “average” means here</p></div></div><div class="card-body">${ref === null ? '<p class="tool-hint" style="margin-top:0">Loading from the backend…</p>' : ref.error ? `<p class="time-alert">${escapeHtml(ref.error)}</p>` : model ? `<div class="data-row"><span>Group average (MI rate in training data)</span><strong>${pct(prev, 1)}</strong></div><div class="data-row"><span>Model</span><strong>${escapeHtml(model.name)}</strong></div><div class="data-row"><span>Model file</span><strong>${escapeHtml(model.source)}</strong></div>${Object.entries(model.training || {}).filter(([, v]) => typeof v !== 'object').map(([k, v]) => `<div class="data-row"><span>${escapeHtml(k.replace(/_/g, ' '))}</span><strong>${escapeHtml(typeof v === 'number' ? numberLabel(v) : v)}</strong></div>`).join('')}<p class="tool-hint">Cut-offs as percentiles (for example “higher than 95% of patients”) or averages for a subgroup need the distribution of model scores. The model file does not carry it; it would have to be exported from the training notebook as summary numbers.</p>` : '<p class="time-alert">The backend has no model file loaded, so the group average is unknown. Relative cut-offs cannot be applied until it is.</p>'}</div></section>
    <section class="panel"><div class="panel-head"><div><h2>Historical v6 validation</h2><p>High scores in the frozen six-hour model study</p></div></div><div class="card-body"><p style="font-size:13px;margin:0"><strong>Patients scoring 50% or above had an observed MI rate of 63%</strong> (n=236).</p><p class="tool-hint">Measured on out-of-fold predictions across the 12,000 training and validation encounters (637 with MI), not on the held-out test set. It describes scores of 50% and above only: it does not move with the cut-offs set on this page. It applies once the six-hour record is complete; before troponin is back the model reads too low.</p></div></section>
    <section class="panel"><div class="panel-head"><div><h2>Connections</h2><p>${escapeHtml(API)}</p></div></div><div class="card-body">${health ? [['Model', health.model_status === 'ready' ? 'Loaded' : 'No model file'], ['Cohere (extraction)', health.cohere_configured ? 'Key configured' : 'No key'], ['CCS retrieval', health.cohere_configured ? 'Cohere configured' : 'Cohere key needed'], ['Chart history', health.chart_source ? 'FHIR via ' + (health.chart_source === 'mcp' ? 'MCP server' : 'local store') : 'Not available in this backend']].map(([k, v]) => `<div class="data-row"><span>${k}</span><strong>${v}</strong></div>`).join('') : `<p class="tool-hint" style="margin-top:0">${ref?.error ? 'Not connected.' : 'Checking…'}</p>`}</div></section></div></div>`;
    const form = $('#settingsForm');
    const read = () => { const d = new FormData(form), n = k => d.get(k) === '' ? null : Number(d.get(k)); draft.low = n('low'); draft.high = n('high'); draft.setBy = d.get('setBy').trim(); };
    const preview = () => {
      const saved = settings; settings = draft; const c = cutoffs(prev);
      if (form) $('#cutoffReadout').textContent = c ? `Low below ${pct(c.low, 1)} · Intermediate ${pct(c.low, 1)} to ${pct(c.high, 1)} · High from ${pct(c.high, 1)}` : draft.low === null && draft.high === null ? 'No cut-offs: categories are hidden.' : draft.mode === 'relative' && !prev ? 'The group average is not available, so these multiples cannot be turned into probabilities yet.' : 'Enter two positive numbers with Low smaller than High' + (draft.mode === 'absolute' ? ', up to 100.' : '.');
      const scored = patients.map(p => [p, latestModelAssessment(p)]).filter(([, a]) => a);
      $('#cutoffPreview').innerHTML = scored.length ? `<div class="table-wrap"><table class="chart-table"><thead><tr><th>Patient</th><th>Estimate</th><th>× average</th><th>Category</th></tr></thead><tbody>${scored.map(([p, a]) => { const cat = categoryFor(a.probability, a.prevalence); return `<tr><td>${escapeHtml(p.name)}</td><td>${pct(a.probability, 1)}</td><td>${timesAverage(a.probability, a.prevalence) || '—'}</td><td>${cat ? `<span class="badge ${cat}">${likelihoodLabels[cat]}</span>` : '<span class="muted">not shown</span>'}</td></tr>`; }).join('')}</tbody></table></div>` : '<div class="card-body muted" style="font-size:12px">No patient has been scored yet.</div>';
      settings = saved;
    };
    if (!form) { preview(); return; }
    form.oninput = e => { if (e.target.name === 'mode') { read(); draft.mode = e.target.value; draft.low = draft.high = null; paint(); return; } read(); preview(); };
    form.onsubmit = e => { e.preventDefault(); read(); const saved = settings; settings = draft; const ok = cutoffs(prev) || (draft.low === null && draft.high === null) || (draft.mode === 'relative' && !prev && draft.low > 0 && draft.high > draft.low); settings = saved; if (!ok) { toast('Enter two positive cut-offs with Low smaller than High, or clear both.'); return; } settings = {...draft, setAt: new Date().toISOString()}; saveSettings(); toast('Cut-offs saved. Categories update everywhere.'); renderSettings(); };
    $('#clearCutoffs').onclick = () => { settings = defaultSettings(); saveSettings(); toast('Cut-offs cleared. Only probabilities are shown.'); renderSettings(); };
    $('#tropLimitForm').onsubmit = e => { e.preventDefault(); const d = new FormData(e.target), v = d.get('limit') === '' ? null : Number(d.get('limit')); if (v !== null && !(v > 0)) { toast('Enter a positive limit in ng/L, or clear it.'); return; } saveTroponinLimit(v, String(d.get('setBy') || '').trim()); toast(v ? `Troponin limit saved: ${v} ng/L.` : 'Troponin limit cleared.'); renderSettings(); };
    $('#clearTropLimit').onclick = () => { saveTroponinLimit(null); toast('Troponin limit cleared. No result is shown as reassuring.'); renderSettings(); };
    preview();
  };
  paint();
  if (settingsRef === null || settingsRef.error) {
    Promise.all([api('/health'), api('/predict', {})]).then(([health, baseline]) => { settingsRef = {health, baseline: baseline.model_status === 'ready' ? baseline : null}; }, e => { settingsRef = {error: e.message}; }).then(() => { if (view === 'settings') paint(); });
  }
}

