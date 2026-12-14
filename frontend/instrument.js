'use strict';
const surfaces = [['summary','Risk'], ['overtime','Evidence'], ['assessment','Review'], ['chart','Chart'], ['encounter','Notes'], ['history','History']];
const micIcon = '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><rect x="7.5" y="2" width="5" height="10" rx="2.5"/><path d="M4.5 9a5.5 5.5 0 0 0 11 0M10 14.5V18M7 18h6"/></svg>';
const viewPaths = {
  summary:'M2 11h4l2-6 4 12 2-7h4',
  overtime:'M3 3v14h15 M6 12l4-4 3 2 4-5',
  assessment:'M5 4h11v13H5z M8 4V2h5v2 M7.5 10l2 2 4-5',
  chart:'M3 5h5l2 2h7v10H3z',
  encounter:'M4 3h12v14H4z M7 7h6 M7 10h6 M7 13h4',
  history:'M3 8a7 7 0 1 1 .5 6 M2 4v5h5 M10 6v5l3 1',
};
function viewIcon(id) {
  return `<svg aria-hidden="true" viewBox="0 0 20 20"><path d="${viewPaths[id]}"/></svg>`;
}
function renderInstrument(p) {
  const tabs = surfaces.map(([id,label]) => `<button class="tab ${activeTab===id?'active':''}" aria-current="${activeTab===id?'page':'false'}" data-tab="${id}">${viewIcon(id)}<span>${label}</span>${activeTab===id?'<i class="nav-active" aria-hidden="true"></i>':''}</button>`).join('');
  const demographics = p.input ? [p.input.age != null ? p.input.age + ' years' : '', {M:'Male',F:'Female'}[p.input.sex]].filter(Boolean) : [];
  const options = patients.map(item=>`<option value="${escapeHtml(item.id)}" ${item===p?'selected':''}>${escapeHtml(item.name)}</option>`).join('');
  $('#main').innerHTML = `<aside class="workspace-rail"><div class="rail-brand" role="img" aria-label="Dil-agent"><img class="dil-heart" src="dil-heart.svg" width="32" height="32" alt=""><strong>Dil-agent</strong></div>
  <nav class="tabs" aria-label="Case views">${tabs}</nav><button class="rail-tools" id="caseList"><span aria-hidden="true">☷</span> My patients</button></aside>
  <div class="case-desk"><header class="desk-bar"><div class="view-switch"><details><summary aria-label="Choose workspace"><b class="desktop-crumb">Physician workspace</b><b class="mobile-crumb"><img class="dil-heart" src="dil-heart.svg" width="32" height="32" alt="">Dil-agent</b> <span aria-hidden="true">⌄</span></summary><nav aria-label="Workspaces"><a id="mobilePatientList" href="#main">My patients</a><a href="how.html">How it works ↗</a></nav></details><i>/</i>${surfaces.find(([id])=>id===activeTab)?.[1] || 'Case'}</div><div class="desk-actions">${roleLinks(p.id, 'physician')}<button class="tour-launch" data-start-guide type="button"><span aria-hidden="true">▶</span> Start tour</button><button id="devOpen" aria-label="Demo tools" title="Demo tools">Demo tools</button><button id="openPhysicianVoice" aria-controls="physicianVoice" aria-expanded="false">${micIcon} Copilot</button></div></header>
  <section class="instrument-context"><div class="case-identity"><small>${escapeHtml(p.bed)}</small><div class="patient-picker"><h1>${escapeHtml(p.name)}</h1><span aria-hidden="true"></span><select id="switchCase" aria-label="Switch patient">${options}</select></div>
  <p>${escapeHtml([...demographics,p.reason].filter(Boolean).join(' · '))}</p><details class="encounter-facts"><summary>Encounter details</summary>${patientFacts(p)}</details></div><div class="record-state"><span>${p.confirmed?'Chart confirmed':'Chart unconfirmed'}</span><small>Revision ${p.revision}</small></div></section>
  ${nurseEscalationStrip(p)}<div class="case-columns"><div id="patientContent"></div><aside id="physicianVoiceSlot" aria-label="Copilot conversation"></aside></div></div>
  <dialog id="devDialog"><form method="dialog"><button autofocus>Close</button></form><h2>Recorded evaluation</h2><p>Workflow checks on synthetic cases from prior live runs.</p><div id="runList"></div><button class="detail-link" id="tiltControl" hidden></button><small id="tiltStatus" role="status"></small><button class="detail-link" id="workspaceBoard">Open full encounter workspace</button></dialog>`;
  $('#caseList').onclick=showPatients;
  $('#mobilePatientList').onclick=e=>{e.preventDefault();showPatients();};
  $('#workspaceBoard').onclick=()=>{$('#devDialog').close();showPatients();};
  $('#switchCase').onchange=e=>openPatient(e.target.value);
  $('#devOpen').onclick=async()=>{
    const dialog=$('#devDialog'), list=$('#runList');copilotTilt.bind($('#tiltControl'),$('#tiltStatus'));dialog.showModal();
    try {
      const res=await fetch('recorded-steps.json');if(!res.ok)throw Error();
      const records=await res.json();
      list.innerHTML=records.map(r=>`<details><summary>${escapeHtml(r.scenario)} · ${escapeHtml(r.model)} · ${r.passed?'Passed':'Failed'}</summary><p>${Object.entries(r.checks).map(([k,v])=>escapeHtml(k.replaceAll('_',' '))+' · '+(v?'pass':'fail')).join(' / ')}</p><ol>${r.steps.map(s=>`<li>${escapeHtml(s.stage)} · ${escapeHtml(s.status)} · ${Number(s.duration_ms)} ms</li>`).join('')}</ol></details>`).join('');
    } catch {list.textContent='Recorded execution steps unavailable.';}
  };
}
function contributionSummary(result) {
  const drivers = groupedDrivers(result).map(driver => ({
    label: driver.label, points: driverComparison(result.probability, driver.log_odds, result.linear_predictor)?.points
  })).filter(d => Number.isFinite(d.points) && Math.abs(d.points) >= .05)
    .sort((a,b) => Math.abs(b.points)-Math.abs(a.points)).slice(0,2);
  if (!drivers.length) return 'See model details for the feature contributions.';
  return drivers.map(d => d.label + ' (' + (d.points>0?'+':'') + d.points.toFixed(1) + ' pp)').join(' and ') +
    '. Each difference is measured against that driver’s reference value.';
}
function encounterBrief(p, series) {
  const facts = factsOf(p);
  const matching = field => facts.filter(f => f.field === field);
  const quotes = findings => [...new Set(findings.map(f => f.source_text).filter(Boolean))];
  function row(label, value, sources, destination, timing = '') {
    return `<details class="brief-row"><summary><small>${label}</small><strong>${escapeHtml(value)}${timing?`<em>${escapeHtml(timing)}</em>`:''}</strong></summary><div>${sources.map(s=>'<p>'+escapeHtml(s)+'</p>').join('')}<button class="detail-link" data-go="${destination}">View ${destination==='chart'?'chart':'measurements'} →</button></div></details>`;
  }
  const first = series[0], last = series.at(-1);
  const troponin = first ? (series.length > 1 ? first.value+' → '+last.value : String(last.value))+' ng/L' : 'No timed result';
  const timeLabel = at => at === 0 ? 'arrival' : hourLabel(at);
  const timing = first ? (series.length === 1 ? 'Collected at '+timeLabel(last.takenAt) : 'Collected '+timeLabel(first.takenAt)+' to '+timeLabel(last.takenAt)) : '';
  const ecg = matching('ecg_st_elevation');
  const status = new Set(ecg.map(f=>f.status));
  const st = status.size === 1 ? ecg[0].status : null;
  const ecgText = st==='absent'?'No ST elevation':st==='present'?'ST elevation present':status.size>1?'Conflicting ST findings':'ST status undocumented';
  const kidney = matching('ckd');
  const renal = kidney.find(f=>f.status==='present');
  const stage = (renal?.value || renal?.source_text || '').match(/\bstage\s+G?[1-5][ab]?\b/i)?.[0];
  const abnormalities = [
    ['ecg_st_depression','ST depression'], ['ecg_t_wave_inversion','T-wave inversion'], ['ecg_q_waves','Q waves'],
  ].filter(([field])=>matching(field).some(f=>f.status==='present')).map(([,label])=>label);
  const renalText = renal ? ['CKD',stage].filter(Boolean).join(' · ') : kidney.some(f=>f.status==='absent')?'CKD documented absent':'CKD status undocumented';
  const measurements = series.map(o => {
    const timing = o.value+' ng/L · collected '+hourLabel(o.takenAt)+' · available '+hourLabel(o.availableAt);
    const passage = facts.find(f=>f.id===o.factId)?.source_text || o.source;
    return passage ? timing+' — '+passage : timing;
  });
  return `<section class="encounter-brief" aria-label="Encounter findings"><h3>${p.confirmed?'Confirmed findings · First 6 hours':'Findings to confirm · First 6 hours'}</h3>${row('Troponin',troponin,measurements,'overtime',timing)}${row('ECG',[...abnormalities,ecgText].join(' · '),quotes(facts.filter(f=>f.field.startsWith('ecg_'))),'chart')}${row('Renal history',renalText,quotes([...kidney,...matching('creatinine')]),'chart')}</section>`;
}
function renderRisk(p) {
  const result=p.confirmed && workspaceModelStatus==='ready' && scoreIsCurrent(p)?p.prediction:null;
  const ready=Number.isFinite(result?.probability);
  const needsConfirmation=workspaceModelStatus==='ready' && !p.confirmed;
  const status=needsConfirmation?'Awaiting confirmation':(workspaceModelStatus==='ready' && busy.has(p.id)?'Scoring chart…':'Prediction unavailable');
  const reason=workspaceModelStatus==='pending'?'The approved model is unavailable for this case.':workspaceModelStatus==='error'?'The scoring service could not be reached.':needsConfirmation?'Confirm the admission findings to calculate the six-hour estimate.':'A current score is needed for this revision.';
  const label=result?.model?.kind==='mock'?'Illustrative prediction · MI at presentation':'MI probability at presentation';
  const band=ready ? categoryFor(result.probability,result.prevalence) : null;
  const riskLabels={low:'Low risk',intermediate:'Medium risk',high:'High risk'};
  const summary=ready?contributionSummary(result)+(result.imputed?.length?' Includes imputed inputs.':''):reason;
  const series=troponinObservations(p,6);
  const rising = series.length > 1 && series.at(-1).takenAt > series[0].takenAt && series.at(-1).value > series[0].value;
  const renalContext = factsOf(p).some(f=>f.field==='ckd' && f.status==='present');
  const question = rising && renalContext ? 'How does kidney disease affect interpretation of this troponin rise?' : series.length ? 'What does the available troponin evidence tell us?' : 'Which findings support the current assessment?';
  const reviewTitle={refreshing:'Preparing assessment',awaiting_review:'Review updated findings',error:'Review assessment status',cancelled:'Resume assessment review'}[p.voiceAssessment?.status] || 'Review the current assessment';
  $('#patientContent').innerHTML=`<section class="risk-field">
    <div class="reading"><small class="micro">${label}</small>
    <h2 class="${ready?'numeric':'score-state'}">${ready?pct(result.probability,1).replace('%','<small>%</small>'):status}</h2>
    ${band ? `<span class="badge ${band}">${riskLabels[band]}</span>` : ''}<p>${escapeHtml(summary)}</p><button class="detail-link" id="explain" aria-expanded="false" aria-controls="explanation">Model details <span aria-hidden="true">⌄</span></button></div>
    ${encounterBrief(p,series)}</section>
    <div class="decision-prompt"><div><small class="micro">${p.confirmed?'Ask about this case':'Review chart to ask'}</small><button id="askClinicalQuestion">${escapeHtml(question)} <span aria-hidden="true">↗</span></button></div>
    <button class="copilot-stage" type="button" data-open-copilot aria-controls="physicianVoice"><copilot-ribbon></copilot-ribbon><span class="copilot-call"><i aria-hidden="true">∿</i> Ask the copilot <b aria-hidden="true">↗</b></span></button></div>
    <div id="explanation" hidden>${ready?driversMarkup(p):'<h3>Model availability</h3><p>'+escapeHtml(reason)+'</p>'}<details id="model-validation"><summary>Official model evaluation</summary><figure><a href="demo-art/held-out-evaluation.png" target="_blank" rel="noopener"><img src="demo-art/held-out-evaluation.png" alt="Held-out grading plot showing predicted and observed MI frequency"></a><figcaption>Approved model · 3,000 held-out encounters · 159 MI cases<br>AUROC 0.889 · Calibration slope 1.055</figcaption></figure><section class="timing-study" aria-label="Arrival-only research comparison"><small class="micro">Held-out research · Arrival-only inputs</small><h3>When the six-hour model is used at arrival</h3>
    <dl>${[['Six-hour model',1.17],['Arrival-specific model',5.28],['Observed MI rate',5.30]].map(([label,value])=>`<div><dt>${label}</dt><dd><span class="timing-bar" style="--rate:${value/6*100}%"></span><strong>${value.toFixed(2)}%</strong></dd></div>`).join('')}</dl>
    <p>Mean probabilities across 3,000 encounters. The arrival-specific model was evaluated separately.</p><a href="https://github.com/ammiellewb/dilagent-public#results" target="_blank" rel="noopener">Study results ↗</a></section></details><button class="detail-link" data-go="chart">Inspect chart sources</button></div>
    ${p.confirmed && p.confirmedReviews?.at(-1)?.revision===p.revision ? revisionComparison(p) : ''}
    ${ready?factorsMarkup(p,result):''}
    <div class="risk-support"><figure class="lab-figure"><figcaption><div><small class="micro">${p.confirmed?'Confirmed results':'Admission note'}</small><h3>Troponin trend</h3></div><span>ng/L</span></figcaption>
    ${trendPlot(series)||'<p>No timed results available.</p>'}<button class="detail-link" data-go="overtime">Explore measurements <span aria-hidden="true">→</span></button></figure>
    <section class="next-review"><div><small class="micro">Physician review</small><h3>${p.confirmed?reviewTitle:'Verify admission findings'}</h3></div><p>${p.confirmed?'Inspect the evidence, supporting passages and questions for review.':'Review the source findings and confirm the inputs for scoring.'}</p><button class="review-action" data-go="${p.confirmed?'assessment':'chart'}">${p.confirmed?'Open review':'Review chart'} <span aria-hidden="true">→</span></button></section></div>
    ${practiceMarkup(p)}`;
  bindPractice(p);
  $('#askClinicalQuestion').onclick=()=>p.confirmed ? askWorkspaceQuestion(p,question) : setTab('chart');
  $('[data-open-copilot]').onclick=()=>$('#openPhysicianVoice').click();
  const explain=$('#explain'), detail=$('#explanation');
  explain.onclick=()=>{
    detail.hidden=!detail.hidden;
    explain.setAttribute('aria-expanded',String(!detail.hidden));
    if (!detail.hidden) detail.scrollIntoView({block:'nearest'});
  };
}
let touchOrigin;
document.addEventListener('touchstart',e=>{
  const allowed=e.touches.length===1 && e.target.closest('.risk-field,.case-sheet') &&
    !e.target.closest('input,button,select,textarea,a,summary,[contenteditable]');
  touchOrigin=allowed?[e.touches[0].clientX,e.touches[0].clientY]:null;
},{passive:true});
document.addEventListener('touchcancel',()=>{touchOrigin=null;},{passive:true});
document.addEventListener('touchend',e=>{
  if(!touchOrigin)return;
  const dx=e.changedTouches[0].clientX-touchOrigin[0],dy=e.changedTouches[0].clientY-touchOrigin[1];
  touchOrigin=null;
  if(Math.abs(dx)<80 || Math.abs(dy)>35 || window.getSelection()?.toString())return;
  const index=surfaces.findIndex(([id])=>id===activeTab);
  const next=surfaces[index+(dx<0?1:-1)];
  if(next)setTab(next[0]);
},{passive:true});

