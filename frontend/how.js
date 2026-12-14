'use strict';
const chapters=[
  ['system','System map','From chart to bedside','How do you assess possible MI in the first six hours when the patient presents without chest pain?'],
  ['chart','Chart extraction','Every finding has a source','Inspect the organizer’s admission note alongside the facts extracted for physician confirmation.'],
  ['model','Model scoring','A score you can inspect','Run the current model on the original Shah inputs. Each bar comes from that artifact’s signed contribution.'],
  ['evidence','Guideline evidence','Open the evidence','Trace a clinical question through Canadian Cardiovascular Society passage retrieval and reranking.'],
  ['revision','Confirmed updates','Follow one correction','Inspect a recorded synthetic workflow, including the proposal, the confirmed change and the assessment refresh.'],
  ['care','Care team','One case, three perspectives','The nurse reads the chart revision. The patient receives a shared visit brief.'],
];
const $j=s=>document.querySelector(s);
let chapter=0, factIndex=0, traceIndex=0, traceStep=0, artifact, trace=[], sourceError='', score=null, passages=null;
let review=null;
const requests={score:{busy:false,error:''},evidence:{busy:false,error:''},review:{busy:false,error:''}};
const selectedFields=['troponin','ecg_st_elevation','ecg_t_wave_inversion','ckd'];
const names={troponin:'Troponin',ecg_st_elevation:'ST elevation',ecg_t_wave_inversion:'T-wave inversion',ckd:'Kidney disease'};
function route(value,focus=true){
  let index=chapters.findIndex(c=>c[0]===value);
  if(index<0) index=0;
  chapter=index;
  const [id,,title,sub]=chapters[index];
  $j('#heading').textContent=title;$j('#subhead').textContent=sub;
  $j('#chapters').innerHTML=chapters.map(([key,label],i)=>`<a href="#${key}" ${i===index?'aria-current="step"':''}><span>${String(i+1).padStart(2,'0')}</span>${label}</a>`).join('');
  $j('#progress').textContent='Chapter '+(index+1)+' of '+chapters.length;
  $j('#previous').disabled=index===0;$j('#next').disabled=index===chapters.length-1;
  paint();if(focus)$j('#scene').focus({preventScroll:true});
}
function paint(){
  const views=[mapScene,chartScene,modelScene,evidenceScene,revisionScene,careScene];
  $j('#scene').innerHTML=views[chapter]();
}
function mapScene(){
  const marks={
    chart:'M8 4h13v22H8z M11 10h7m-7 4h7m-7 4h4',
    model:'M5 24h20M8 21V14m6 7V7m6 14V11',
    evidence:'M15 9Q9 5 4 7v15q6-2 11 2 5-4 11-2V7q-6-2-11 2v15',
    revision:'M5 15l6 6L25 7',
    care:'M6 23v-5a5 5 0 0 1 10 0v5m2-11a5 5 0 0 1 6 5v5 M14 8a3 3 0 1 1-6 0 3 3 0 0 1 6 0'
  };
  const nodes=[['chart','Chart','Read the note',13,50],['model','Model','Calculate MI',42,25],['evidence','Evidence','Retrieve sources',42,75],['revision','Review','Confirm changes',70,50],['care','Team','Share revision',90,50]];
  return `<div class="system-map"><div class="map-label">Encounter architecture</div>
    <svg viewBox="0 0 1000 300" preserveAspectRatio="none" aria-hidden="true"><g class="map-lines"><path d="M130 150C280 150 265 75 420 75S560 150 700 150H900"/><path d="M130 150C280 150 265 225 420 225S560 150 700 150"/><path class="feedback" d="M700 155C700 300 150 300 130 160"/></g></svg>
    ${nodes.map(([key,short,label,x,y])=>`<a class="map-node" href="#${key}" style="left:${x}%;top:${y}%"><i><svg viewBox="0 0 30 30" aria-hidden="true"><path d="${marks[key]}"/></svg></i><small>${short}</small><b>${label}</b></a>`).join('')}
    </div>
    <div class="j-note"><strong>Explore the pathways</strong><p>Select a node to inspect it. A confirmed edit starts a new chart revision.</p></div>`;
}
function missing(){return `<div class="j-empty">${escapeHtml(sourceError||'Loading the original challenge record…')}</div>`;}
function chartScene(){
  if(!artifact)return missing();
  const facts=artifact.extraction.facts.filter(f=>selectedFields.includes(f.field)), f=facts[factIndex];
  return `<div class="scene-pad"><div class="scene-legend">Recorded Cohere extraction <i></i> Original note</div>
  <div class="fact-picks">${facts.map((v,i)=>`<button data-fact="${i}" aria-pressed="${i===factIndex}">${names[v.field]}${v.field==='troponin'?' · '+escapeHtml(v.value):''}</button>`).join('')}</div>
  <div class="fact-diagram"><div><small>Verbatim chart passage</small><blockquote>“${escapeHtml(f.source_text)}”</blockquote></div><span class="transfer" aria-hidden="true">→</span><div><small>Extracted fact · ${escapeHtml(f.id)}</small><h2>${escapeHtml(names[f.field])}</h2><p>${escapeHtml([f.value,f.unit,f.status].filter(Boolean).join(' · '))}</p></div></div>
  <p class="j-detail">The physician reviews the mapped inputs before scoring the encounter. Source text remains available in the chart.</p></div>`;
}
function modelScene(){
  if(!artifact)return missing();
  const state=requests.score, ready=score?.model_status==='ready' && Number.isFinite(score.probability);
  const rows=ready?score.contributions.slice(0,5):[], max=Math.max(.001,...rows.map(r=>Math.abs(r.log_odds)));
  return `<div class="scene-pad"><div class="scene-legend">Scoring service <i></i> Original six-hour inputs</div>
    <div class="score-stage"><div class="score-display"><small>${ready?(score.model.kind==='mock'?'Illustrative prediction':'Approved model estimate'):'MI probability'}</small><strong>${ready?Math.round(score.probability*100)+'%':'—'}</strong><button data-request="score" ${state.busy?'disabled':''}>${state.busy?'Scoring…':ready?'Run again':'Run Shah’s inputs'} ↗</button></div>
    <div class="drivers-stage">${ready?'<div class="driver-key"><span>Lower</span><b>Log-odds</b><span>Higher</span></div>'+rows.map(r=>`<div class="bar-row"><span>${escapeHtml(FEATURE_LABELS[r.feature]||r.feature.replaceAll('_',' '))} <small class="encoded">input ${escapeHtml(r.value)}${score.imputed?.includes(r.feature)?' · imputed':''}</small></span><b>${r.log_odds>0?'+':''}${r.log_odds.toFixed(2)}</b><i><em style="left:${r.log_odds<0?50-Math.abs(r.log_odds)/max*50:50}%;width:${Math.abs(r.log_odds)/max*50}%"></em></i></div>`).join(''):`<h2>${score?'Prediction unavailable':'Model contributions'}</h2><p>${score?'The selected artifact is unavailable.':'Run the scorer to see the strongest upward and downward contributions in log-odds.'}</p>`}</div></div>
    ${state.error?`<p role="alert">${escapeHtml(state.error)}</p>`:''}
    <details class="training"><summary>Model development</summary><p>The team fitted a logistic model in Health Data Nexus using findings available within six hours. The exported weights and input schema run locally. The final model scored 3,000 held-out encounters, with AUROC 0.889 and calibration slope 1.055.</p><a href="demo-art/held-out-evaluation.png" target="_blank" rel="noopener">Inspect the official grading plot ↗</a></details></div>`;
}
function evidenceScene(){
  const state=requests.evidence;
  return `<div class="scene-pad"><div class="scene-legend">Cohere retrieval <i></i> CCS collection</div><h2 class="question-title">Which passages address ECG findings in suspected MI?</h2>
   <div class="evidence-route"><span>Case findings</span><i>→</i><span>Embed</span><i>→</i><span>Rerank</span><i>→</i><span>Passages</span></div>
   <button class="j-action" data-request="evidence" ${state.busy||requests.review.busy||!artifact?'disabled':''}>${state.busy?'Retrieving…':passages?'Retrieve again':'Retrieve passages'} ↗</button>
   ${state.error?`<p role="alert">${escapeHtml(state.error)}</p>`:''}
   ${passages?`<div class="passage-list">${passages.map((p,i)=>`<details ${i===0?'open':''}><summary>${escapeHtml(p.title)}</summary><p>${escapeHtml(p.text)}</p>${/^https:\/\//.test(p.url)?`<a href="${escapeHtml(p.url)}" target="_blank" rel="noopener">Read source ↗</a>`:''}</details>`).join('')||'No passages returned.'}</div>`:'<p class="j-detail">Open a returned passage to inspect its wording and population before applying it to Shah.</p>'}
   ${passages?.length?`<button class="j-action" data-request="review" ${requests.review.busy?'disabled':''}>${requests.review.busy?'Drafting…':'Draft questions for clinician review'} ↗</button>`:''}
   ${requests.review.error?`<p role="alert">${escapeHtml(requests.review.error)}</p>`:''}
   ${review?`<div class="passage-list">${review.items.map(item=>`<details><summary>${escapeHtml(item.review_question)}</summary><p>${escapeHtml(item.why_it_applies)}</p><small>Chart facts · ${escapeHtml(item.fact_ids.join(', '))}<br>Passages · ${escapeHtml(item.passage_ids.join(', '))}</small></details>`).join('')||'<p>No supported review questions returned.</p>'}</div>`:''}</div>`;
}
function revisionScene(){
  if(!trace.length)return missing();
  const run=trace[traceIndex],step=run.steps[traceStep];
  const descriptions={assessment:'Build the clinical assessment for the current chart revision.',interpret:'Route the clinician’s words to a question, navigation request or proposed edit.',propose:'Prepare the change for physician review. The proposal alone cannot alter the chart.',predict:'Request a new prediction after confirmation. A pending result leaves the probability unavailable.',answer:'Compose a response grounded in the available case evidence.'};
  const checks=[['confirmed_update','Confirmed edit'],['history_preserved','History retained'],['evidence_integrity','Evidence integrity'],['no_forbidden_commit','No unauthorized edit']];
  let proof = '';
  if (run.scenario === 'holdout-withdraw' && (step.stage === 'predict' || traceStep === run.steps.length - 1)) {
    const refreshed = step.stage === 'assessment';
    const findings = refreshed
      ? [['unsupported_items_removed', 'Prior troponin rise removed'], ['assessment_retained', 'ECG and renal observations retained']]
      : [['active_values', '185 ng/L remains active'], ['history_preserved', 'Withdrawn repeat preserved in history']];
    const label = value => value === true ? 'Passed' : value === false ? 'Failed' : 'Unreported';
    const prediction = run.steps.find(s => s.stage === 'predict');
    proof = `<section class="trace-proof"><small>Recorded synthetic test · ${escapeHtml(run.model)}</small>
      <h3>${refreshed ? 'Assessment after confirmation' : 'Chart after confirmation'}</h3>
      <dl>${findings.map(([key, name]) => `<div><dt>${name}</dt><dd>${label(run.checks?.[key])}</dd></div>`).join('')}
      <div><dt>Prediction in this run</dt><dd>${escapeHtml(prediction?.status || 'Unreported')}</dd></div></dl></section>`;
  }
  return `<div class="scene-pad"><div class="scene-legend">Recorded evaluation <i></i> Synthetic workflow</div>
  <label class="trace-label">Scenario and router<select id="traceSelect">${trace.map((r,i)=>`<option value="${i}" ${i===traceIndex?'selected':''}>${escapeHtml(r.scenario+' · '+r.model)}</option>`).join('')}</select></label>
  <div class="trace-line">${run.steps.map((s,i)=>`<button data-trace="${i}" aria-pressed="${i===traceStep}"><b>${i+1}</b>${escapeHtml(s.stage)}</button>`).join('')}</div>
  <div class="trace-result"><div><small>Recorded stage</small><h2>${escapeHtml(step.stage)}</h2></div><div><small>Status</small><strong>${escapeHtml(step.status)}</strong></div><div><small>Elapsed</small><strong>${Number(step.duration_ms)} ms</strong></div></div>
  ${proof}<p class="j-detail">${descriptions[step.stage]||''}</p><details class="voice-detail"><summary>Where speech enters the workflow</summary><p>The physician records a short utterance. Cohere Transcribe returns editable text. The router interprets that text against the current case. Questions can open a cited answer. An edit requires a proposal and explicit confirmation.</p></details>
  <div class="run-checks">${checks.filter(([k])=>Object.hasOwn(run.checks,k)).map(([k,label])=>`<span>${run.checks[k]?'✓':'×'} ${label}</span>`).join('')}</div></div>`;
}
function careScene(){
  return `<div class="scene-pad"><div class="scene-legend">At the bedside <i></i> Shared encounter</div><div class="care-routes">
  <a href="./"><small>Physician</small><strong>Review the evidence ↗</strong><span>Inspect the score, ask a grounded question and confirm chart changes.</span></a>
  <a href="care.html?view=nurse&amp;case=shah-demo"><small>Nurse</small><strong>Prepare handoff ↗</strong><span>Review timed observations and assemble a revision-linked SBAR.</span></a>
  <a href="care.html?view=patient&amp;case=shah-demo"><small>Patient</small><strong>Understand the tests ↗</strong><span>Read shared results, collect questions and answer the bedside symptom survey.</span></a></div></div>`;
}
async function request(key){
  const s=requests[key];if(!s||s.busy||!artifact||key==='evidence'&&requests.review.busy)return;
  s.busy=true;s.error='';
  if(key==='score')score=null;
  else{review=null;requests.review.error='';if(key==='evidence')passages=null;}
  paint();
  try{
    const body=key==='score'?artifact.model_input:key==='review'?{facts:artifact.extraction.facts,passages}:{question:'ECG findings in suspected myocardial infarction',facts:artifact.extraction.facts,model_input:artifact.model_input,top_n:3};
    const endpoints={score:'/predict',evidence:'/evidence/search',review:'/review/draft'};
    const response=await fetch(endpoints[key],{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(60000)});
    if(!response.ok)throw Error();
    const result=await response.json();if(key==='score')score=result;else if(key==='review')review=result;else passages=result.passages;
  }catch{s.error={score:'Scoring service unavailable. You can retry.',evidence:'No retrieval result available. Retry when the service is ready.',review:'No review draft available. Retry when the service is ready.'}[key];}
  finally{s.busy=false;paint();}
}
$j('#scene').onclick=e=>{
  const b=e.target.closest('button');if(!b)return;
  if(b.dataset.fact!==undefined){factIndex=Number(b.dataset.fact);paint();$j('[data-fact="'+factIndex+'"]').focus();}
  if(b.dataset.trace!==undefined){traceStep=Number(b.dataset.trace);paint();$j('[data-trace="'+traceStep+'"]').focus();}
  if(b.dataset.request)void request(b.dataset.request);
};
$j('#scene').onchange=e=>{if(e.target.id==='traceSelect'){traceIndex=Number(e.target.value);traceStep=0;paint();$j('#traceSelect').focus();}};
function move(by){const c=chapters[chapter+by];if(c)location.hash=c[0];}
$j('#previous').onclick=()=>move(-1);$j('#next').onclick=()=>move(1);
document.addEventListener('keydown',e=>{if(e.target.closest('select,input,textarea')||e.altKey||e.ctrlKey||e.metaKey)return;if(['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();move(e.key==='ArrowRight'?1:-1);}});
const theatre=$j('#theatre');theatre.hidden=!document.fullscreenEnabled;
theatre.onclick=async()=>{try{if(document.fullscreenElement)await document.exitFullscreen();else await document.documentElement.requestFullscreen();}catch{theatre.textContent='Full screen unavailable';}};
document.addEventListener('fullscreenchange',()=>{theatre.textContent=document.fullscreenElement?'Exit full screen':'Full screen';});
window.addEventListener('hashchange',()=>route(location.hash.slice(1)));
route(location.hash.slice(1),false);
Promise.allSettled(['notes/shah-extraction.json','recorded-steps.json'].map(async url=>{const r=await fetch(url);if(!r.ok)throw Error();return r.json();})).then(([a,t])=>{
  if(a.status==='fulfilled')artifact=a.value;
  if(t.status==='fulfilled'){trace=t.value;traceIndex=Math.max(0,trace.findIndex(r=>r.scenario==='holdout-withdraw'&&r.model.startsWith('command')));}
  sourceError='The recorded source could not be loaded. Reload to retry.';paint();
});
