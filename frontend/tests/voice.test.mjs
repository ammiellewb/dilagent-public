import assert from 'node:assert/strict';
import {test} from 'node:test';
import {applyVoiceProposal} from '../voice-case-store.mjs';
import {VoiceController} from '../voice-controller.mjs';
import {convertToWav, encodeWav, VoiceRecorder} from '../voice-recorder.mjs';
import {createVoiceRefresh} from '../voice-refresh.mjs';

const before = {
  id: 'f1', field: 'ecg_change_chronicity', value: 'unknown if new', unit: '', observed_time: null,
  status: 'unknown', source_text: 'No prior ECG was available.',
};
const comparison = 'A prior ECG was retrieved. The same findings were already present.';
const seedCase = () => ({
  id: 'shah-demo', revision: 4, session_id: 'session', facts: [before], observations: [],
  prediction: {status: 'ready', fingerprint: 'previous'}, assessment: {status: 'reviewed'},
});

function proposal(identity, transcript) {
  return {
    ...identity, proposal_id: 'proposal-1', status: 'review', unresolved_fields: [],
    source_kind: 'clinician_typed', source_text: transcript,
    operations: [{kind: 'replace_fact', fact_id: before.id, before,
      after: {...before, source_text: transcript, value: 'pre-existing', status: 'present'}}],
  };
}

function controllerHarness(client) {
  let snapshot = seedCase(), refreshes = 0, commits = 0, lastFocus = null, next = 1;
  const controller = new VoiceController({
    readCase: () => snapshot,
    commitCase(nextState, expected) {
      if (expected !== snapshot) return false;
      snapshot = nextState;
      commits++;
      return true;
    },
    client, id: () => 'id-' + next++, recorder: {cancel() {}}, onState() {},
    actions: {
      refresh() { refreshes++; },
      focus(target) { lastFocus = target; },
    },
  });
  return {controller, current: () => snapshot, commits: () => commits, refreshes: () => refreshes,
    focused: () => lastFocus, changeCase(nextState) { snapshot = nextState; controller.caseChanged(); }};
}

test('review is read-only; one Apply atomically changes the revision and marks derived results stale', async () => {
  const h = controllerHarness({
    async interpret(body) { return {...body, plan: {action: 'clinical_update', exact_update_text: body.transcript}}; },
    async propose(body) { return proposal(body, body.transcript); },
  });
  await h.controller.type(comparison);
  assert.equal(h.controller.turn.status, 'awaiting_review');
  assert.equal(h.current().revision, 4);
  assert.deepEqual(h.current().facts, [before]);
  h.controller.apply();
  h.controller.apply();
  assert.equal(h.commits(), 1);
  assert.equal(h.refreshes(), 1);
  assert.equal(h.current().revision, 5);
  assert.equal(h.current().facts[0].value, 'pre-existing');
  assert.equal(h.current().source_events[0].operations[0].before.source_text, before.source_text);
  assert.equal(h.current().prediction.status, 'stale');
  assert.equal(h.current().assessment.status, 'awaiting_review');
});

test('a mismatching expected value rejects the whole proposal', () => {
  const seed = seedCase();
  const turn = {session_id: seed.session_id, turn_id: 'one', base_revision: 4, transcript_version: 1, transcript: comparison};
  const p = proposal({...turn, case_id: seed.id}, comparison);
  const extra = {id: 'f2', field: 'ecg_history', value: 'prior ECG', status: 'present', source_text: 'A prior ECG was retrieved.'};
  p.operations.unshift({kind: 'add_fact', fact_id: extra.id, after: extra, before: null});
  p.operations[1].before = {...before, value: 'a different observation'};
  const result = applyVoiceProposal(seed, p, turn);
  assert.equal(result.status, 'conflict');
  assert.strictEqual(result.state, seed);
  assert.deepEqual(seed.facts, [before]);
});

test('out-of-order interpretation responses cannot replace an edited transcript', async () => {
  const requests = [];
  const h = controllerHarness({
    interpret(body) { return new Promise(resolve => requests.push({body, resolve})); },
  });
  const first = h.controller.type('Show me the trend');
  h.controller.edit('Open the ECG evidence');
  const second = h.controller.submit();
  requests[1].resolve({...requests[1].body, plan: {action: 'navigate', target: 'ecg_evidence'}});
  await second;
  requests[0].resolve({...requests[0].body, plan: {action: 'navigate', target: 'troponin_trend'}});
  await first;
  assert.equal(h.focused(), 'ecg_evidence');
  assert.equal(h.controller.turn.transcript_version, 2);
  assert.equal(h.commits(), 0);
});