document.addEventListener('keydown',e=>{
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase()==='k' && !document.querySelector('dialog[open]')) {
    const control=$('#openPhysicianVoice');
    if(control){e.preventDefault();control.click();}
  }
});

async function loadDemoCharts() {
  async function readJson(url) {
    const response = await fetch(url);
    if (!response.ok) throw Error('Demo chart unavailable');
    return response.json();
  }
  const charts = readJson('notes/demo-charts.json').catch(() => ({}));
  const seeds = patients.filter(p => !p.extraction && CASES.some(c => c.id === p.id));
  await Promise.all(seeds.map(async p => {
    const revision = p.revision;
    try {
      const key = p.noteUrl.split('/').pop().replace('.txt', '');
      const data = key === 'shah' ? await readJson('notes/shah-extraction.json') : (await charts)[key];
      if (!data) return;
      const response = await fetch(p.noteUrl);
      if (!response.ok) return;
      const note = (await response.text()).replaceAll('\r','').split('\n').filter(l => !l.startsWith('#')).join('\n').trim();
      if (p.noteText && p.noteText.trim() !== note) return;
      const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(note));
      const hex = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2,'0')).join('');
      if (hex !== data.note_sha256 || p.extraction || p.revision !== revision || busy.has(p.id) || !patients.includes(p)) return;
      p.noteText = note;
      p.inputSources = data.input_sources;
      if (!p.history && data.history) p.history = data.history;
      applyExtraction(p, data.extraction, data.model_input, data.mapping_notes);
      p.savedExtraction = true;
      persist();
      if (current() === p) render();
    } catch { /* Automatic live extraction handles a missing or incompatible demo fixture. */ }
  }));
  for (const p of patients.slice()) {
    if (!patients.includes(p) || p.id === 'shah-demo' || !p.extraction ||
        !CASES.some(seed => seed.id === p.id) || p.revision !== 2 || !p.input || busy.has(p.id)) continue;
    if (!p.confirmed && !p.demoConfirmedRevision && !p.notes.length && !p.voiceSourceEvents?.length) {
      p.confirmed = true;
      p.demoConfirmedRevision = p.revision;
      p.scoreBaseline = {input: structuredClone(p.input), eventCount: 0};
      syncConfirmedReview(p);
      persist();
    }
    if (p.confirmed && !p.demoNotesSeeded && DEMO_SESSION_NOTES[p.id]) {
      const arrival = Date.parse(p.arrivedAt);
      const notes = DEMO_SESSION_NOTES[p.id].map(([minute, text], i) => ({
        id: p.id + '-demo-note-' + i, type: 'Session note', text,
        revision: p.revision, time: new Date(arrival + minute * 60000).toISOString(),
      }));
      p.notes = [...notes.filter(note => !p.notes.some(existing => existing.id === note.id)), ...p.notes];
      p.demoNotesSeeded = true;
      persist();
    }
    if (p.confirmed && !scoreIsCurrent(p) && workspaceModelStatus === 'ready') {
      const fixture = developmentMock ? (await charts)[p.noteUrl.split('/').pop().replace('.txt', '')] : null;
      const demoScores = fixture && JSON.stringify(fixture.model_input) === JSON.stringify(p.input) ? fixture.demoScores : [];
      await runPredictions(p, {background: true, demoScores});
    }
  }
  refreshBoard();
}
function renderChanges(p){
  const events=p.notes.slice().reverse();
  $('#patientContent').innerHTML='<section class="case-sheet"><small class="micro">Case history</small><h2>What changed</h2>'+
    (p.confirmedReviews || []).map((_,i)=>revisionComparison(p,i)).reverse().join('')+
    (events.length?events.map(n=>`<article><small>Revision ${escapeHtml(n.revision)} · ${escapeHtml(n.type)}</small><p>${escapeHtml(n.text)}</p></article>`).join(''):'<p>No confirmed edits to this case.</p>')+
    verdictHistoryMarkup(p)+voiceHandoverMarkup(p)+'</section>';
  if($('#retryVoiceHandover'))$('#retryVoiceHandover').onclick=()=>retryVoiceAssessment(p);
  if($('#cancelVoiceHandover'))$('#cancelVoiceHandover').onclick=()=>cancelVoiceAssessment(p);
}

