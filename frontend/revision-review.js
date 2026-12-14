'use strict';

// Store only what was actually confirmed or returned for this revision. Older entries are immutable.
function syncConfirmedReview(p) {
  if (!p.confirmed || !p.input) return;
  const reviews = p.confirmedReviews ??= [];
  let entry = reviews.at(-1);
  if (!entry || entry.revision !== p.revision) {
    const receipt = p.voiceSourceEvents?.find(event => event.revision === p.revision);
    const previousRevision = entry?.revision ?? p.revision - 1;
    const notes = p.notes.filter(n => n.revision > previousRevision && n.revision <= p.revision);
    entry = {revision:p.revision, receiptId:receipt?.id,
      reason:receipt?.text || notes.map(n=>n.text).filter(Boolean).join('\n') || (p.demoConfirmedRevision === p.revision ? 'Admission findings preconfirmed for this demo.' : 'Admission findings confirmed.'),
      series:troponinObservations(p).map(o => ({
        id:o.id, value:o.value, takenAt:o.takenAt, availableAt:o.availableAt,
        source:(o.fromNote ? factsOf(p).find(f=>f.id===o.factId)?.source_text : null) || o.source || ''
      })),
      input:receipt ? null : structuredClone(p.input), score:null, scoreStatus:'Awaiting scoring',
      assessmentStatus:'Awaiting assessment refresh'};
    reviews.push(entry);
  }
  if (p.predictedRevision===p.revision && p.prediction) {
    const score=p.prediction;
    entry.input=structuredClone(p.input);
    if(score.model_status==='ready' && Number.isFinite(score.probability) && score.model) {
      entry.score={probability:score.probability,kind:score.model.kind,version:score.model.version};
      entry.scoreStatus='Scored';
    } else {entry.score=null;entry.scoreStatus='Prediction unavailable';}
  } else {
    entry.score=null;
    entry.scoreStatus = workspaceModelStatus==='pending' ? 'Prediction unavailable' :
      flowErrors.has(p.id) || (entry.receiptId && p.voicePrediction==='error') ? 'Scoring failed' :
      entry.receiptId && p.voicePrediction==='cancelled' ? 'Scoring cancelled' : 'Awaiting scoring';
  }
  const assessment=p.voiceAssessment;
  if(assessment?.case_revision!==p.revision)return;
  entry.assessmentStatus={refreshing:'Refreshing assessment', draft:'Assessment refreshed', error:'Assessment refresh failed',
    cancelled:'Refresh cancelled', awaiting_review:'Awaiting clinician review'}[assessment.status] || 'Awaiting assessment refresh';
  if(assessment.status!=='draft') {
    entry.interpretation='';
    entry.assessmentChanges=[];
  }
  if(assessment.status==='draft' && assessment.result?.case_revision===p.revision) {
    entry.assessmentChanges=(assessment.result.diff?.changed_items || [])
      .filter(c=>c.before?.text!==c.after?.text && (c.before || c.after))
      .map(c=>({title:(c.after || c.before).title,before:c.before?.text,after:c.after?.text,why:c.why}));
    entry.interpretation=assessment.result.items.find(i=>i.kind==='interpretation')?.text || '';
  }
}

function scoreComparison(before,after) {
  const format = s => (100*s.probability).toFixed(2)+'%';
  if(!after.score) return [before.score ? format(before.score) : before.scoreStatus,after.scoreStatus];
  if(!before.score) return [before.scoreStatus,format(after.score)];
  const same=before.score.version && before.score.version===after.score.version && before.score.kind===after.score.kind;
  const delta=same && before.score.probability===after.score.probability ? ' · unchanged' :
    same ? '' : ' · model versions differ';
  return [format(before.score),format(after.score)+delta];
}

function withdrawalTrack(before,after,receipt) {
  const retired=new Set((receipt?.withdrawn_observations || []).map(o=>o.id));
  if(!before.series.some(o=>retired.has(o.id)))return '';
  const marks=before.series.filter(o=>retired.has(o.id)||after.series.some(a=>a.id===o.id));
  return `<div class="withdrawal-track" aria-label="Troponin disposition">${marks.map(o=>{
    const removed=retired.has(o.id);
    return `<div class="${removed?'retired-sample':'retained-sample'}"><small>${escapeHtml(hourLabel(o.takenAt))}</small><strong>${escapeHtml(o.value)} ng/L</strong><span>${removed?'Withdrawn · history':'Still active'}</span></div>`;
  }).join('')}</div>`;
}