test('patient switching and explicit cancel fence in-flight answers and discard proposals', async () => {
  let resolveAnswer;
  const h = controllerHarness({
    async interpret(body) { return {...body, plan: {action: 'clinical_question', question: body.transcript}}; },
    answer(body) { return new Promise(resolve => { resolveAnswer = value => resolve({...body, ...value}); }); },
  });
  const previous = h.controller.type('Could his kidney disease explain the troponin?');
  await new Promise(resolve => setImmediate(resolve));
  h.changeCase({...seedCase(), id: 'a-different-patient'});
  resolveAnswer({items: ['stale']});
  await previous;
  assert.equal(h.controller.turn, null);
  h.controller.apply();
  assert.equal(h.commits(), 0);
});

test('an answer cannot commit facts or run a prediction', async () => {
  const h = controllerHarness({
    async interpret(body) { return {...body, plan: {action: 'clinical_question', question: body.transcript}}; },
    async answer(body) { return {...body, items: [], passages: []}; },
  });
  const original = h.current();
  await h.controller.type('Suppose the next troponin were normal');
  h.controller.apply();
  assert.equal(h.controller.turn.status, 'answered');
  assert.strictEqual(h.current(), original);
  assert.equal(h.refreshes(), 0);
});

test('discarding a proposal request fences its late response and Apply', async () => {
  let release;
  const h = controllerHarness({
    async interpret(body) { return {...body, plan: {action: 'clinical_update', exact_update_text: body.transcript}}; },
    propose(body) { return new Promise(resolve => { release = () => resolve(proposal(body, body.transcript)); }); },
  });
  const turn = h.controller.type(comparison);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.controller.turn.status, 'proposing');
  h.controller.cancel();
  release();
  await turn;
  h.controller.apply();
  assert.equal(h.controller.turn, null);
  assert.deepEqual(h.current().facts, [before]);
  assert.equal(h.commits(), 0);
  assert.equal(h.refreshes(), 0);
});

test('only the latest analysis for the confirmed revision may install prediction or draft', async () => {
  let snapshot = seedCase(), sequence = 0;
  const responses = [], assessments = [];
  const refresh = createVoiceRefresh({
    readCase: () => snapshot,
    installDerived: (_state, patch) => { snapshot = {...snapshot, ...patch}; },
    assess: ({identity}) => new Promise(resolve => assessments.push({identity, resolve})),
    id: () => 'run-' + sequence++,
    client: {predict(body) {
      return new Promise(resolve => responses.push({body, resolve}));
    }},
  });
  const old = refresh.refresh(snapshot);
  snapshot = {...snapshot, revision: 5};
  const current = refresh.refresh(snapshot);
  responses[1].resolve({...responses[1].body, status: 'ready', fingerprint: 'current'});
  assessments[1].resolve({...assessments[1].identity, status: 'ready', items: []});
  await current;
  responses[0].resolve({...responses[0].body, status: 'ready', fingerprint: 'outdated'});
  assessments[0].resolve({...assessments[0].identity, status: 'ready', items: [{title: 'Old assessment'}]});
  await old;
  assert.equal(snapshot.prediction.fingerprint, 'current');
  assert.equal(snapshot.assessment.result.analysis_run_id, 'run-1');
  assert.deepEqual(snapshot.assessment.items, []);
  assert.equal(snapshot.revision, 5);
});

test('cancelling a refresh keeps confirmed facts and leaves an explicit retry state', async () => {
  let snapshot = seedCase(), respond, respondAssessment;
  const refresh = createVoiceRefresh({
    readCase: () => snapshot,
    installDerived: (_previous, patch) => { snapshot = {...snapshot, ...patch}; },
    id: () => 'run',
    assess: ({identity}) => new Promise(resolve => {
      respondAssessment = () => resolve({...identity, status: 'ready', items: []});
    }),
    client: {predict(body) {
      return new Promise(resolve => { respond = () => resolve({...body, status: 'ready'}); });
    }},
  });
  const request = refresh.refresh(snapshot);
  refresh.cancel(snapshot.id);
  respond();
  respondAssessment();
  await request;
  assert.equal(snapshot.prediction.status, 'cancelled');
  assert.equal(snapshot.assessment.retryable, true);
  assert.equal(snapshot.assessment.case_revision, 4);
  assert.deepEqual(snapshot.facts, [before]);
  assert.equal(snapshot.revision, 4);
});

test('WAV writes proper PCM lengths, sign, rate and clipping', async () => {
  const data = new DataView(await encodeWav(new Float32Array([-2, 0, 2, -0.25])).arrayBuffer());
  assert.equal(data.getUint32(4, true), 44);
  assert.equal(data.getUint32(24, true), 16000);
  assert.equal(data.getUint32(28, true), 32000);
  assert.equal(data.getUint16(22, true), 1);
  assert.equal(data.getUint32(40, true), 8);
  assert.deepEqual([44, 46, 48, 50].map(i => data.getInt16(i, true)), [-32768, 0, 32767, -8192]);
});