function renderCutoffReading(p,series,at) {
  // Earlier scores use the confirmed non-lab inputs and only the troponins available at that cutoff.
  const snapshots=scoreIsCurrent(p) ? modelAssessments(p).filter(point=>
    point.revision===p.revision && point.at<=at && Number.isFinite(point.probability) &&
    !hasWithdrawnEvidence(p,point) && point.inputKey===temporalFingerprint(p,point.at)) : [];
  const sampleTime=series.length ? Math.max(...series.map(o=>o.availableAt)) : 0;
  const savedPoint=snapshots.findLast(item=>item.at===sampleTime);
  // A voice refresh may return only the current prediction, without per-cutoff scores.
  const inputValues=p.input?.troponin_ng_l;
  const matchesInput=Array.isArray(inputValues) && inputValues.length===series.length &&
    series.every((o,i)=>o.value===inputValues[i]);
  const point=savedPoint ?? (matchesInput && scoreIsCurrent(p) && Number.isFinite(p.prediction.probability)
    ? {at:sampleTime,probability:p.prediction.probability} : null);
  const previous=point && snapshots.findLast(item=>item.at<point.at);
  const delta=previous ? (point.probability-previous.probability)*100 : null;
  const kind=p.prediction?.model?.kind;
  const modelLabel=kind==='mock' ? 'Illustrative prediction' : 'MI probability';
  const sample=series.at(-1);
  const scale=$('#evidenceReplay .response-scale');
  scale.hidden=!point;
  if(point){
    scale.style.setProperty('--prior',pct(previous?.probability ?? point.probability,3));
    scale.style.setProperty('--score',pct(point.probability,3));
  }
  let comparison=p.confirmed?'Prediction unavailable at this cutoff':'Chart confirmation needed';
  if(point) comparison=savedPoint?'First scored cutoff':'Current confirmed estimate';
  if(previous) comparison=pct(previous.probability,1)+' → '+pct(point.probability,1)+' · '+
    (delta>0?'+':'')+delta.toFixed(1)+' percentage points';
  $('#cutoffReading').innerHTML=`<div class="cutoff-readings"><div><small>${modelLabel}</small><b class="cutoff-prob">${point?pct(point.probability,1):'—'}</b></div>
    <div><small>Latest troponin</small><b>${sample?numberLabel(sample.value)+' <em>ng/L</em>':'—'}</b></div></div>
    <p class="cutoff-change">${comparison}</p>
    <p class="cutoff-method">Only the troponin inputs vary. All other confirmed inputs stay fixed.</p>`;
}

