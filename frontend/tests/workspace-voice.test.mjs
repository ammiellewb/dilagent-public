import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {createContext, runInContext} from 'node:vm';
import {applyVoiceProposal} from '../voice-case-store.mjs';
import {invalidateAssessment, previousAssessment} from '../assessment-state.mjs';

const workspaceSource = await readFile(new URL('../workspace-voice.js', import.meta.url), 'utf8');
const comparisonSource = await readFile(new URL('../revision-review.js', import.meta.url), 'utf8');
const chartSource = (await Promise.all(['case-data.js','chart.js'].map(file => readFile(new URL('../'+file, import.meta.url), 'utf8')))).join('\n');
const timelineSource = await readFile(new URL('../timeline.js', import.meta.url), 'utf8');

function fixture() {
  const original = {id: 'ecg1', field: 'ecg_change_chronicity', value: 'unknown if new',
    status: 'unknown', unit: '', observed_time: null, source_text: 'No previous ECG available.'};
  const lab = {id: 'lab1', field: 'troponin', value: '185', status: 'present', unit: 'ng/L',
    observed_time: 'initial', source_text: 'Initial troponin was 185 ng/L.'};
  return {
    id: 'shah-demo', name: 'Mr. Shah', revision: 1, confirmed: true, reviewedRevision: 1,
    extraction: {facts: [original, lab]}, proposedInput: {age: 64}, input: {age: 65}, notes: [],
    temporal: {observations: [{id: 'o1', factId: 'lab1', kind: 'Lab', test: 'hs-troponin',
      unit: 'ng/L', value: 185, takenAt: 0, availableAt: 0, fromNote: true, timeStated: true}],
    assessments: [{origin: 'model', probability: 0.7, at: 6}]},
  };
}

function harness(patient) {
  const button = {attrs: {}, setAttribute(name, value) { this.attrs[name] = value; }};
  const persistent = {attrs: {}, setAttribute(name, value) { this.attrs[name] = value; }};
  const slot = {append(node) { this.node = node; }};
  const lifecycle = {mounts: 0, destroy: 0, persists: 0, cancelled: []};
  const fakePanel = {mountVoicePanel: (_host, options) => {
    lifecycle.mounts++;
    lifecycle.options = options;
    return {destroy: () => { lifecycle.destroy++; }, caseChanged() {}, focusRecord() {}};
  }};
  const fakeRefresh = {createVoiceRefresh: () => ({refresh() {}, cancel(id) { lifecycle.cancelled.push(id); }})};
  const ctx = createContext({
    document: {createElement: () => ({scrollIntoView() {}})}, crypto, structuredClone, Map, WeakMap,
    $: id => ({'#openPhysicianVoice': button, '#workspaceVoiceToggle': persistent, '#physicianVoiceSlot': slot}[id]),
    busy: new Map(), chartSelection: new Map(), activeTab: 'scribe', workspaceModelStatus: 'pending', patient,
    current: () => ctx.patient,
    patients: [patient], factsOf: p => p.extraction.facts, assessmentHelpers: {invalidateAssessment, previousAssessment},
    persist: () => { lifecycle.persists++; }, render() {}, fakePanel, fakeRefresh,
  });
  runInContext(chartSource, ctx);
  runInContext(comparisonSource,ctx);
  runInContext(workspaceSource.replace("import('./voice-panel.mjs')", 'Promise.resolve(fakePanel)')
    .replace("import('./voice-refresh.mjs')", 'Promise.resolve(fakeRefresh)')
    .replace("import('./assessment-state.mjs')", 'Promise.resolve(assessmentHelpers)'), ctx);
  return {ctx, button, persistent, slot, lifecycle};
}

test('Visit Scribe mounts physician voice, keeps it for same-patient tab changes, and discards it when leaving', async () => {
  const h = harness(fixture());
  runInContext('syncWorkspaceVoice(patient)', h.ctx);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.button.attrs['aria-expanded'], 'true');
  assert.equal(h.slot.node.id, 'physicianVoice');
  assert.equal(h.lifecycle.mounts, 1);
  assert.equal(h.lifecycle.options.readCase().id, 'shah-demo');
  runInContext("activeTab = 'overtime'; syncWorkspaceVoice(patient);", h.ctx);
  assert.equal(h.lifecycle.mounts, 1);
  runInContext('syncWorkspaceVoice(null)', h.ctx);
  assert.equal(h.lifecycle.destroy, 1);
});

