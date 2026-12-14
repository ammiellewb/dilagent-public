import {createInterface} from 'node:readline';
import {isDeepStrictEqual} from 'node:util';
import {pathToFileURL} from 'node:url';
import {applyVoiceProposal} from '../frontend/voice-case-store.mjs';
import {previousAssessment} from '../frontend/assessment-state.mjs';
import {VoiceController} from '../frontend/voice-controller.mjs';
import {createVoiceRefresh} from '../frontend/voice-refresh.mjs';

const write = value => process.stdout.write(JSON.stringify(value) + '\n');
const waiting = new Map();
let sequence = 0;
function call(stage, body, baseline = false) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    waiting.set(id, {resolve, reject});
    write({type: 'call', id, stage, body, baseline});
  });
}

const compares = [
  ['operation', op => op.kind], ['target', op => op.fact_id],
  ['field', (_op, fact) => fact.field], ['value', (_op, fact) => fact.value],
  ['unit', (_op, fact) => fact.unit], ['status', (_op, fact) => fact.status],
  ['taken_at', op => op.taken_at], ['available_at', op => op.available_at],
  ['target_taken_at', (op, _fact, state) => state.observations.find(o => o.fact_id === op.fact_id)?.taken_at],
];

export function proposalChecks(expected, proposal, state, action) {
  const checks = {};
  // An interpretation-level clarification is a permitted equivalent when explicitly expected.
  if ('proposal' in expected) {
    checks.proposal = (proposal?.status === expected.proposal ||
      (!proposal && action === 'clarify' && expected.proposal === 'clarify')) &&
      (expected.proposal === 'review' ? proposal?.operations.length === 1 : !proposal?.operations.length);
  }
  const operation = proposal?.operations?.[0];
  for (const [key, read] of compares) {
    if (key in expected) checks[key] = Boolean(operation) &&
      isDeepStrictEqual(read(operation, operation.after ?? operation.before, state), expected[key]);
  }
  return checks;
}

function wrapped(assessment) {
  return {case_id: assessment.case_id, case_revision: assessment.case_revision,
    status: assessment.status === 'ready' ? 'draft' : 'awaiting_review',
    items: assessment.items, result: assessment, error: assessment.error};
}

function analysisBody(state, identity) {
  const assessment = state.assessment;
  return {...identity, facts: state.facts, observations: state.observations,
    previous: (assessment?.change && assessment.previous) || previousAssessment(assessment),
    change: assessment?.change ?? null};
}

