'use strict';

const reviewFeatures = {
  age:['age'], male:['sex'], resp_rate_first:['respiratory_rate'], cm_ckd:['ckd'], cm_heart_failure:['heart_failure'],
  cm_count:Object.values(CM_FIELDS).flat(), hx_ischemic_heart_disease:IHD_FIELDS,
  sx_chest_discomfort:['chest_pain'], sx_radiation:['radiation_of_pain'], sx_sweating:['diaphoresis'],
  sx_cough_fever:['cough','fever'], ecg_done:['ecg_rhythm','ecg_rate'], ecg_st_elevation:['ecg_st_elevation'],
  ecg_st_depression:['ecg_st_depression'], ecg_t_inverted:['ecg_t_wave_inversion'], ecg_q_pathological:['ecg_q_waves']
};
function chartPriorities(p) {
  const reasons=new Map(), facts=factsOf(p);
  function add(field,priority,reason) {
    const current=reasons.get(field);
    if(!current || priority<current.priority)reasons.set(field,{priority,reason});
  }
  const seen=new Map();
  for(const f of facts.filter(f=>SCORE_FIELDS.has(f.field))) {
    const key=JSON.stringify([f.field,f.observed_time || '']);
    if(!seen.has(key))seen.set(key,new Set());
    const statuses=seen.get(key);
    statuses.add(f.status);
    if(statuses.has('present') && statuses.has('absent')) add(f.field,0,f.observed_time?'Opposing findings at the same documented time':'Opposing findings without documented times');
    if(f.status==='unknown')add(f.field,1,'Source marks this finding as uncertain');
  }
  for(const [field,key] of [['age','age'],['sex','sex'],['respiratory_rate','resp_rate_first']]) {
    const value=p.input[key];
    if(value==null || value==='') {add(field,1,'Missing model input');continue;}
    const present=facts.filter(f=>f.field===field && f.status==='present');
    if(field==='respiratory_rate' && present.length!==1)continue;
    for(const f of present) {
      const sex={male:'M',m:'M',female:'F',f:'F'};
      const parsed=field==='sex'?sex[String(f.value).toLowerCase()]:Number(f.value);
      if(parsed!=null && (field==='sex' || (f.value!=='' && Number.isFinite(parsed))) && parsed!==value)
        add(field,0,'Source value differs from the selected input');
    }
  }
  const switches={chest_pain:p.input.symptoms?.chest_discomfort, radiation_of_pain:p.input.symptoms?.radiation,
    diaphoresis:p.input.symptoms?.sweating, ecg_st_elevation:p.input.ecg?.st_elevation,
    ecg_st_depression:p.input.ecg?.st_depression, ecg_t_wave_inversion:p.input.ecg?.t_inverted,
    ecg_q_waves:p.input.ecg?.q_pathological};
  for (const f of facts) {
    const selected=switches[f.field];
    const historical=/previous|prior|ago|before presentation/i.test(f.observed_time || '');
    if (!historical && typeof selected==='boolean' && ['present','absent'].includes(f.status)
        && selected!==(f.status==='present'))add(f.field,0,'Selected input differs from the documented finding');
  }
  for(const [condition,fields] of Object.entries(CM_FIELDS)) {
    if(p.input.comorbidities?.includes(condition))continue;
    for(const f of facts.filter(f=>fields.includes(f.field) && f.status==='present'))
      add(f.field,0,'Documented condition is absent from the selected model input');
  }
  const series=troponinObservations(p);
  if(p.proposedInput?.troponin_ng_l && !p.confirmed &&
      JSON.stringify(p.proposedInput.troponin_ng_l)!==JSON.stringify(series.map(o=>o.value)))
    add('troponin',0,'Proposed series differs from eligible timed results');
  if(!series.length)add('troponin',1,'No eligible timed troponin in the six-hour window');
  if(!p.input.ecg)add('ecg_rhythm',1,'ECG input unavailable');
  for(const rejected of p.extraction?.rejected || []) {
    if(SCORE_FIELDS.has(rejected.draft.field))add(rejected.draft.field,1,'A drafted quote did not match the note word for word, so it was left out. Check this input against the note');
  }
  if(scoreIsCurrent(p)) {
    const signed=new Map();
    for(const c of p.prediction.contributions || []) {
      const key=TROPONIN_FEATURES.includes(c.feature)?'troponin':c.feature;
      signed.set(key,(signed.get(key)||0)+c.log_odds);
    }
    const top=[...signed].filter(([,v])=>v!==0).sort((a,b)=>Math.abs(b[1])-Math.abs(a[1])).slice(0,3);
    top.forEach(([key,v],i)=>{
      const fields=key==='cm_count' ? (p.input.comorbidities||[]).flatMap(c=>CM_FIELDS[c]||[]) :
        key==='troponin'?['troponin']:reviewFeatures[key]||[];
      for(const field of fields)
        add(field,2+i,'Current model driver · '+(v>0?'raises':'lowers')+' the estimate');
    });
  } else {
    if(series.length>1)add('troponin',6,'Verify the serial measurements and times');
    for(const f of facts.filter(f=>/^ecg_(st_|t_wave|q_wave)/.test(f.field) && f.status==='present'))
      add(f.field,7,'Verify the documented ECG finding');
  }
  return reasons;
}