test('conversion downmixes native-rate stereo and resamples to the same duration', async () => {
  let mixed, nativeRate, outputRate, closed = false;
  const nativeFrames = 4800;
  const first = new Float32Array(nativeFrames).fill(0.25);
  const second = new Float32Array(nativeFrames).fill(0.75);
  const audio = {
    AudioContext: class {
      async decodeAudioData(data) {
        assert.equal(data.byteLength, 3);
        return {numberOfChannels: 2, length: nativeFrames, duration: 0.1, sampleRate: 48000,
          getChannelData: i => [first, second][i]};
      }
      async close() { closed = true; }
    },
    OfflineAudioContext: class {
      constructor(channels, frames, rate) {
        assert.equal(channels, 1);
        assert.equal(frames, 1600);
        outputRate = rate;
        this.frames = frames;
      }
      createBuffer(channels, frames, rate) {
        assert.equal(channels, 1);
        assert.equal(frames, nativeFrames);
        nativeRate = rate;
        return {copyToChannel: samples => { mixed = samples; }};
      }
      createBufferSource() { return {connect() {}, start() {}}; }
      async startRendering() { return {getChannelData: () => new Float32Array(this.frames).fill(mixed[0])}; }
    },
  };
  const wav = await convertToWav(new Blob(['abc']), 45, audio);
  const bytes = new DataView(await wav.arrayBuffer());
  assert.equal(nativeRate, 48000);
  assert.equal(outputRate, 16000);
  assert.equal(mixed.at(-1), 0.5);
  assert.equal(bytes.getUint32(40, true), 3200);
  assert.equal(bytes.getInt16(44, true), 16384);
  assert.equal(closed, true);
});

function microphone({deferred = false} = {}) {
  let resolve, stopped = 0, closed = 0, meter = null;
  const stream = {getTracks: () => [{stop() { stopped++; }}]};
  const audio = {
    navigator: {mediaDevices: {getUserMedia() {
      return deferred ? new Promise(callback => { resolve = callback; }) : Promise.resolve(stream);
    }}},
    AudioContext: class {
      state = 'running';
      createAnalyser() { return {fftSize: 4, getFloatTimeDomainData: values => values.fill(0.25)}; }
      createMediaStreamSource() { return {connect() {}}; }
      async close() { this.state = 'closed'; closed++; }
    },
    OfflineAudioContext: class {},
    MediaRecorder: class {
      static isTypeSupported(type) { return type === 'audio/webm;codecs=opus'; }
      constructor(_stream, options) { this.mimeType = options.mimeType; }
      start() {
        this.state = 'recording';
        this.ondataavailable({data: new Blob(['first '], {type: this.mimeType})});
      }
      stop() {
        this.state = 'inactive';
        queueMicrotask(() => {
          this.ondataavailable({data: new Blob(['final word'], {type: this.mimeType})});
          this.onstop();
        });
      }
    },
    requestAnimationFrame() { return 1; }, cancelAnimationFrame() {},
    setTimeout, clearTimeout, performance,
  };
  const recorder = new VoiceRecorder({audio});
  return {
    recorder, start: () => recorder.start({onLevel: value => { meter = value; }, onLimit() {}, onFailure() {}}),
    grant() { resolve(stream); }, stopped: () => stopped, closed: () => closed, meter: () => meter,
  };
}

test('stop includes the final chunk and promptly releases browser capture', async () => {
  const m = microphone();
  await m.start();
  const blob = await m.recorder.stop();
  assert.equal(await blob.text(), 'first final word');
  assert.equal(blob.type, 'audio/webm;codecs=opus');
  assert.equal(m.stopped(), 1);
  assert.equal(m.closed(), 1);
  assert.equal(m.meter().level, 0.25);
});

test('cancel before permission is granted stops any newly granted microphone', async () => {
  const m = microphone({deferred: true});
  const starting = m.start();
  m.recorder.cancel();
  m.grant();
  assert.equal(await starting, false);
  assert.equal(m.stopped(), 1);
  assert.equal(m.closed(), 1);
});
test('follow-ups carry the last grounded exchange only into answers for the same revision', async () => {
  const answers = [];
  const h = controllerHarness({
    async interpret(body) {
      assert.equal(body.previous_answer, undefined);
      return {...body, plan: {action:'clinical_question', question:body.transcript}};
    },
    async answer(body) {
      answers.push(body);
      return {...body, items:[{kind:'answer',text:'Cited response'}], passages:[]};
    },
  });
  await h.controller.type('What does the ECG show?');
  await h.controller.type('What supports that?');
  assert.notEqual(answers[0].turn_id, answers[1].turn_id);
  assert.equal(answers[1].previous_question, answers[0].question);
  assert.equal(answers[1].previous_answer, 'Cited response');
  h.changeCase({...h.current(),revision:5});
  await h.controller.type('What changed?');
  assert.equal(answers[2].previous_answer, undefined);
  assert.equal(h.commits(), 0);
});
