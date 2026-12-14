import {invalidateAssessment} from './assessment-state.mjs';

const FACT_FIELDS = ['id', 'field', 'value', 'unit', 'observed_time', 'status', 'source_text'];
const FACT_STATUSES = new Set(['present', 'absent', 'unknown']);

function sameFact(a, b) {
  return Boolean(a && b && FACT_FIELDS.every(key => (a[key] ?? null) === (b[key] ?? null)));
}

function normalize(text) {
  return String(text ?? '').trim().replace(/\s+/g, ' ');
}

function labObservation(operation, old, eventId) {
  const fact = operation.after;
  const value = Number(fact.value);
  if (!/^\d+(?:\.\d+)?$/.test(fact.value) || !Number.isFinite(value) ||
      fact.status !== 'present' || fact.unit !== 'ng/L') return null;
  const takenAt = operation.taken_at ?? old?.taken_at ?? null;
  const availableAt = operation.available_at ?? old?.available_at ?? null;
  if ([takenAt, availableAt].some(time => time !== null && (!Number.isFinite(time) || time < 0)) ||
      (takenAt !== null && availableAt !== null && availableAt < takenAt)) return null;
  return {
    id: old?.id ?? fact.id, fact_id: fact.id, value, unit: fact.unit, taken_at: takenAt,
    available_at: availableAt, source_event_id: eventId, verification: 'clinician_confirmed',
  };
}

// The caller replaces its single case snapshot only when this returns "applied".
export function applyVoiceProposal(state, proposal, turn) {
  const reject = status => ({status, state});
  if (state.id !== proposal.case_id || state.session_id !== turn.session_id ||
      proposal.turn_id !== turn.turn_id || proposal.transcript_version !== turn.transcript_version ||
      proposal.source_text !== turn.transcript) return reject('stale');
  if ((state.applied_proposal_ids ?? []).includes(proposal.proposal_id)) return reject('already_applied');
  if (state.revision !== proposal.base_revision || turn.base_revision !== state.revision) return reject('stale');
  if (proposal.status === 'no_change') return reject('no_change');
  if (proposal.status !== 'review' || proposal.unresolved_fields.length || !proposal.operations.length ||
      !['clinician_typed', 'clinician_dictation'].includes(proposal.source_kind)) return reject('unresolved');

  const facts = new Map(state.facts.map(fact => [fact.id, fact]));
  const observations = new Map(state.observations.map(item => [item.fact_id, item]));
  const touched = new Set();
  const withdrawn = [];
  const transcript = normalize(turn.transcript);
  if (facts.size !== state.facts.length || observations.size !== state.observations.length) return reject('invalid');
  for (const operation of proposal.operations) {
    const {fact_id: id, before, after, kind} = operation;
    const current = facts.get(id);
    if (kind === 'retract_observation') {
      const observation = observations.get(id);
      if (touched.has(id) || !sameFact(current, before) || !observation || current.field !== 'troponin' ||
          !normalize(operation.reason) || !normalize(operation.source_quote) ||
          !transcript.includes(normalize(operation.source_quote))) return reject('conflict');
      touched.add(id);
      withdrawn.push(structuredClone(observation));
      observations.delete(id);
      facts.delete(id);
      continue;
    }
    if (touched.has(id) || after?.id !== id || !after.field || !normalize(after.source_text) ||
        !transcript.includes(normalize(after.source_text)) ||
        !FACT_STATUSES.has(after.status)) return reject('invalid');
    if (kind === 'add_fact') {
      if (current || before != null) return reject('conflict');
    } else if (kind === 'replace_fact') {
      if (!sameFact(current, before) || current.field !== after.field) return reject('conflict');
    } else {
      return reject('invalid');
    }
    if (after.field === 'troponin') {
      const observation = labObservation(operation, observations.get(id), proposal.proposal_id);
      if (!observation) return reject('invalid');
      observations.set(id, observation);
    }
    touched.add(id);
    facts.set(id, {...after});
  }
  const revision = state.revision + 1;
  const impact = proposal.assessment_impact;
  const complete = impact && [...touched].every(id => impact.fact_ids?.includes(id));
  const reason = proposal.operations.map(operation => operation.reason).join(' ').slice(0, 600);
  const change = {from_revision: state.revision, proposal_id: proposal.proposal_id, reason,
    impact: complete ? impact : {domains: [], fact_ids: [...touched], full_review: true}};
  const receipt = {
    id: proposal.proposal_id, revision, kind: proposal.source_kind,
    text: proposal.source_text, raw_transcript: turn.raw_transcript ?? null,
    operations: structuredClone(proposal.operations),
    withdrawn_observations: withdrawn,
  };
  return {
    status: 'applied', receipt,
    state: {
      ...state, revision, facts: [...facts.values()], observations: [...observations.values()],
      source_events: [...(state.source_events ?? []), receipt],
      applied_proposal_ids: [...(state.applied_proposal_ids ?? []), proposal.proposal_id],
      prediction: {...state.prediction, status: 'stale'},
      assessment: invalidateAssessment(state.assessment, state.id, state.revision, revision, change),
    },
  };
}
