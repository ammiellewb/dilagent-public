import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createContext,runInContext} from 'node:vm';

const scripts=await Promise.all(['case-data.js','chart.js','chart-priorities.js','revision-review.js'].map(name=>
  readFile(new URL('../'+name,import.meta.url),'utf8')));
function studyCase() {
  const p={id:'fictional',revision:1,confirmed:true,notes:[],input:{age:65,sex:'M',resp_rate_first:null,ecg:null},
    extraction:{facts:[{id:'a',field:'age',value:'64',status:'present',source_text:'64 years'}]},
    temporal:{observations:[{id:'t1',test:'troponin',value:10,unit:'ng/L',takenAt:0,availableAt:1},
      {id:'t2',test:'troponin',value:30,unit:'ng/L',takenAt:2,availableAt:3}]},
    predictedRevision:1,prediction:{model_status:'ready',probability:.25,model:{kind:'mock',version:'test'}}};
  const ctx=createContext({p,structuredClone,workspaceModelStatus:'ready',window:{modelHealth:{model_selection:'mock'}},
    escapeHtml:String,hourLabel:n=>n+' h'});
  scripts.forEach(script=>runInContext(script,ctx));
  return {p,run:code=>runInContext(code,ctx)};
}
test('confirmed comparison retains its original score, distinguishes pending from unchanged and fences stale assessments',()=>{
  const {p,run}=studyCase();
  run('syncConfirmedReview(p)');
  p.revision++;p.prediction=null;p.temporal.observations[1].retraction={reason:'wrong encounter'};
  p.voiceAssessment={case_revision:1,status:'draft',result:{case_revision:1,items:[{kind:'interpretation',text:'Old interpretation'}]}};
  run('syncConfirmedReview(p)');
  assert.match(run('revisionComparison(p)'),/Awaiting scoring/);
  assert.doesNotMatch(run('revisionComparison(p)'),/Old interpretation/);
  p.predictedRevision=2;p.prediction={model_status:'ready',probability:.25,model:{kind:'mock',version:'test'}};
  run('syncConfirmedReview(p)');
  assert.match(run('revisionComparison(p)'),/25.00% · unchanged/);
  assert.equal(p.confirmedReviews.length,2);
  assert.equal(p.confirmedReviews[0].series.length,2);
  assert.equal(p.confirmedReviews[1].series.length,1);
  p.prediction.model.version='different';run('syncConfirmedReview(p)');
  assert.doesNotMatch(run('revisionComparison(p)'),/unchanged/);
  assert.match(run('revisionComparison(p)'),/versions differ/);
});
test('missing and conflicting values rank ahead of current model contributions',()=>{
  const {p,run}=studyCase();
  p.prediction.contributions=[{feature:'trop_log_max',log_odds:2}];
  const priorities=run('chartPriorities(p)');
  assert.equal(priorities.get('age').priority,0);
  assert.equal(priorities.get('respiratory_rate').priority,1);
  assert.equal(priorities.get('troponin').priority,2);
});
test('only reported measurements enter the eligible series at a selected cutoff',()=>{
  const {run}=studyCase();
  assert.equal(run('troponinObservations(p,0).length'),0);
  assert.equal(run('troponinObservations(p,2).map(o=>o.value).join()'),'10');
  assert.equal(run('troponinObservations(p,3).map(o=>o.value).join()'),'10,30');
});

test('archived score cannot appear as the current estimate after model loss',()=>{
  const {p,run}=studyCase();
  run('syncConfirmedReview(p)');
  p.revision++;p.predictedRevision=2;p.prediction={...p.prediction, probability:.6};
  run('syncConfirmedReview(p)');
  p.prediction=null;p.predictedRevision=null;
  const markup=run("workspaceModelStatus='pending';revisionComparison(p)");
  assert.match(markup,/Prediction unavailable/);
  assert.doesNotMatch(markup,/60.00%/);
});
test('driver comparisons use percentage-point differences with the other model terms fixed', () => {
  const {run} = studyCase();
  const {reference, points} = run('driverComparison(.75, Math.log(3), Math.log(3))');
  assert.ok(Math.abs(reference - .5) < 1e-12);
  assert.ok(Math.abs(points - 25) < 1e-12);
  assert.ok(run('driverComparison(.75, -1).points') < 0);
  assert.equal(run('driverComparison(.75, 0).points'), 0);
  assert.equal(run('driverComparison(1, 3)'), null);
  assert.ok(run('driverComparison(1, 12, 12).points') > 49);
});