function renderEvidence(p) {
  const observations=(p.temporal?.observations || []).filter(o=>!o.retraction && /troponin/i.test(o.test));
  const initial=temporalView(p).at;
  const times=[...new Set([0,1,2,3,4,5,6,initial,...observations.flatMap(o=>[o.takenAt,o.availableAt])
    .filter(t=>Number.isFinite(t) && t>=0 && t<=6)])].sort((a,b)=>a-b);
  const sampleHours=[...new Set(troponinObservations(p).map(o=>o.availableAt))].sort((a,b)=>a-b);
  const ecg=factsOf(p).filter(f=>f.field.startsWith('ecg_'));
  $('#patientContent').innerHTML=`<section class="case-sheet"><small class="micro">${p.confirmed?'Confirmed chart':'Awaiting confirmation'} · First six hours</small>
    <h2 id="resultTrend" tabindex="-1">Troponin trend</h2>
    <section id="evidenceReplay" aria-label="Troponin and model response"><div id="cutoffReading"></div>
    <div class="response-scale" hidden aria-hidden="true"><span>0%</span><i><b></b><em></em></i><span>100%</span></div>
    <div class="evidence-clock"><label for="evidenceCutoff">Evidence available by <output id="cutoffLabel"></output></label>
    <input id="evidenceCutoff" type="range" min="0" max="${times.length-1}" step="1" value="${times.includes(initial)?times.indexOf(initial):times.length-1}">
    <div><span>Arrival</span><span>6 hours</span></div></div>
    <div class="cutoff-choices" role="group" aria-label="Jump to a sample" ${sampleHours.length<2?'hidden':''}><button data-sample-cutoff="first" type="button">First sample</button><button data-sample-cutoff="latest" type="button">Latest sample</button></div></section>
    <div id="timedEvidence"></div>
    <details class="ecg"><summary>ECG findings and sources · full chart</summary>${ecg.map(f=>`<p>${escapeHtml(f.field.replaceAll('_',' '))} · ${escapeHtml(f.status)}<br>${escapeHtml(f.source_text)}</p>`).join('')||'<p>No findings extracted.</p>'}</details>
    <button class="detail-link" id="fullTimeline">Full timeline and result entry →</button></section>`;
  const slider=$('#evidenceCutoff');
  const choices=Array.from(document.querySelectorAll('[data-sample-cutoff]'));
  const sampleHour=button=>(button.dataset.sampleCutoff==='first'?sampleHours[0]:sampleHours.at(-1)) ?? 0;
  for(const button of choices) button.onclick=()=>{
    slider.value=times.indexOf(sampleHour(button));
    showAvailable();
  };
  function showAvailable() {
    const at=times[Number(slider.value)],series=troponinObservations(p,at);
    temporalView(p).at=at;
    for(const button of choices) button.setAttribute('aria-pressed',String(at===sampleHour(button)));
    const time=at===0?'arrival':hourLabel(at);
    $('#cutoffLabel').textContent=time;
    slider.setAttribute('aria-valuetext',time);
    renderCutoffReading(p,series,at);
    const pending=observations.filter(o=>Number.isFinite(o.takenAt) && o.takenAt>=0 && o.takenAt<=at &&
      (o.availableAt==null || o.availableAt>at));
    const future=observations.filter(o=>!series.includes(o) && Number.isFinite(o.value));
    const sources=o=>{
      const quote=(o.fromNote?factsOf(p).find(f=>f.id===o.factId)?.source_text:null) || o.source || 'Clinician-entered observation';
      const numbers=quote.match(/-?\d+(?:\.\d+)?/g)?.map(Number) || [];
      if(at<6 && future.some(later=>numbers.includes(later.value)))return 'This passage includes another result. View the full chart to read it.';
      return quote;
    };
    $('#timedEvidence').innerHTML=`<p class="cutoff-summary">${series.length} eligible ${series.length===1?'result':'results'} by ${time}. Later results are hidden.</p>
    ${trendPlot(series)}<div id="measurementInspector"></div><div class="series">${series.map(o=>`<details><summary><small>Collected ${escapeHtml(hourLabel(o.takenAt))} · Available ${escapeHtml(hourLabel(o.availableAt))}</small><b>${escapeHtml(o.value)} <em>ng/L</em></b></summary><p>${escapeHtml(sources(o))}</p></details>`).join('')}</div>
    ${pending.map(o=>`<p>Sample collected ${escapeHtml(hourLabel(o.takenAt))} · result unavailable at this point.</p>`).join('')}
    ${at===6 && observations.some(o=>!Number.isFinite(o.takenAt)||!Number.isFinite(o.availableAt))?'<p>Timing is incomplete for some observations. Check the full timeline.</p>':''}`;
    const ecgDetail=$('.case-sheet .ecg');
    ecgDetail.hidden=at<6;
    if(at<6)ecgDetail.open=false;
    if(series.length)mountMeasurementInspector(series,sources);
  }
  slider.oninput=showAvailable;
  showAvailable();
  $('#fullTimeline').onclick=()=>renderOverTime(p);
}

