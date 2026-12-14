'use strict';

/* Bridges the voice modules to the existing patient objects. No separate patient store. */
const voiceSessions = new WeakMap();
let voiceWorkspace = null;
let voiceRefresh = null;
let voiceModules;
let assessmentTools;

function confirmedVoiceSnapshot(p) {
  if (!p) return null;
  if (!voiceSessions.has(p)) voiceSessions.set(p, crypto.randomUUID());
  const facts = new Map((p.confirmed ? factsOf(p) : []).map(fact => [fact.id, fact]));
  const observations = [];
  if (p.confirmed) {
    for (const item of p.temporal.observations) {
      if (item.retraction || !/troponin/i.test(item.test) || item.kind !== 'Lab' || !Number.isFinite(item.value) ||
          item.value < 0 || (item.unit ?? '').replace(/\s/g, '').toLowerCase() !== 'ng/l') continue;
      const factId = item.factId ?? item.id;
      const source = facts.get(factId);
      const fact = source?.field === 'troponin' && Number(source.value) === item.value ? source : {
        id: factId, field: 'troponin', value: String(item.value), unit: 'ng/L',
        observed_time: Number.isFinite(item.takenAt) ? item.takenAt + ' h' : source?.observed_time ?? null,
        status: 'present', source_text: item.source || 'Clinician-confirmed timeline result.',
      };
      facts.set(factId, fact);
      const timingKnown = !item.fromNote || item.timeStated || Boolean(item.sourceEventId);
      observations.push({id: item.id, fact_id: factId, value: item.value, unit: 'ng/L',
        taken_at: timingKnown ? item.takenAt ?? null : null,
        available_at: timingKnown ? item.availableAt ?? null : null,
        source_event_id: item.sourceEventId ?? null, verification: 'clinician_confirmed'});
    }
  }
  const baseline = p.scoreBaseline ?? {input:p.input, eventCount:p.voiceSourceEvents?.length ?? 0};
  const changes = (p.voiceSourceEvents ?? []).slice(baseline.eventCount);
  const editedIds = [...new Set(changes.flatMap(event => event.operations.map(op => op.fact_id)))];
  const difference = () => Object.fromEntries(Object.entries(p.input ?? {}).filter(([key, value]) =>
    key !== 'troponin_ng_l' && JSON.stringify(value) !== JSON.stringify(p.proposedInput?.[key])));
  return {
    id: p.id, name: p.name, session_id: voiceSessions.get(p), revision: p.revision,
    facts: [...facts.values()], observations, can_update: p.confirmed && !busy.has(p.id),
    selected_observation_id: chartSelection.get(p.id) ?? null,
    reviewed_input: baseline.input, edited_fact_ids: editedIds,
    model_overrides: p.modelOverrides ?? difference(),
    guideline_probability: p.prediction?.model?.kind !== 'mock' && p.confirmed && p.predictedRevision === p.revision && workspaceModelStatus === 'ready' ? p.prediction?.probability : null,
    model_available: workspaceModelStatus === 'ready',
    source_events: p.voiceSourceEvents, applied_proposal_ids: p.appliedVoiceProposals,
    prediction: p.prediction, assessment: p.voiceAssessment,
  };
}

function commitWorkspaceVoice(next, previous, receipt) {
  const p = current();
  if (!p || previous.id !== p.id || p.revision !== previous.revision ||
      voiceSessions.get(p) !== previous.session_id || !p.confirmed || busy.has(p.id)) return false;
  syncConfirmedReview(p);
  p.scoreBaseline ??= {input: structuredClone(p.input), eventCount: p.voiceSourceEvents?.length ?? 0};
  const observationById = new Map(p.temporal.observations.map(o => [o.id, o]));
  const facts = new Map(next.facts.map(f => [f.id, f]));
  const observations = next.observations.map(o => {
    const prior = observationById.get(o.id);
    if (prior && o.source_event_id !== receipt.id) return prior;
    const fact = facts.get(o.fact_id);
    return {...prior, id: o.id, factId: o.fact_id, value: o.value, unit: o.unit, kind: 'Lab',
      test: prior?.test ?? 'hs-troponin', takenAt: o.taken_at, availableAt: o.available_at,
      timeStated: o.available_at !== null || o.taken_at !== null,
      fromNote: o.source_event_id ? false : (prior?.fromNote ?? false), sourceEventId: o.source_event_id,
      source: o.source_event_id === receipt.id ? fact.source_text : prior?.source ?? fact.source_text};
  });
  const replacedRows = new Set(observations.map(o => o.id));
  const withdrawn = new Map((receipt.withdrawn_observations ?? []).map(o => [o.id, o.fact_id]));
  const withdrawalReasons = new Map(receipt.operations.filter(op => op.kind === 'retract_observation')
    .map(op => [op.fact_id, op.reason]));
  const retained = p.temporal.observations.filter(o => !replacedRows.has(o.id)).map(o => withdrawn.has(o.id)
    ? {...o, retraction: {revision: next.revision, proposalId: receipt.id, factId: withdrawn.get(o.id),
      reason: withdrawalReasons.get(withdrawn.get(o.id))}} : o);
  p.temporal.observations = [...retained, ...observations];
  p.temporal.assessments = p.temporal.assessments.filter(a => a.origin !== 'model');
  const chartFacts = new Map(factsOf(p).map(fact => [fact.id, fact]));
  for (const operation of receipt.operations) {
    if (operation.kind === 'retract_observation') chartFacts.delete(operation.fact_id);
    else chartFacts.set(operation.fact_id, facts.get(operation.fact_id));
  }
  p.extraction = {...p.extraction, facts: [...chartFacts.values()]};
  p.voiceSourceEvents = next.source_events;
  p.appliedVoiceProposals = next.applied_proposal_ids;
  p.modelOverrides = next.model_overrides;
  p.revision = next.revision;
  p.reviewedRevision = null;
  p.completed = false;
  p.prediction = null;
  p.predictedRevision = null;
  p.voiceAssessment = next.assessment;
  p.notes.push({type: 'Confirmed voice update', text: receipt.text, revision: p.revision,
    time: new Date().toISOString(), id: receipt.id});
  syncConfirmedReview(p);
  persist();
  return true;
}