async function scenarioRun(scenario, seed) {
  const started = performance.now();
  const events = [];
  const record = (stage, data = {}) => events.push({stage, at_ms: Math.round(performance.now() - started), ...data});
  let state = {...structuredClone(seed), session_id: 'fictional-session', revision: 1, can_update: true};
  const other = {...structuredClone(state), id: 'fictional-switched-patient', session_id: 'switched-session'};
  let current = state;
  let index = 0;
  const id = () => 'request-' + (++index);
  let delayed;
  const gate = new Promise(resolve => { delayed = resolve; });
  let release;
  const releaseGate = new Promise(resolve => { release = resolve; });
  let assessmentDelivered = false;
  const client = Object.fromEntries(['interpret', 'propose', 'answer', 'predict'].map(stage => [
    stage, body => call(stage, body),
  ]));
  client.transcribe = (_blob, identity) => call('transcribe', {
    turn_id: identity.turn_id, request_id: identity.request_id,
  });
  let applyStarted;
  let applyToAssessmentMs;
  const refresh = createVoiceRefresh({
    id, client, readCase: caseId => current.id === caseId ? current : null,
    installDerived(_snapshot, updates) {
      const {assessment, prediction} = updates;
      if (assessment) {
        state.assessment = {...state.assessment, ...assessment};
        if (applyStarted && !['refreshing', 'cancelled'].includes(assessment.status)) {
          applyToAssessmentMs = Math.round(performance.now() - applyStarted);
        }
        record('install_assessment', {status: assessment.status, assessment});
      }
      if (prediction) {
        state.prediction = prediction;
        record('install_prediction', {status: prediction.status});
      }
    },
    async assess({snapshot, identity}) {
      const result = await call('assessment', analysisBody(snapshot, identity));
      if (scenario.fault === 'hold_assessment_through_switch') {
        delayed();
        await releaseGate;
        assessmentDelivered = true;
        record('release_late_response', {case_id: result.case_id, case_revision: result.case_revision});
      }
      return result;
    },
  });
  if (scenario.baseline) {
    try {
      const baseline = await call('assessment', analysisBody(state, {
        case_id: state.id, case_revision: state.revision, analysis_run_id: id(),
      }), true);
      state.assessment = wrapped(baseline);
    } catch {
      record('baseline_unavailable');
    }
  }
  const initial = structuredClone(state);
  record('initial', {snapshot: initial});
  let refreshRun;
  let committed;
  let receipt;
  let replay;
  let focus;
  let reviewMs;
  const controller = new VoiceController({
    id, client, recorder: {cancel() {}}, readCase: () => current,
    commitCase(next, before, accepted) {
      const {session_id, turn_id, transcript_version, base_revision, transcript, raw_transcript} = controller.turn;
      replay = {before: structuredClone(before), proposal: controller.turn.proposal,
        turn: {session_id, turn_id, transcript_version, base_revision, transcript, raw_transcript}};
      state = current = next;
      committed = structuredClone(next);
      receipt = accepted;
      record('commit', {snapshot: committed, receipt: accepted});
      return true;
    },
    onState(turn) {
      if (turn?.status === 'awaiting_review') reviewMs = Math.round(performance.now() - inputStarted);
      if (turn) record(turn.status, {message: turn.message, error: turn.error, retryable: Boolean(turn.retry)});
    },
    actions: {
      focus(target) { focus = target; record('navigation', {target}); },
      refresh(snapshot) { refreshRun = refresh.refresh(snapshot); },
    },
  });
  const inputStarted = performance.now();
  if (scenario.audio) {
    const turn = controller.begin('clinician_dictation');
    turn.wav = true;  // Python sends the actual frozen WAV through production multipart validation.
    await controller.transcribe(turn);
  } else {
    await controller.type(scenario.text);
  }
  const turn = controller.turn;
  const interpreted = turn && {status: turn.status, plan: turn.plan, proposal: turn.proposal,
    result: turn.result, error: turn.error, transcript: turn.transcript, raw_transcript: turn.raw_transcript,
    model: turn.routing_model, fallback: turn.routing_fallback};
  const checks = proposalChecks(scenario.expect, interpreted?.proposal, initial, interpreted?.plan?.action);
  for (const step of scenario.steps) {
    if (step === 'confirm') {
      const eligible = controller.turn?.status === 'awaiting_review' &&
        scenario.expect.intent.includes(interpreted?.plan?.action) && Object.values(checks).every(Boolean);
      record('simulated_clinician_confirmation', {decision: eligible ? 'apply' : 'withheld'});
      if (eligible) {
        applyStarted = performance.now();
        controller.apply();
      }
    } else if (step === 'discard') {
      record('simulated_clinician_discard');
      controller.cancel();
    } else if (step === 'switch_patient' && refreshRun) {
      await Promise.race([gate, refreshRun]);
      refresh.cancel(state.id);
      current = other;
      controller.caseChanged();
      record('simulated_patient_switch', {snapshot: current});
      release();
    }
  }
  await refreshRun;
  record('final', {snapshot: state});
  return {
    initial, committed, final: state, receipt, replay, focus, proposal_checks: checks, events,
    input_to_proposal_ms: reviewMs, apply_to_assessment_ms: applyToAssessmentMs,
    stale_rejected: assessmentDelivered && state.assessment?.status === 'cancelled' && current === other,
    turn: interpreted,
  };
}

export function replayCommit(replay, committed) {
  if (!replay) return {status: 'no_commit'};
  const result = applyVoiceProposal(replay.before, replay.proposal, replay.turn);
  return {status: result.status === 'applied' && isDeepStrictEqual(result.state, committed) ?
    'verified' : 'mismatch'};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const input = createInterface({input: process.stdin});
  input.on('line', line => {
    const message = JSON.parse(line);
    if (message.type === 'result') {
      const {resolve, reject} = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) reject(Object.assign(new Error(message.error.code), message.error));
      else resolve(message.body);
    } else if (message.type === 'replay') {
      write({type: 'replayed', replay: replayCommit(message.replay, message.committed)});
    } else {
      void scenarioRun(message.scenario, message.seed)
        .then(result => write({type: 'complete', result}))
        .catch(error => write({type: 'worker_error', code: error.name}));
    }
  });
}