function mountMeasurementInspector(series,sources) {
  const inspector=$('#measurementInspector'), plot=$('.case-sheet .series-plot');
  inspector.innerHTML=`<label>${series.length===1?'Available measurement':'Inspect measurement'} <output></output>
    <input type="range" aria-label="Select troponin measurement" min="0" max="${series.length-1}" value="${series.length-1}" ${series.length<2?'hidden disabled':''}></label><blockquote></blockquote>`;
  const slider=inspector.querySelector('input'), output=inspector.querySelector('output');
  const points=[...plot.querySelectorAll('circle')];
  function select(index) {
    const o=series[index];
    slider.value=index;
    const text=hourLabel(o.takenAt)+' · '+o.value+' ng/L';
    output.textContent=text;
    slider.setAttribute('aria-valuetext',text);
    inspector.querySelector('blockquote').textContent=sources(o);
    points.forEach((point,i)=>point.classList.toggle('selected-point',i===index));
  }
  slider.oninput=()=>select(Number(slider.value));
  plot.onpointerdown=e=>{
    const matrix=plot.getScreenCTM();
    if(!matrix)return;
    const local=new DOMPoint(e.clientX,e.clientY).matrixTransform(matrix.inverse());
    const distances=points.map(point=>Math.hypot(local.x-point.cx.baseVal.value,local.y-point.cy.baseVal.value));
    select(distances.indexOf(Math.min(...distances)));
  };
  select(series.length-1);
}