function installVoiceDerived(snapshot, patch) {
  const p = patients.find(item => item.id === snapshot.id);
  if (!p || p.revision !== snapshot.revision || voiceSessions.get(p) !== snapshot.session_id) return;
  if (patch.assessment) p.voiceAssessment = {...p.voiceAssessment, ...patch.assessment};
  if (patch.prediction) {
    const state = patch.prediction, score = state.prediction;
    if (score?.model?.version && score.model.version !== window.modelHealth?.model_version) {
      location.reload();
      return;
    }
    p.temporal.assessments = p.temporal.assessments.filter(a => a.origin !== 'model');
    p.prediction = score ?? null;
    p.predictedRevision = score ? p.revision : null;
    if (state.model_input) {
      p.input = state.model_input;
      p.proposedInput = state.model_input;
    }
    if (state.status === 'pending') workspaceModelStatus = 'pending';
    if (state.status === 'ready' && score?.model_status === 'ready') {
      workspaceModelStatus = 'ready';
      const at = 6, known = troponinObservations(p, at);
      p.temporal.assessments.push({id: state.analysis_run_id, at, origin: 'model',
        probability: score.probability, interval: score.interval, prevalence: score.prevalence,
        reason: state.reused ? 'Reused the estimate after verifying model inputs and artifact version.' :
          'Scored the confirmed first-six-hour record.',
        evidenceIds: known.map(o => o.id), evidenceSnapshots: structuredClone(known),
        inputKey: temporalFingerprint(p, at), revision: p.revision});
    }
    p.voicePrediction = state.status;
    p.voicePredictionError = state.error ?? null;
  }
  syncConfirmedReview(p);
  persist();
  if (current() === p) render();
}

function focusVoiceTarget(target) {
  const p = current();
  if (!p) return;
  const destination = {troponin_trend:'overtime', ecg_evidence:'chart', risk_summary:'summary',
    guideline_sources:'assessment', overview:'summary'}[target];
  if (!destination) return;
  if (target === 'troponin_trend') {
    const row = p.temporal.observations.find(item => !item.retraction && /troponin/i.test(item.test));
    if (row) {
      temporalView(p).test = testKey(row);
      temporalView(p).at = 6;
    }
  } else if (target === 'ecg_evidence') {
    const fact = factsOf(p).find(item => item.field.startsWith('ecg_'));
    if (fact) chartSelection.set(p.id, fact.id);
  }
  if (destination === activeTab) render();
  else setTab(destination);
  const selector = {troponin_trend: '#resultTrend', ecg_evidence: '#sourceBody',
    risk_summary: '.reading h2', guideline_sources: '#guidancePanel', overview: '#patientContent'}[target];
  const node = $(selector) ?? $('#patientContent');
  node.tabIndex = -1;
  node.focus();
}

async function refreshEvidenceAssessment({snapshot, identity, signal}) {
  const assessment = snapshot.assessment;
  const previous = assessment?.change && assessment.previous
    ? assessment.previous : assessmentTools.previousAssessment(assessment);
  const response = await fetch('/assessment/refresh', {method: 'POST', headers: {'content-type': 'application/json'}, signal,
    body: JSON.stringify({...identity, facts: snapshot.facts, observations: snapshot.observations, previous,
      change: assessment?.change ?? null})});
  if (!response.ok) throw new Error('Assessment refresh failed. Affected findings remain awaiting review.');
  return response.json();
}

function retryVoiceAssessment(p) {
  if (!p.confirmed) return;
  void loadVoiceWorkspace().then(() => {
    if (current() === p && p.confirmed) return voiceRefresh.refresh(confirmedVoiceSnapshot(p));
  }).catch(() => toast('Voice refresh could not load. Try again.'));
}

function cancelVoiceAssessment(p) {
  voiceRefresh?.cancel(p.id);
}