test('the pinned voice control mounts a fresh turn for the new patient', async () => {
  const first = fixture(), h = harness(first);
  const second = {...fixture(), id: 'okafor-variant', name: 'Ms. Okafor'};
  runInContext('syncWorkspaceVoice(patient)', h.ctx);
  await new Promise(resolve => setImmediate(resolve));
  h.ctx.patient = second;
  runInContext("activeTab = 'assessment'; syncWorkspaceVoice(patient);", h.ctx);
  assert.equal(h.lifecycle.destroy, 1);
  assert.deepEqual(h.lifecycle.cancelled, [first.id]);
  assert.equal(h.persistent.hidden, false);
  assert.equal(h.persistent.attrs['aria-expanded'], 'false');
  h.persistent.onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.lifecycle.mounts, 2);
  assert.equal(h.lifecycle.options.readCase().name, 'Ms. Okafor');
  assert.equal(h.persistent.attrs['aria-expanded'], 'true');
  runInContext('syncWorkspaceVoice(null)', h.ctx);
  assert.equal(h.persistent.hidden, true);
});

test('applying a reviewed ECG comparison updates the existing chart and keeps unrelated measurements', () => {
  const patient = fixture();
  const h = harness(patient);
  const previous = runInContext('confirmedVoiceSnapshot(patient)', h.ctx);
  const transcript = 'The same findings were already present on the prior ECG.';
  const plan = {case_id: patient.id, base_revision: 1, transcript_version: 1, turn_id: 't1',
    proposal_id: 'p1', status: 'review', source_kind: 'clinician_dictation', source_text: transcript,
    unresolved_fields: [], operations: [{kind: 'replace_fact', fact_id: 'ecg1',
      before: patient.extraction.facts[0], after: {...patient.extraction.facts[0], status: 'present',
        value: 'pre-existing', source_text: transcript}}]};
  const turn = {session_id: previous.session_id, base_revision: 1, transcript_version: 1,
    turn_id: 't1', raw_transcript: transcript, transcript};
  const {state, receipt} = applyVoiceProposal(previous, plan, turn);
  Object.assign(h.ctx, {state, receipt, previous});
  const observation = patient.temporal.observations[0];
  assert.equal(runInContext('commitWorkspaceVoice(state, previous, receipt)', h.ctx), true);
  assert.equal(runInContext('commitWorkspaceVoice(state, previous, receipt)', h.ctx), false);
  assert.equal(patient.revision, 2);
  assert.equal(patient.reviewedRevision, null);
  assert.strictEqual(patient.temporal.observations[0], observation);
  assert.equal(patient.extraction.facts[0].value, 'pre-existing');
  assert.equal(patient.notes[0].text, transcript);
  assert.equal(patient.modelOverrides.age, 65);
  assert.equal(patient.prediction, null);
  assert.equal(patient.voiceAssessment.status, 'awaiting_review');
});

test('withdrawal archives the original observation and synchronously invalidates only its assessment dependencies', () => {
  const patient = fixture();
  const repeat = {id: 'repeat', field: 'troponin', value: '342', status: 'present', unit: 'ng/L',
    observed_time: '3 hours', source_text: 'Repeat troponin I 342 ng/L at 3 hours.'};
  const repeatObservation = {id: 'repeat-observation', factId: 'repeat', value: 342, unit: 'ng/L',
    test: 'hs-troponin', kind: 'Lab', takenAt: 3, availableAt: 3, fromNote: true, timeStated: true};
  patient.extraction.facts.push(repeat);
  patient.temporal.observations.push(repeatObservation);
  patient.temporal.assessments.push({id: 'clinician', origin: 'clinician', at: 3, evidenceIds: [repeatObservation.id]});
  const item = (id, domains, supporting_fact_ids, text) => ({id, dependency_domains: domains, supporting_fact_ids,
    text, review_status: 'clinician_reviewed', case_revision: 1});
  patient.voiceAssessment = {case_id: patient.id, case_revision: 1, result: {
    case_id: patient.id, case_revision: 1, collection_version: 'test', domain_fingerprints: {},
    items: [item('troponin-trend', ['troponin'], ['lab1', 'repeat'], '+157 ng/L'),
      item('ecg-observations', ['ecg'], ['f1'], 'ECG comparison unknown')],
  }};
  const h = harness(patient);
  const previous = runInContext('confirmedVoiceSnapshot(patient)', h.ctx);
  const transcript = 'Withdraw the 342 ng/L troponin result because it belongs to the wrong encounter.';
  const operation = {kind: 'retract_observation', fact_id: 'repeat', before: repeat,
    reason: 'it belongs to the wrong encounter', source_quote: transcript};
  const proposal = {case_id: patient.id, base_revision: 1, transcript_version: 1, turn_id: 'withdraw',
    proposal_id: 'wrong-encounter', status: 'review', source_kind: 'clinician_dictation', source_text: transcript,
    unresolved_fields: [], operations: [operation], assessment_impact: {
      domains: ['troponin'], fact_ids: ['repeat'], full_review: false,
    }};
  const turn = {session_id: previous.session_id, base_revision: 1, transcript_version: 1,
    turn_id: 'withdraw', raw_transcript: transcript, transcript};
  const {state, receipt} = applyVoiceProposal(previous, proposal, turn);
  assert.equal(previous.observations.length, 2);
  Object.assign(h.ctx, {state, receipt, previous});
  assert.equal(runInContext('commitWorkspaceVoice(state, previous, receipt)', h.ctx), true);
  assert.deepEqual([...runInContext('confirmedVoiceSnapshot(patient).observations.map(o => o.value)', h.ctx)], [185]);
  assert.equal(patient.extraction.facts.some(f => f.id === 'repeat'), false);
  assert.equal(patient.voiceSourceEvents[0].operations[0].before.value, '342');
  const history = patient.temporal.observations.find(o => o.id === 'repeat-observation');
  assert.equal(history.value, 342);
  assert.equal(history.retraction.reason, operation.reason);
  assert.equal(patient.voiceAssessment.items[0].review_status, 'awaiting_review');
  assert.equal(patient.voiceAssessment.items[1].review_status, 'clinician_reviewed');
  runInContext(timelineSource, h.ctx);
  assert.equal(runInContext('latestTemporalAssessment(patient)', h.ctx), null);
  assert.equal(patient.temporal.assessments[0].id, 'clinician');
  runInContext(`installVoiceDerived(confirmedVoiceSnapshot(patient), {
    assessment: {status: 'error', error: 'Synthetic transport failure'}
  })`, h.ctx);
  assert.equal(patient.voiceAssessment.items[0].review_status, 'awaiting_review');
  assert.equal(patient.voiceAssessment.items[1].review_status, 'clinician_reviewed');
});

