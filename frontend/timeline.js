/* Time-aware encounter observations and explicitly sourced assessment history. */
const temporalViews = new Map();
const likelihoodLabels = {low:'Low likelihood',intermediate:'Intermediate likelihood',high:'High likelihood',unassessed:'Not assessed'};
function hourLabel(hour) {
  if(hour===null||hour===undefined) return 'Not recorded';
  const minutes=Math.round(Number(hour)*60);
  return '+'+Math.floor(minutes/60)+'h'+(minutes%60?' '+minutes%60+'m':'');
}
function numberLabel(value) {return Number(value).toLocaleString(undefined,{maximumFractionDigits:2});}
function ensureTemporal(p) {
  if(!p.temporal) p.temporal={observations:[],assessments:[]};
  return p.temporal;
}
function temporalView(p) {
  if(!temporalViews.has(p.id)) temporalViews.set(p.id,{at:6,test:'hs-troponin',highlight:20});
  return temporalViews.get(p.id);
}
function availableObservations(p,at) {
  return (p.temporal?.observations||[]).filter(o=>!o.retraction&&o.kind!=='Imaging order'&&o.availableAt!==null&&o.availableAt<=at&&(o.takenAt===null||o.takenAt<=at)).sort((a,b)=>a.availableAt-b.availableAt||String(a.id).localeCompare(String(b.id)));
}
function displayObservations(p,at) {
  return availableObservations(p,at).filter(o=>at>=6 || !(o.fromNote && o.timeStated===false));
}
function temporalFingerprint(p,at) {
  return JSON.stringify(availableObservations(p,at).map(o=>[o.id,o.value,o.unit,o.takenAt,o.availableAt]));
}
function hasWithdrawnEvidence(p,assessment) {
  const evidence = new Set([...(assessment.evidenceIds ?? []), ...(assessment.evidenceSnapshots ?? []).map(o => o.id)]);
  return (p.temporal?.observations ?? []).some(o => o.retraction && evidence.has(o.id));
}
function latestTemporalAssessment(p,at=6) {
  return (p.temporal?.assessments||[]).filter(a=>a.at<=at&&!hasWithdrawnEvidence(p,a)&&(a.origin!=='model'||workspaceModelStatus==='ready')).sort((a,b)=>b.at-a.at||(b.sequence||0)-(a.sequence||0))[0]||null;
}
function testKey(o) {return o.test.trim().toLowerCase();}
function compareObservations(previous,current) {
  if(!previous) return {kind:'first',message:'First available observation'};
  if(previous.unit!==current.unit) return {kind:'units',message:'Units differ · comparison unavailable'};
  if(typeof previous.value!=='number'||typeof current.value!=='number') return {kind:'text',changed:previous.value!==current.value,message:previous.value===current.value?'Finding unchanged':'Finding updated'};
  const delta=current.value-previous.value;
  const percent=previous.value===0?null:delta/Math.abs(previous.value)*100;
  return {kind:'numeric',delta,percent,previous:previous.value,current:current.value,message:(delta>0?'+':'')+numberLabel(delta)+(current.unit?' '+current.unit:'')+(percent===null?' · relative change unavailable':` (${percent>0?'+':''}${numberLabel(percent)}%)`)};
}
function observationChanges(p,at) {
  const previous=new Map(),changes=[];
  for(const o of displayObservations(p,at).slice().sort((a,b)=>(a.takenAt??a.availableAt)-(b.takenAt??b.availableAt)||a.availableAt-b.availableAt)) {
    const key=testKey(o),prior=previous.get(key);
    if(prior) changes.push({observation:o,previous:prior,comparison:compareObservations(prior,o)});
    previous.set(key,o);
  }
  return changes;
}
function observationState(o,at) {
  if(o.retraction) return 'Withdrawn';
  if(o.takenAt!==null&&o.takenAt>at) return 'Scheduled';
  if(o.kind==='Imaging order') return 'Order only';
  if(o.availableAt===null) return o.value===null?'Pending':'Availability unknown';
  if(o.availableAt>at) return 'Pending';
  return 'Available';
}
function observedValue(o) {return o.value===null?'—':(typeof o.value==='number'?numberLabel(o.value):escapeHtml(o.value))+(o.unit?' '+escapeHtml(o.unit):'');}
function assessmentOrigin(a){return a?.origin==='model'?'Model':a?.origin==='clinician'?'Clinician recorded':'No assessment recorded';}
function observationOrigin(o){return o.fromNote?(o.timeStated?'From the note':'From the note · time not stated'):'Clinician entered';}
function riskStateText(p) {
  if(workspaceModelStatus==='pending'||p.prediction?.model_status==='pending') return ['Prediction unavailable','The approved model artifact is not loaded. Chart and voice tools are available.','chart','Open chart →'];
  if(workspaceModelStatus==='error'||p.voicePrediction==='error') return ['Prediction unavailable','The model could not be checked or scored.','assessment','Open assessment →'];
  if(!p.extraction) return ['Chart not pulled','Pull the chart to begin. Nothing is scored before the facts are extracted and confirmed.','chart','Pull chart →'];
  if(!p.confirmed) return ['Chart unconfirmed','Review the extracted facts and confirm the model input to score this patient.','chart','Review chart →'];
  if(p.prediction&&p.prediction.model_status!=='ready') return ['Model file not loaded','The backend is running but has no model file, so there is no estimate. Place mi_model.joblib in models/.','chart','Open chart →'];
  if(p.predictedRevision!==p.revision) return ['Chart changed since scoring','Confirm the chart again to rescore with the new information.','chart','Review chart →'];
  return null;
}
function temporalRiskCard(p) {
  ensureTemporal(p);
  const a=latestModelAssessment(p),state=riskStateText(p),category=assessmentCategory(a);
  const clinician=(p.temporal.assessments||[]).filter(x=>x.origin==='clinician'&&!hasWithdrawnEvidence(p,x)).sort((x,y)=>y.at-x.at||(y.sequence||0)-(x.sequence||0))[0];
  const clinicianRow=clinician?`<div class="data-row"><span>Clinician’s own assessment</span><strong>${likelihoodLabels[clinician.category]} · ${hourLabel(clinician.at)}</strong></div>`:'';
  if(!a) return `<section class="risk-panel"><div class="risk-main"><div class="risk-title">MI LIKELIHOOD AT PRESENTATION<span class="preview-tag">PENDING</span></div><div class="risk-value unassessed">${state?state[0]:'Not scored'}</div><p class="risk-subtitle">Using information from the first 6 hours</p></div><div class="risk-details">${clinicianRow}<p class="tool-hint">${state?state[1]:'Confirm the chart to score this patient.'}</p><button class="button" data-go="${state?state[2]:'chart'}">${state?state[3]:'Open chart →'}</button></div></section>`;
  const times=timesAverage(a.probability,a.prevalence),c=cutoffs(a.prevalence),iv=a.interval;
  return `<section class="risk-panel"><div class="risk-main"><div class="risk-title">MI LIKELIHOOD AT PRESENTATION<span class="preview-tag">${state?'OUT OF DATE':'MODEL'}</span></div><div class="risk-value ${category}">${pct(a.probability)}</div><p class="risk-subtitle">${iv?`${Math.round(iv.level*100)}% interval ${pct(iv.low)} to ${pct(iv.high)}`:'No uncertainty interval in this model file'}</p>${times?`<p class="risk-relative"><strong>${times}</strong> the group average of ${pct(a.prevalence,1)}</p>`:''}${c?`<div class="risk-scale" aria-hidden="true"><span class="${category==='low'?'low':''}"></span><span class="${category==='intermediate'?'intermediate':''}"></span><span class="${category==='high'?'high':''}"></span></div><div class="risk-scale-labels"><span>Low</span><span>Intermediate</span><span>High</span></div>`:''}</div><div class="risk-details"><div class="data-row"><span>Category</span><strong>${c?likelihoodLabels[category]+` <small class="history-date">cut-offs ${pct(c.low,1)} and ${pct(c.high,1)}</small>`:'Not shown · cut-offs not set'}</strong></div><div class="data-row"><span>Scored with information up to</span><strong>${hourLabel(a.at)}</strong></div><div class="data-row"><span>Source</span><strong>${escapeHtml(p.prediction?.model?.name||'Model')}</strong></div>${clinicianRow}${state?`<p class="time-alert">${state[1]}</p>`:''}<p class="current-risk-reason">${escapeHtml(a.reason)}</p>${iv?'<p class="tool-hint">The interval shows how far the estimate moves when the model is refit on resampled training data. It does not cover wrong or missing inputs.</p>':''}<button class="button" data-go="overtime">View changes & reasons →</button>${c?'':'<button class="text-button" id="toSettings" style="margin-top:12px">Set category cut-offs →</button>'}<button class="text-button" data-go="assessment" style="margin-top:12px">Open MI assessment →</button></div></section>`;
}
function temporalSummaryMarkup(p) {
  ensureTemporal(p);
  const changes=observationChanges(p,6).filter(c=>c.comparison.kind==='numeric'&&c.comparison.delta!==0);
  const latest=changes.at(-1);
  return `<section class="panel temporal-summary"><div class="panel-head"><div><h2>Changes over time</h2><p>Test results, numerical changes, and assessment history</p></div><button class="text-button" data-go="overtime">Explore timeline →</button></div><div class="card-body">${latest?`<div class="summary-change"><span class="change-icon">↗</span><div><strong>${escapeHtml(latest.observation.test)} · ${observedValue(latest.previous)} → ${observedValue(latest.observation)}</strong><p>${escapeHtml(latest.comparison.message)} · available ${hourLabel(latest.observation.availableAt)}</p></div></div>`:'<p class="muted" style="font-size:12px">No comparable repeat results available yet.</p>'}<p class="tool-hint">Compare what was known at different points in the encounter. Numerical change and the reason for a likelihood change are shown separately.</p></div></section>`;
}
function likelihoodChart(p,at) {
  const list=modelAssessments(p),known=list.filter(a=>a.at<=at);
  const clinician=p.temporal.assessments.filter(a=>a.origin==='clinician'&&a.at<=at&&!hasWithdrawnEvidence(p,a));
  if(!list.length) return workspaceModelStatus==='pending'
    ? '<div class="empty-time"><strong>Prediction unavailable</strong><p>The approved model artifact is not loaded.</p></div>'
    : '<div class="empty-time"><strong>No model estimate yet</strong><p>Confirm the chart to score each point in time a troponin result became available.</p></div>';
  const top=Math.min(1,Math.max(.2,Math.ceil(Math.max(...list.map(a=>a.interval?.high??a.probability))*10+.5)/10));
  const x=t=>112+t/6*650,y=v=>180-Math.min(v,top)/top*150,prev=list[0].prevalence,c=cutoffs(prev);
  const colour=a=>({high:'#b05b4f',intermediate:'#b48a40',low:'#529575',unassessed:'#18594d'})[assessmentCategory(a)];
  return `<svg viewBox="0 0 810 220" class="likelihood-chart" role="img" aria-label="Model probability of MI at each point a troponin result became available"><title>Model estimate as of ${hourLabel(at)}</title>${[0,.25,.5,.75,1].map(f=>f*top).map(v=>`<text x="100" y="${y(v)+4}" text-anchor="end" class="chart-axis">${Math.round(v*100)}%</text><line x1="112" y1="${y(v)}" x2="762" y2="${y(v)}" class="chart-gridline"/>`).join('')}${c?[['low',c.low],['high',c.high]].filter(([,v])=>v<=top).map(([k,v])=>`<line x1="112" y1="${y(v)}" x2="762" y2="${y(v)}" stroke="#b48a40" stroke-width="1" stroke-dasharray="2 4"/><text x="766" y="${y(v)+4}" class="chart-axis">${k==='low'?'Low below':'High from'}</text>`).join(''):''}${prev?`<line x1="112" y1="${y(prev)}" x2="762" y2="${y(prev)}" stroke="#7c8a86" stroke-width="1" stroke-dasharray="6 4"/><text x="116" y="${y(prev)-5}" class="chart-axis">Group average ${pct(prev,1)}</text>`:''}${[0,1,2,3,4,5,6].map(t=>`<text x="${x(t)}" y="209" text-anchor="middle" class="chart-axis">${t}h</text>`).join('')}<rect x="${x(at)}" y="20" width="${Math.max(0,x(6)-x(at))}" height="160" fill="#f2f4ef" opacity=".8"/>${known.length>1?known.slice(1).map((a,i)=>`<path d="M ${x(known[i].at)} ${y(known[i].probability)} H ${x(a.at)} V ${y(a.probability)}" fill="none" stroke="#80977c" stroke-width="2"/>`).join(''):''}${known.length?`<path d="M ${x(known.at(-1).at)} ${y(known.at(-1).probability)} H ${x(at)}" fill="none" stroke="#80977c" stroke-width="2"/>`:''}${known.map(a=>`${a.interval?`<line x1="${x(a.at)}" x2="${x(a.at)}" y1="${y(a.interval.low)}" y2="${y(a.interval.high)}" stroke="${colour(a)}" stroke-width="2" opacity=".55"/>`:''}<circle cx="${x(a.at)}" cy="${y(a.probability)}" r="6" fill="${colour(a)}" stroke="white" stroke-width="3"><title>${hourLabel(a.at)}: ${pct(a.probability,1)}. ${escapeHtml(a.reason)}</title></circle><text x="${x(a.at)+10}" y="${y(a.probability)-9}" class="chart-value">${pct(a.probability)}</text>`).join('')}${clinician.map(a=>`<path d="M ${x(a.at)} 8 l 6 7 l -6 7 l -6 -7 z" fill="#fff" stroke="#143d38" stroke-width="1.5"><title>${hourLabel(a.at)}: clinician recorded ${likelihoodLabels[a.category]}. ${escapeHtml(a.reason)}</title></path>`).join('')}<line x1="${x(at)}" y1="20" x2="${x(at)}" y2="180" stroke="#18594d" stroke-width="1" stroke-dasharray="3 4"/></svg><p class="tool-hint">Each point is the model scored with the troponin results available by that time; every other input is the confirmed chart. Vertical bars are the uncertainty interval where the model file provides one.${clinician.length?' Diamonds mark assessments the clinician recorded.':''}</p>`;
}
function renderOverTime(p) {
  ensureTemporal(p);
  const v=temporalView(p),known=displayObservations(p,v.at),a=latestTemporalAssessment(p,v.at);
  const pending=p.temporal.observations.filter(o=>observationState(o,v.at)==='Pending').length;
  const stale=a&&a.inputKey!==temporalFingerprint(p,v.at);
  $('#patientContent').innerHTML=`<div class="time-heading"><div><p class="eyebrow">THE FIRST SIX HOURS</p><h2>Every result. Every change. In context.</h2><p>Track information available to the clinician and the assessment it informed.</p><div id="fullWindowStrip">${latestLikelihoodStrip(p)}</div></div><div class="time-heading-actions"><button class="button" id="openObservation">+ Add test or result</button><button class="button primary" id="openTimedAssessment">Record assessment</button></div></div>
  <section class="panel time-controls"><div class="time-control-top"><div><strong id="asOfText">Viewing ${hourLabel(v.at)} after presentation</strong><p id="asOfHint">${v.at===6?'Full six-hour record':'Historical view · later results are hidden'}</p></div><button class="text-button" id="jumpLatest">Back to latest →</button></div><label class="sr-label" for="encounterTime">View information available by hours after presentation</label><input id="encounterTime" type="range" min="0" max="6" step="0.05" value="${v.at}"><div class="time-ruler"><span>Presentation</span><span>1h</span><span>2h</span><span>3h</span><span>4h</span><span>5h</span><span>6h</span></div><div class="event-shortcuts">${[...new Set(p.temporal.observations.filter(o=>!o.retraction).map(o=>o.availableAt).filter(t=>t!==null&&t<=6))].sort((a,b)=>a-b).map(t=>`<button class="event-time ${v.at===t?'active':''}" data-hour="${t}">${hourLabel(t)} · result</button>`).join('')}</div></section>
  <div class="time-main-grid"><div class="stack"><section class="panel"><div class="panel-head"><div><h2>Likelihood over time</h2><p>MI at presentation · model replay varies available troponin and holds other reviewed inputs fixed</p></div><span class="pill">Model output</span></div><div class="card-body" id="likelihoodChart"></div></section><section class="panel"><div class="panel-head"><div><h2>Test result trends</h2><p>Measurements shown once results become available</p></div><label class="sr-label" for="trendTest">Choose test to chart</label><select id="trendTest" class="trend-select"></select></div><div class="card-body" id="resultTrend"></div></section><section class="panel"><div class="panel-head"><div><h2>Tests & observations</h2><p>Collection or measurement time is separate from result availability.</p></div><span class="pill" id="observationCount"></span></div><div id="observationsTable"></div></section></div><div class="stack"><section class="panel"><div class="panel-head"><h2 id="snapshotTitle">Assessment at this point</h2></div><div class="card-body" id="timeAssessment"></div></section><section class="panel"><div class="panel-head"><h2>Numerical changes</h2></div><div class="card-body"><label class="highlight-control">Highlight changes of at least <span><input id="changeThreshold" type="number" min="0" max="1000" value="${v.highlight}" aria-label="Highlight percentage threshold"> %</span></label><p class="tool-hint">A display filter, not a clinical significance threshold.</p><div id="numericalChanges"></div></div></section><section class="panel"><div class="panel-head"><h2>Why the likelihood changed</h2></div><div class="card-body" id="assessmentHistory"></div></section></div></div>
  <div class="notice"><span class="notice-icon">i</span><p>Results come from the confirmed chart; times are taken from the words in the note. Adding or correcting a result here changes the chart, which must be confirmed again before it is rescored. Clinician-recorded assessments are kept separately from model estimates.</p></div><div id="timeEntryHost"></div>`;
  const tests=[...new Map(p.temporal.observations.filter(o=>typeof o.value==='number'&&o.kind!=='Imaging order').map(o=>[testKey(o),o.test])).entries()];
  if(!tests.some(([key])=>key===v.test))v.test=tests[0]?.[0]||'';
  $('#trendTest').innerHTML=tests.length?tests.map(([key,label])=>`<option value="${escapeHtml(key)}">${escapeHtml(label)}</option>`).join(''):'<option value="">No numerical tests</option>';
  $('#trendTest').value=v.test;
  $('#trendTest').onchange=e=>{v.test=e.target.value;paintResultTrend(p);};
  $('#encounterTime').oninput=e=>{v.at=Number(e.target.value);paintTemporalData(p);};
  $('#jumpLatest').onclick=()=>{v.at=6;$('#encounterTime').value=6;paintTemporalData(p);};
  document.querySelectorAll('[data-hour]').forEach(b=>b.onclick=()=>{v.at=Number(b.dataset.hour);$('#encounterTime').value=v.at;paintTemporalData(p);});
  $('#changeThreshold').oninput=e=>{if(e.target.validity.valid&&e.target.value!==''){v.highlight=Number(e.target.value);paintNumericalChanges(p);}};
  $('#openObservation').onclick=()=>openTemporalEntry(p,'observation');
  $('#openTimedAssessment').onclick=()=>openTemporalEntry(p,'assessment');
  paintTemporalData(p);
}
function paintTemporalData(p) {
  const v=temporalView(p),known=displayObservations(p,v.at),a=latestTemporalAssessment(p,v.at);
  $('#asOfText').textContent='Viewing '+hourLabel(v.at)+' after presentation';
  $('#asOfHint').textContent=v.at===6?'Full six-hour record':'Historical view · later results are hidden';
  $('#fullWindowStrip').hidden=v.at<6;
  $('#likelihoodChart').innerHTML=likelihoodChart(p,v.at);
  document.querySelectorAll('[data-hour]').forEach(b=>b.classList.toggle('active',Number(b.dataset.hour)===v.at));
  $('#timeAssessment').innerHTML=a?`${assessmentBadge(a)}<p class="time-assessment-meta">${hourLabel(a.at)} · ${assessmentOrigin(a)}</p>${a.inputKey!==temporalFingerprint(p,v.at)?'<p class="time-alert">Results changed after this assessment.</p>':''}<p class="assessment-explanation">${escapeHtml(a.reason)}</p><div class="assessment-evidence">${(a.evidenceSnapshots||(a.evidenceIds||[]).map(id=>known.find(o=>o.id===id)).filter(Boolean)).filter(o=>o.availableAt<=v.at).map(o=>`<span class="pill">${escapeHtml(o.test)} · ${observedValue(o)}</span>`).join('')}</div>`:'<div class="empty-time"><strong>Not assessed at this point</strong><p>No estimate or clinician assessment uses information available by this time.</p></div>';
  $('#observationCount').textContent=known.length+' results available';
  const previous=new Map();
  const rows=p.temporal.observations.filter(o=>v.at>=6 || (!o.retraction && !(o.fromNote && o.timeStated===false) && Number.isFinite(o.takenAt) && o.takenAt<=v.at)).sort((a,b)=>(a.takenAt??7)-(b.takenAt??7)||(a.availableAt??7)-(b.availableAt??7));
  const changes=observationChanges(p,v.at);
  $('#observationsTable').innerHTML=rows.length?`<div class="table-wrap"><table class="time-table"><thead><tr><th>Test / observation</th><th>Taken</th><th>Available</th><th>Result at this point</th><th>Change</th><th>Status</th></tr></thead><tbody>${rows.map(o=>{const state=observationState(o,v.at),visible=state==='Available',withdrawn=state==='Withdrawn';const c=changes.find(x=>x.observation.id===o.id)?.comparison;return `<tr><td><strong>${escapeHtml(o.test)}</strong><small>${escapeHtml(o.kind)} · ${observationOrigin(o)}</small></td><td>${hourLabel(o.takenAt)}</td><td>${v.at<6 && o.availableAt>v.at?'Pending':hourLabel(o.availableAt)}</td><td class="time-result">${visible||withdrawn?observedValue(o):'—'}</td><td>${withdrawn?escapeHtml(o.retraction.reason):visible?c?escapeHtml(c.message):'First available result':'—'}</td><td><span class="test-status ${visible?'available':'pending'}">${state}</span>${o.kind!=='Imaging order'&&!withdrawn?`<button class="text-button enter-result" data-result-id="${escapeHtml(o.id)}">${visible?'Edit':'Add / correct result'}</button>`:''}</td></tr>`;}).join('')}</tbody></table></div>`:'<div class="empty-time"><strong>No tests recorded yet</strong><p>Add a test, pending order, or available result to start the timeline.</p></div>';
  document.querySelectorAll('[data-result-id]').forEach(b=>b.onclick=()=>openTemporalEntry(p,'observation',b.dataset.resultId));
  paintResultTrend(p);paintNumericalChanges(p);paintAssessmentHistory(p);
}
function paintResultTrend(p) {
  const v=temporalView(p),results=displayObservations(p,v.at).filter(o=>testKey(o)===v.test&&typeof o.value==='number').sort((a,b)=>(a.takenAt??a.availableAt)-(b.takenAt??b.availableAt)||a.availableAt-b.availableAt);
  if(!results.length){$('#resultTrend').innerHTML='<div class="empty-time"><strong>No numerical result available yet</strong><p>Move forward in time or choose another test.</p></div>';return;}
  const latest=results.at(-1),unit=latest.unit,sameUnit=results.filter(o=>o.unit===unit);
  const values=sameUnit.map(o=>o.value),lo=Math.min(...values),hi=Math.max(...values),pad=Math.max((hi-lo)*.2,Math.abs(hi)*.05,1),min=lo-pad,max=hi+pad;
  const x=t=>60+t/6*660,y=value=>150-(value-min)/(max-min)*120;
  const comparison=compareObservations(sameUnit.at(-2),latest);
  $('#resultTrend').innerHTML=`<div class="trend-headline"><div><strong>${observedValue(latest)}</strong><small>Measured ${hourLabel(latest.takenAt)} · available ${hourLabel(latest.availableAt)}</small></div><span class="delta-pill">${escapeHtml(comparison.message)}</span></div><svg viewBox="0 0 770 200" class="result-trend-chart" role="img" aria-label="${escapeHtml(latest.test)} results available by ${hourLabel(v.at)}, in ${escapeHtml(unit)}"><title>${sameUnit.map(o=>`${hourLabel(o.availableAt)}: ${numberLabel(o.value)} ${unit}`).join('; ')}</title>${[lo,(lo+hi)/2,hi].filter((n,i,arr)=>arr.indexOf(n)===i).map(value=>`<line x1="60" x2="720" y1="${y(value)}" y2="${y(value)}" class="chart-gridline"/><text x="48" y="${y(value)+4}" text-anchor="end" class="chart-axis">${numberLabel(value)}</text>`).join('')}<polyline points="${sameUnit.map(o=>`${x(o.takenAt??o.availableAt)},${y(o.value)}`).join(' ')}" fill="none" stroke="#18594d" stroke-width="2.5"/>${sameUnit.map(o=>`<circle cx="${x(o.takenAt??o.availableAt)}" cy="${y(o.value)}" r="5" fill="#18594d" stroke="#fff" stroke-width="2"><title>${numberLabel(o.value)} ${escapeHtml(unit)} · taken ${hourLabel(o.takenAt)}, available ${hourLabel(o.availableAt)}</title></circle><text x="${x(o.takenAt??o.availableAt)}" y="${y(o.value)-12}" text-anchor="middle" class="chart-value">${numberLabel(o.value)}</text>`).join('')}${[0,1,2,3,4,5,6].map(t=>`<text x="${x(t)}" y="184" text-anchor="middle" class="chart-axis">${t}h</text>`).join('')}</svg><p class="tool-hint">Horizontal axis: collection / measurement time. Results appear only once available. ${unit?`Vertical axis: ${escapeHtml(unit)}. `:''}${sameUnit.length<2?'One measurement; no trend can be inferred. ':''}${sameUnit.length!==results.length?'Measurements in different units are not connected. ':''}Results with unknown availability are listed below and excluded from the trend.</p>`;
}
function paintNumericalChanges(p) {
  const v=temporalView(p),changes=observationChanges(p,v.at).filter(c=>c.comparison.kind==='numeric'&&c.comparison.delta!==0).sort((a,b)=>Math.abs(b.comparison.percent??0)-Math.abs(a.comparison.percent??0));
  $('#numericalChanges').innerHTML=changes.length?changes.map(({observation:o,previous,comparison:c})=>`<article class="numerical-change ${c.percent!==null&&Math.abs(c.percent)>=v.highlight?'highlighted':''}"><div><strong>${escapeHtml(o.test)}</strong>${c.percent!==null&&Math.abs(c.percent)>=v.highlight?'<span class="change-flag">Above display threshold</span>':''}</div><p>${observedValue(previous)} <span aria-hidden="true">→</span> ${observedValue(o)}</p><b>${escapeHtml(c.message)}</b><small>${hourLabel(previous.availableAt)} → ${hourLabel(o.availableAt)} · ${observationOrigin(o)}</small></article>`).join(''):'<p class="tool-hint">No comparable numerical changes at this point. A repeat measurement in the same units is needed.</p>';
}
function assessmentBadge(a){const category=assessmentCategory(a);return a.origin==='model'?`<span class="badge ${category==='unassessed'?'neutral':category}">${pct(a.probability)}${category==='unassessed'?'':' · '+likelihoodLabels[category]}</span>`:`<span class="badge ${category}">${likelihoodLabels[category]}</span>`;}
function paintAssessmentHistory(p) {
  const at=temporalView(p).at,list=p.temporal.assessments.filter(a=>a.at<=at&&(a.origin!=='model'||workspaceModelStatus==='ready')).slice().sort((a,b)=>a.at-b.at||(a.sequence||0)-(b.sequence||0));
  $('#assessmentHistory').innerHTML=list.length?list.map(a=>{const previous=a.origin==='model'?list.filter(b=>b.origin==='model'&&b.at<a.at).at(-1):null;return `<article class="assessment-change"><div class="assessment-change-top"><strong>${hourLabel(a.at)}</strong><span class="origin-label">${assessmentOrigin(a)}</span></div>${hasWithdrawnEvidence(p,a)?'<p class="time-alert">Historical assessment awaiting review after a supporting observation was withdrawn.</p>':''}<div class="category-transition">${previous?assessmentBadge(previous)+'<span aria-hidden="true">→</span>':''}${assessmentBadge(a)}</div><p>${escapeHtml(a.reason)}</p></article>`;}).join(''):'<p class="tool-hint">Nothing by this time. Model estimates appear once the chart is confirmed; clinicians can also record their own assessment.</p>';
}
function openTemporalEntry(p,mode,observationId=null) {
  const existing=p.temporal.observations.find(o=>o.id===observationId),at=temporalView(p).at;
  const host=$('#timeEntryHost');
  host.innerHTML=`<dialog class="time-entry-dialog" id="timeEntryDialog" aria-labelledby="timeEntryTitle"><form id="timeEntryForm"><div class="dialog-head"><div><p class="eyebrow">ENCOUNTER TIMELINE</p><h2 id="timeEntryTitle">${mode==='observation'?'Add test or result':'Record likelihood assessment'}</h2></div><button type="button" class="icon-button" id="closeTimeEntry" aria-label="Close">×</button></div>${mode==='observation'?`<p class="muted">Times are hours after presentation, between 0 and 6. A troponin result added here is used by the model once the chart is confirmed again.</p><label>Type<select name="kind">${['Lab','Vital','ECG','Imaging order'].map(k=>`<option ${existing?.kind===k?'selected':''}>${k}</option>`).join('')}</select></label><label>Test or observation name<input name="test" required maxlength="100" value="${escapeHtml(existing?.test||'')}" placeholder="e.g. hs-troponin I"></label><label>Taken / measured / ordered at (hours)<input name="takenAt" type="number" min="0" max="6" step="any" required value="${existing?.takenAt??at}"></label><label>Result status<select name="resultStatus"><option value="available">Result available</option><option value="pending" ${existing?.availableAt===null?'selected':''}>Pending · no result yet</option></select></label><div id="resultEntryFields"><label>Result became available at (hours)<input name="availableAt" type="number" min="0" max="6" step="any" value="${existing?.availableAt??at}"></label><div class="form-grid"><label>Result (number or finding)<input name="value" maxlength="3000" value="${escapeHtml(existing?.value??'')}" placeholder="e.g. 400"></label><label>Unit<input name="unit" maxlength="60" value="${escapeHtml(existing?.unit||'')}" placeholder="e.g. ng/L"></label></div></div><label>Source / note<input name="source" required maxlength="300" value="${escapeHtml(existing?.source||'Clinician entered')}"></label><p id="entryTimingError" class="form-error" role="alert"></p>`:`<p class="muted">Record your own assessment and reasoning, for example where you disagree with the estimate. It is kept beside the model’s output and does not change it.</p><label>Assessment time (hours after presentation)<input name="at" id="assessmentEntryTime" type="number" min="0" max="6" step="any" value="${at}" required></label><label>Likelihood category<select name="category"><option value="intermediate">Intermediate likelihood</option><option value="high">High likelihood</option><option value="low">Low likelihood</option><option value="unassessed">Not assessed</option></select></label><label>Why this category? What changed?<textarea name="reason" required maxlength="3000" placeholder="Describe the relevant results, numerical changes, and your interpretation."></textarea></label><fieldset class="evidence-picker"><legend>Supporting available observations</legend><div id="assessmentEntryEvidence"></div></fieldset><p class="tool-hint">Only observations available by the assessment time can be selected. A numerical change does not automatically determine a category.</p>`}<div class="dialog-actions"><button class="button" id="cancelTimeEntry" type="button">Cancel</button><button class="button primary">${mode==='observation'?'Save to timeline':'Save assessment'}</button></div></form></dialog>`;
  const dialog=$('#timeEntryDialog'),form=$('#timeEntryForm');
  $('#closeTimeEntry').onclick=$('#cancelTimeEntry').onclick=()=>dialog.close();
  if(mode==='observation') {
    const toggle=()=>{const order=form.elements.kind.value==='Imaging order',pending=form.elements.resultStatus.value==='pending'||order;$('#resultEntryFields').hidden=pending;form.elements.resultStatus.disabled=order;form.elements.availableAt.required=!pending;form.elements.value.required=!pending;};
    form.elements.kind.onchange=toggle;form.elements.resultStatus.onchange=toggle;toggle();
  } else {
    const fillEvidence=()=>{$('#assessmentEntryEvidence').innerHTML=availableObservations(p,Number(form.elements.at.value)).map(o=>`<label><input type="checkbox" name="evidence" value="${escapeHtml(o.id)}"><span>${escapeHtml(o.test)} · ${observedValue(o)} <small>available ${hourLabel(o.availableAt)}</small></span></label>`).join('')||'<p class="muted">No results available by this time.</p>';};
    $('#assessmentEntryTime').oninput=fillEvidence;fillEvidence();
  }
  form.onsubmit=e=>{
    e.preventDefault();const d=new FormData(form);
    if(mode==='observation') {
      const test=d.get('test').trim(),takenAt=Number(d.get('takenAt')),kind=d.get('kind'),pending=kind==='Imaging order'||d.get('resultStatus')==='pending';
      const availableAt=pending?null:Number(d.get('availableAt')),raw=pending?'':d.get('value').trim(),unit=pending?'':d.get('unit').trim();
      if(!test||!d.get('source').trim()||!pending&&!raw){$('#entryTimingError').textContent='Enter a test name, source, and result if available.';return;}
      if(!Number.isFinite(takenAt)||takenAt<0||takenAt>6||!pending&&(!Number.isFinite(availableAt)||availableAt<takenAt||availableAt>6)){$('#entryTimingError').textContent='Result availability must be at or after collection and within the first 6 hours.';return;}
      const numeric=raw!==''&&Number.isFinite(Number(raw));
      const value=pending?null:numeric?Number(raw):raw;
      const observation={id:existing?.id||p.id+'-'+crypto.randomUUID(),factId:existing?.factId,test,kind,takenAt,availableAt,value,unit,source:d.get('source').trim(),demoTiming:false};
      if(existing){p.temporal.corrections=p.temporal.corrections||[];p.temporal.corrections.push({original:structuredClone(existing),corrected:structuredClone(observation),savedAt:new Date().toISOString()});p.temporal.observations=p.temporal.observations.map(o=>o.id===existing.id?observation:o);}
      else p.temporal.observations.push(observation);
      p.revision++;p.confirmed=false;p.completed=false;
      temporalView(p).at=6;temporalView(p).test=numeric?testKey(observation):temporalView(p).test;
    } else {
      const time=Number(d.get('at')),reason=d.get('reason').trim();
      if(!Number.isFinite(time)||time<0||time>6||!reason)return;
      const eligible=new Set(availableObservations(p,time).map(o=>o.id));
      const evidenceIds=d.getAll('evidence').filter(id=>eligible.has(id));
      p.temporal.assessments.push({id:crypto.randomUUID(),sequence:Date.now(),at:time,category:d.get('category'),reason,evidenceIds,origin:'clinician',inputKey:temporalFingerprint(p,time),evidenceSnapshots:availableObservations(p,time).filter(o=>evidenceIds.includes(o.id)).map(o=>structuredClone(o)),recordedAt:new Date().toISOString()});
      p.reviewedRevision=null;p.completed=false; // the clinician's own view does not change the chart, so the model score stays current
    }
    persist();dialog.close();render();toast(mode==='observation'?'Result saved. Confirm the chart again to rescore.':'Assessment and its reason saved to this patient’s timeline.');
  };
  dialog.showModal();
}
function mountTemporalSummary(p) {}

function latestLikelihoodStrip(p) {
  const a=latestModelAssessment(p);
  return `<div class="latest-likelihood-strip"><span>Latest model estimate</span>${a?assessmentBadge(a):'<span class="badge neutral">Not scored</span>'}<small>${a?hourLabel(a.at)+(scoreIsCurrent(p)?'':' &middot; chart changed since scoring'):'Confirm the chart to score'}</small></div>`;
}