function startConfirmedAssessment(p) {
  const revision = p.revision;
  void loadVoiceWorkspace().then(() => {
    if (current() !== p || !p.confirmed || p.revision !== revision) return;
    if (p.voiceAssessment?.case_revision !== revision) {
      p.voiceAssessment = assessmentTools.invalidateAssessment(p.voiceAssessment, p.id, revision - 1, revision, null);
      persist();
    }
    return voiceRefresh.refresh(confirmedVoiceSnapshot(p), {prediction: false});
  }).catch(() => toast('Assessment refresh could not start.'));
}

function loadVoiceWorkspace() {
  voiceModules ??= Promise.all([import('./voice-panel.mjs'), import('./voice-refresh.mjs'), import('./assessment-state.mjs')])
    .then(([panel, refresh, tools]) => {
      assessmentTools = tools;
      voiceRefresh ??= refresh.createVoiceRefresh({
        readCase: id => confirmedVoiceSnapshot(patients.find(item => item.id === id)),
        installDerived: installVoiceDerived, assess: refreshEvidenceAssessment,
      });
      return panel;
    }).catch(error => {
      voiceModules = null;
      throw error;
    });
  return voiceModules;
}

function askWorkspaceQuestion(p, text) {
  const workspace = voiceWorkspace;
  if (!workspace || workspace.patient !== p || !p.confirmed) return;
  workspace.question = {text, revision:p.revision};
  workspace.open = true;
  syncWorkspaceVoice(p);
  if (!matchMedia('(min-width: 900px)').matches) workspace.node.scrollIntoView({block:'nearest'});
}
function deliverWorkspaceQuestion(workspace) {
  const question = workspace.question;
  workspace.question = null;
  if (question && workspace.patient.confirmed && workspace.patient.revision===question.revision) {
    workspace.panel.askQuestion(question.text);
  }
}
function syncWorkspaceVoice(p) {
  const persistentButton = $('#workspaceVoiceToggle');
  if (persistentButton) {
    persistentButton.hidden = !p;
    if (!p) {
      persistentButton.onclick = null;
      persistentButton.setAttribute('aria-expanded', 'false');
    }
  }
  if (voiceWorkspace?.patient !== p) {
    if (voiceWorkspace) voiceRefresh?.cancel(voiceWorkspace.patient.id);
    voiceWorkspace?.panel?.destroy();
    const open = activeTab === 'scribe' || (activeTab === 'summary' && globalThis.matchMedia?.('(min-width: 1050px)').matches);
    voiceWorkspace = p ? {patient: p, node: document.createElement('div'), open: Boolean(open)} : null;
    if (voiceWorkspace) voiceWorkspace.node.id = 'physicianVoice';
  }
  if (!voiceWorkspace) return;
  const workspace = voiceWorkspace;
  if (workspace.revision !== p.revision) {
    if (workspace.exchanges) workspace.exchanges.length = 0;
    workspace.revision = p.revision;
  }
  if (activeTab === 'scribe' && workspace.lastTab !== 'scribe') workspace.open = true;
  workspace.lastTab = activeTab;
  const buttons = [$('#openPhysicianVoice'), persistentButton].filter(Boolean);
  const toggle = () => {
    workspace.open = !workspace.open;
    workspace.focusOnMount = workspace.open && !workspace.panel;
    if (!workspace.open) {
      workspace.question = null;
      workspace.panel?.destroy();
      workspace.panel = null;
    }
    syncWorkspaceVoice(p);
    if (workspace.open) {

      workspace.panel?.focusRecord?.();
    } else {
      $('#openPhysicianVoice')?.focus({preventScroll:true});
    }
  };
  for (const button of buttons) {
    button.setAttribute('aria-expanded', String(workspace.open));
    button.onclick = toggle;
  }
  $('#physicianVoiceSlot').append(workspace.node);
  workspace.node.hidden = !workspace.open;
  if (!workspace.open) return;
  if (workspace.panel) {
    workspace.panel.caseChanged();
    deliverWorkspaceQuestion(workspace);
    return;
  }
  if (workspace.loading) return;
  workspace.loading = true;
  workspace.node.textContent = 'Loading voice controls…';
  void loadVoiceWorkspace().then(panel => {
    if (voiceWorkspace !== workspace || !workspace.open) return;
    workspace.panel = panel.mountVoicePanel(workspace.node, {
      exchanges: workspace.exchanges ??= [],
      comparison: revision => current()===p && p.revision===revision ? revisionComparison(p) : '',
      readCase: () => confirmedVoiceSnapshot(current()), commitCase: commitWorkspaceVoice,
      actions: {
        focus: focusVoiceTarget,
        refresh: (_snapshot, receipt) => {
          const patient = current();
          if (patient?.revision === receipt.revision) {
            void voiceRefresh.refresh(confirmedVoiceSnapshot(patient));
          }
        },
      },
    });
    deliverWorkspaceQuestion(workspace);
    if (workspace.focusOnMount) {
      workspace.focusOnMount = false;
      workspace.panel.focusRecord();
    }
  }).catch(() => {
    workspace.node.textContent = 'Voice controls could not load. Close and reopen the panel to retry.';
  }).finally(() => { workspace.loading = false; });
}