function trendPlot(series) {
  if (!series.length) return '';
  const ceiling=Math.max(100,Math.ceil(Math.max(...series.map(o=>o.value))/100)*100);
  const x=h=>40+h/6*320, y=v=>108-78*v/ceiling;
  const readings=series.map(o=>`${hourLabel(o.takenAt)}: ${o.value} ng/L`).join(', ');
  const grid=[0,ceiling/2,ceiling].map(v=>`<line x1="40" x2="360" y1="${y(v)}" y2="${y(v)}"/><text x="30" y="${y(v)+4}" text-anchor="end">${v}</text>`).join('');
  return `<svg class="series-plot" viewBox="0 0 384 136" role="img" aria-label="${escapeHtml(readings)}"><g class="plot-grid">${grid}</g><polyline pathLength="1" fill="none" stroke="currentColor" stroke-width="2" points="${series.map(o=>x(o.takenAt)+','+y(o.value)).join(' ')}"/>${series.map(o=>`<circle cx="${x(o.takenAt)}" cy="${y(o.value)}" r="4" fill="currentColor"><title>${escapeHtml(hourLabel(o.takenAt))} · ${escapeHtml(o.value)} ng/L</title></circle>`).join('')}${series.length<=3?series.filter((o,i)=>i===0||x(o.takenAt)-x(series[i-1].takenAt)>32||Math.abs(y(o.value)-y(series[i-1].value))>20).map(o=>`<text class="plot-value" x="${x(o.takenAt)}" y="${y(o.value)-10}" text-anchor="middle">${escapeHtml(o.value)}</text>`).join(''):''}${[0,3,6].map(h=>`<text class="plot-time" x="${x(h)}" y="129" text-anchor="middle">${h} h</text>`).join('')}</svg>`;
}

// Keep the existing signed-review and handover controls with their bound events.
function simplifyReview() {
  const content=$('#patientContent');
  const grid=content.querySelector('.workspace-grid');
  if(!grid)return;
  const section=document.createElement('section');
  section.className='review-surface';
  const assessment=content.querySelector('#voiceAssessment');
  const guidelines=content.querySelector('[data-guideline-review]');
  if(assessment)section.append(assessment);
  if(guidelines)section.append(guidelines);
  const details=document.createElement('details');
  details.className='review-more';
  const summary=document.createElement('summary');
  summary.textContent='Clinical sign-off, encounter checklist and model details';
  grid.before(section,details);
  details.append(summary,grid);
}