function revisionComparison(p,index=p.confirmedReviews?.length-1) {
  const entries=p.confirmedReviews || [], after=entries[index], before=entries[index-1];
  if(!before || !after)return '';
  const esc=escapeHtml;
  const receipt=p.voiceSourceEvents?.find(event=>event.id===after.receiptId);
  const row=(name,old,value)=>`<tr><th scope="row">${esc(name)}</th><td>${esc(old)}</td><td>${esc(value)}</td></tr>`;
  const sequence=e=>e.series.length ? e.series.map(o=>o.value).join(' → ')+' ng/L' : 'No eligible results';
  const change=e=>{
    if(e.series.length<2)return 'Insufficient serial results';
    const delta=Number((e.series.at(-1).value-e.series[0].value).toFixed(3));
    return (delta>0?'+':'')+delta+' ng/L';
  };
  const current=after.revision===p.revision;
  const currentScoreMissing=current && after.score && (!scoreIsCurrent(p) ||
    after.score.version!==p.prediction?.model?.version);
  const score=scoreComparison(before,currentScoreMissing ? {...after,score:null,scoreStatus:'Prediction unavailable'} : after);
  const modelLabel=after.score?.kind==='mock' || before.score?.kind==='mock' || window.modelHealth?.model_selection==='mock' ? 'Illustrative prediction' : 'MI estimate';
  const rows=[row(modelLabel,...score),row('Eligible troponin',sequence(before),sequence(after))];
  if(before.series.length>1 || after.series.length>1)rows.push(row('First-to-last change',change(before),change(after)));
  for(const op of receipt?.operations || []) {
    const value=f=>f ? [f.value || f.status,f.unit].filter(Boolean).join(' ') : 'No prior finding';
    rows.push(row(fieldLabel((op.before || op.after).field),value(op.before),op.kind==='retract_observation'?'Withdrawn':value(op.after)));
  }
  if(before.input && after.input) {
    const describe=v=>Array.isArray(v)?v.join(', ')||'None':v==null?'Unknown':typeof v==='boolean'?(v?'Yes':'No'):String(v);
    const compare=(a,b,label)=>{
      if ((a && typeof a==='object' && !Array.isArray(a)) || (b && typeof b==='object' && !Array.isArray(b))) {
        for(const key of new Set([...Object.keys(a||{}),...Object.keys(b||{})]))compare(a?.[key],b?.[key],fieldLabel(key));
      } else if(describe(a)!==describe(b)) rows.push(row(label,describe(a),describe(b)));
    };
    for(const key of Object.keys(after.input)) if(key!=='troponin_ng_l')compare(before.input[key],after.input[key],fieldLabel(key));
  }
  const quotes=[...new Set([...(receipt?.operations || []).flatMap(op=>[op.before?.source_text,op.after?.source_text]),
    ...before.series.map(o=>o.source),...after.series.map(o=>o.source)].filter(Boolean))];
  const interpretation=after.interpretation && before.interpretation ? (after.interpretation===before.interpretation ?
    'Interpretation text unchanged' : 'Interpretation revised') : after.assessmentStatus;
  return `<section class="revision-comparison" aria-label="Confirmed update comparison"><small class="micro">Confirmed update · Revision ${before.revision} → ${after.revision}</small>
    <h3>What changed</h3><p>${esc(after.reason)}</p>${withdrawalTrack(before,after,receipt)}<table><thead><tr><th>Finding</th><th>Before</th><th>After</th></tr></thead><tbody>${rows.join('')}</tbody></table>
    <p class="comparison-status">${esc(interpretation)}</p><details><summary>Sources and assessment</summary>
    ${quotes.map(q=>'<blockquote>'+esc(q)+'</blockquote>').join('')}
    ${before.interpretation?'<h4>Previous interpretation</h4><p>'+esc(before.interpretation)+'</p>':''}
    <h4>Revised assessment</h4><p>${esc(after.interpretation || after.assessmentStatus)}</p>
    ${(after.assessmentChanges||[]).filter(c=>c.after!==after.interpretation).map(c=>`<h4>${esc(c.title)}</h4><p>${esc(c.before || 'No previous item')} → ${esc(c.after || 'Removed from assessment')}</p><small>${esc(c.why)}</small>`).join('')}</details></section>`;
}