test('missing approved model hides a previously cached model estimate', () => {
  const patient = fixture();
  const ctx = createContext({patient, workspaceModelStatus: 'pending'});
  runInContext(chartSource, ctx);
  runInContext(timelineSource, ctx);
  assert.equal(runInContext('latestModelAssessment(patient)', ctx), null);
  assert.equal(runInContext('latestTemporalAssessment(patient)', ctx), null);
  assert.equal(runInContext('riskStateText(patient)[0]', ctx), 'Prediction unavailable');
});

test('retry keeps the correction baseline when a provider failed after invalidation', async () => {
  const h = harness(fixture());
  const previous = {case_revision: 1};
  h.ctx.request = {identity: {}, snapshot: {facts: [], observations: [], assessment: {previous,
    result: {case_revision: 2}, change: {reason: 'wrong encounter'}}}};
  let posted;
  h.ctx.fetch = async (_path, init) => {
    posted = JSON.parse(init.body);
    return {ok: true, json: () => ({})};
  };
  await runInContext('refreshEvidenceAssessment(request)', h.ctx);
  assert.deepEqual(posted.previous, previous);
  assert.equal(posted.change.reason, 'wrong encounter');
});

test('unknown or late lab availability is not inferred for scoring', () => {
  const patient = fixture();
  patient.id = 'other-case';
  patient.extraction.facts = [
    {id: 'late', field: 'troponin', status: 'present', value: '100', unit: 'ng/L',
      observed_time: '2 hours', source_text: 'Troponin 100 ng/L collected at 2 hours and reported at 8 hours.'},
    {id: 'unknown', field: 'troponin', status: 'present', value: '200', unit: 'ng/L',
      observed_time: '3 hours', source_text: 'Troponin 200 ng/L collected at 3 hours.'},
    {id: 'inside', field: 'troponin', status: 'present', value: '300', unit: 'ng/L',
      observed_time: '4 hours', source_text: 'Troponin 300 ng/L collected at 4 hours and reported at 6 hours.'},
  ];
  const ctx = createContext({patient, workspaceModelStatus: 'pending'});
  runInContext(chartSource, ctx);
  runInContext('buildTemporal(patient)', ctx);
  assert.equal(patient.temporal.observations.find(o => o.factId === 'late').availableAt, 8);
  assert.equal(patient.temporal.observations.find(o => o.factId === 'unknown').availableAt, null);
  assert.equal(runInContext('troponinObservations(patient).map(o => o.value).join(",")', ctx), '300');
});

test('rereading the original note cannot restore a withdrawn result or erase a different measurement', () => {
  const patient = fixture();
  const old = {id: 'old', field: 'troponin', value: '342', unit: 'ng/L', observed_time: '3 hours',
    status: 'present', source_text: 'Troponin I 342 ng/L'};
  patient.voiceSourceEvents = [{operations: [{kind: 'retract_observation', before: old}]}];
  const extracted = [{...old, id: 'read-again'}, {...old, id: 'separate', observed_time: '5 hours'}];
  const ctx = createContext({patient, extracted});
  runInContext(chartSource, ctx);
  assert.equal(runInContext('keepActiveFacts(patient, extracted).map(f => f.id).join(",")', ctx), 'separate');
});