function prioritizeChart(p) {
  const form=$('#inputForm'), reasons=chartPriorities(p), entries=[];
  for(const row of form.querySelectorAll('[data-review-fields]')) {
    const fields=row.dataset.reviewFields.split(' ');
    const match=fields.map(f=>reasons.get(f)).filter(Boolean).sort((a,b)=>a.priority-b.priority)[0];
    if(match)entries.push({row,fields,...match});
  }
  if(!entries.length)return;
  const section=document.createElement('section');
  section.className='review-priorities';
  section.innerHTML='<h3>Review first</h3>';
  for(const {row,fields,reason} of entries.sort((a,b)=>a.priority-b.priority)) {
    const label=document.createElement('small');
    label.className='priority-reason';label.textContent=reason;
    row.querySelector('.input-control').append(label);
    const evidence=row.querySelector('.input-evidence');
    for(const button of evidence.querySelectorAll('[data-fact]')) {
      const fact=factsOf(p).find(f=>f.id===button.dataset.fact);
      if(fact && button.firstChild?.nodeType===Node.TEXT_NODE)button.firstChild.textContent='“'+fact.source_text+'”';
    }
    const source=fields.map(field=>p.inputSources?.[field] || (field.startsWith('ecg_')?p.inputSources?.ecg:null)).find(Boolean);
    if(source) {
      const origin=document.createElement('small');
      origin.className='input-provenance';origin.textContent='Extraction input source · '+source;
      evidence.prepend(origin);
    }
    const rejected=(p.extraction.rejected || []).filter(r=>fields.includes(r.draft.field));
    if(rejected.length) {
      const details=document.createElement('details'), summary=document.createElement('summary');
      summary.textContent='Excluded extraction';details.append(summary);
      // One drafted quote can be rejected for several fields (prior PCI and prior CABG share a sentence): show it once.
      const lines=new Set(rejected.map(r=>'“'+r.draft.source_text+'” was not found word for word in the note, so it was not used.'));
      for(const text of lines) {
        const note=document.createElement('p');
        note.textContent=text;
        details.append(note);
      }
      evidence.append(details);
    }
    section.append(row);
  }
  const foot=document.createElement('div');
  foot.className='priority-actions';
  const submit=form.querySelector('.review-foot button').cloneNode(true);
  submit.type='submit';
  const lower=document.createElement('button');
  lower.type='button';lower.className='detail-link';lower.textContent='Inspect remaining inputs ↓';
  lower.onclick=()=>form.querySelector(':scope > .input-row input,:scope > .input-row select,:scope > .input-row button')?.focus();
  foot.append(lower,submit);section.append(foot);
  form.prepend(section);
  for(const heading of form.querySelectorAll('.input-group')) {
    const next=heading.nextElementSibling;
    if(!next || next.matches('.input-group,.review-foot'))heading.hidden=true;
  }
}
