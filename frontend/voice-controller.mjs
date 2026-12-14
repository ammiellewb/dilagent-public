import {applyVoiceProposal} from './voice-case-store.mjs';
import {voiceClient} from './voice-client.mjs';
import {convertToWav, VoiceRecorder} from './voice-recorder.mjs';

export class VoiceController {
  constructor({readCase, commitCase, actions, onState, recorder = new VoiceRecorder(),
    client = voiceClient, encode = convertToWav, id = () => crypto.randomUUID()}) {
    Object.assign(this, {readCase, commitCase, actions, onState, recorder, client, encode, id});
    this.turn = null;
  }

  publish(status, changes = {}) {
    if (!this.turn) return;
    Object.assign(this.turn, changes, {status});
    this.onState(this.turn);
  }

  identity(turn) {
    return {
      turn_id: turn.turn_id, case_id: turn.case_id, base_revision: turn.base_revision,
      transcript_version: turn.transcript_version,
    };
  }

  isCurrent(turn) {
    if (!turn || this.turn !== turn) return false;
    const current = this.readCase();
    return current?.id === turn.case_id && current.session_id === turn.session_id &&
      current.revision === turn.base_revision;
  }

  begin(sourceKind) {
    if (['requesting_microphone', 'recording', 'encoding'].includes(this.turn?.status)) return null;
    this.cancel();
    const current = this.readCase();
    if (!current) return null;
    this.turn = {
      turn_id: this.id(), case_id: current.id, base_revision: current.revision, session_id: current.session_id,
      transcript_version: 1, raw_transcript: null, transcript: '', source_kind: sourceKind,
      plan: null, proposal: null, result: null, timings: {},
    };
    return this.turn;
  }

  cancel() {
    const previous = this.turn;
    this.turn = null;
    previous?.pending?.abort();
    this.recorder.cancel();
    if (previous?.replay_url) URL.revokeObjectURL(previous.replay_url);
    this.onState(null);
  }

  caseChanged() {
    if (this.turn && !this.isCurrent(this.turn)) this.cancel();
    const current = this.readCase();
    if (this.lastAnswer && (current?.session_id !== this.lastAnswer.session_id ||
        current?.id !== this.lastAnswer.case_id || current?.revision !== this.lastAnswer.base_revision)) this.lastAnswer = null;
  }

  async record() {
    const turn = this.begin('clinician_dictation');
    if (!turn) return;
    this.publish('requesting_microphone');
    try {
      const started = await this.recorder.start({
        onLevel: meter => {
          if (this.isCurrent(turn) && ['requesting_microphone', 'recording'].includes(turn.status)) {
            this.publish('recording', {meter});
          }
        },
        onLimit: () => { if (this.isCurrent(turn)) void this.stop(); },
        onFailure: error => {
          if (this.isCurrent(turn)) {
            this.recorder.cancel();
            this.fail(error, null);
          }
        },
      });
      if (started && this.isCurrent(turn)) this.publish('recording');
    } catch (error) {
      if (this.isCurrent(turn)) this.fail(error, null);
    }
  }

  async stop() {
    const turn = this.turn;
    if (!this.isCurrent(turn) || turn.status !== 'recording') return;
    this.publish('encoding');
    const started = performance.now();
    try {
      const recording = await this.recorder.stop();
      if (!this.isCurrent(turn)) return;
      if (!recording) throw new Error('No audio was recorded. Try again or type the utterance.');
      const wav = await this.encode(recording, this.recorder.maxSeconds);
      if (!this.isCurrent(turn)) return;
      turn.timings.encoding = Math.round(performance.now() - started);
      turn.wav = wav;
      turn.replay_url = URL.createObjectURL(recording);
      await this.transcribe(turn);
    } catch (error) {
      if (this.isCurrent(turn)) this.fail(error, null);
    }
  }

  async transcribe(turn) {
    if (!turn.wav) return;
    const result = await this.request(turn, 'transcribing', (identity, signal) =>
      this.client.transcribe(turn.wav, identity, signal), () => this.transcribe(turn), true);
    if (!result) return;
    this.publish('transcribed', {raw_transcript: result.text, transcript: result.text, wav: null});
    await this.interpret(turn);
  }

  async type(transcript) {
    const turn = this.begin('clinician_typed');
    if (!turn) return;
    turn.transcript = transcript.trim();
    if (turn.transcript) await this.interpret(turn);
    else this.publish('editing');
  }

  edit(transcript = this.turn?.transcript ?? '') {
    const turn = this.turn;
    if (!this.isCurrent(turn) || ['requesting_microphone', 'recording', 'encoding', 'applying'].includes(turn.status)) return;
    turn.pending?.abort();
    turn.request_id = null;
    this.publish('editing', {
      transcript, transcript_version: turn.transcript_version + 1,
      plan: null, proposal: null, result: null, error: null, retry: null,
    });
  }

  async submit() {
    const turn = this.turn;
    if (this.isCurrent(turn) && turn.status === 'editing' && turn.transcript.trim()) await this.interpret(turn);
  }

  async interpret(turn) {
    const snapshot = this.readCase();
    const selection = snapshot.observations.filter(item => item.fact_id).slice(0, 30);
    const prior = this.previousExchange(turn);
    const body = {
      transcript: turn.transcript,
      ...(prior ? {previous_question: prior.question} : {}),
      observations: selection.map(item => ({
        id: item.fact_id,
        label: `Troponin ${item.value} ${item.unit} (${item.taken_at ?? 'unknown'} h collected)`,
      })),
      selected_observation_id: selection.some(item => item.fact_id === snapshot.selected_observation_id)
        ? snapshot.selected_observation_id : null,
    };
    const result = await this.request(turn, 'interpreting', (identity, signal) =>
      this.client.interpret({...identity, ...body}, signal), () => this.interpret(turn));
    if (!result) return;
    turn.plan = result.plan;
    turn.routing_model = result.model;
    turn.routing_fallback = result.fallback;
    switch (result.plan.action) {
      case 'navigate':
        this.publish('navigating');
        this.actions.focus(result.plan.target);
        if (this.isCurrent(turn)) this.publish('complete');
        break;
      case 'clinical_update':
        if (snapshot.can_update === false) {
          this.publish('clarifying', {message: 'Confirm the base chart before reviewing a voice update.'});
        } else {
          await this.propose(turn, body.selected_observation_id);
        }
        break;
      case 'clinical_question':
        if (snapshot.can_update === false) {
          this.publish('clarifying', {message: 'Confirm the chart before asking a question about this case.'});
        } else {
          await this.answer(turn);
        }
        break;
      case 'clarify':
        this.publish('clarifying', {message: result.plan.question, candidates: result.plan.candidate_ids});
        break;
      case 'unsupported':
        this.publish('unsupported', {message: result.plan.reason});
        break;
    }
  }

  async propose(turn, selectedObservation) {
    const snapshot = this.readCase();
    const result = await this.request(turn, 'proposing', (identity, signal) => this.client.propose({
      ...identity, facts: snapshot.facts, transcript: turn.plan.exact_update_text,
      selected_observation_id: selectedObservation, source_kind: turn.source_kind,
    }, signal), () => this.propose(turn, selectedObservation));
    if (!result) return;
    this.publish({review: 'awaiting_review', clarify: 'clarifying', no_change: 'no_change'}[result.status], {
      proposal: result, message: result.message,
    });
  }

  previousExchange(turn) {
    const prior = this.lastAnswer;
    return prior && prior.case_id === turn.case_id && prior.session_id === turn.session_id &&
      prior.base_revision === turn.base_revision && prior.turn_id !== turn.turn_id ? prior : null;
  }

  async answer(turn) {
    const snapshot = this.readCase();
    const prior = this.previousExchange(turn);
    const context = prior ? {previous_question: prior.question, previous_answer: prior.answer} : {};
    const result = await this.request(turn, 'answering', (identity, signal) => this.client.answer({
      ...identity, ...context, question: turn.plan.question, facts: snapshot.facts, risk_probability: snapshot.guideline_probability ?? null,
    }, signal), () => this.answer(turn));
    if (result) {
      this.lastAnswer = {...this.identity(turn), session_id: turn.session_id, question: turn.plan.question,
        answer: result.items.find(item => item.kind === 'answer')?.text ?? null};
      this.publish('answered', {result});
    }
  }

  apply() {
    const turn = this.turn;
    if (!this.isCurrent(turn) || turn.status !== 'awaiting_review') return;
    const snapshot = this.readCase();
    this.publish('applying');
    const result = applyVoiceProposal(snapshot, turn.proposal, turn);
    if (result.status !== 'applied' || !this.commitCase(result.state, snapshot, result.receipt)) {
      if (this.turn === turn) this.fail(new Error('The chart or transcript changed. Review a fresh proposal.'), null);
      return;
    }
    if (this.turn === turn) {
      turn.base_revision = result.state.revision;
      this.publish('applied', {proposal: null, result: result.receipt});
    }
    // Refreshes outlive the voice turn and are fenced by the case revision by the workspace.
    this.actions.refresh(result.state, result.receipt);
  }

  retry() {
    if (this.isCurrent(this.turn) && this.turn.status === 'error' && this.turn.retry &&
        Date.now() >= this.turn.retry_at) return this.turn.retry();
  }

  fail(error, retry) {
    const retryAfter = error.retryAfter ?? 0;
    this.publish('error', {
      error: error.message, retry: error.retryable === false ? null : retry,
      retry_at: Date.now() + retryAfter * 1000, retry_after: retryAfter,
    });
  }

  async request(turn, status, call, retry, audioOnly = false) {
    if (!this.isCurrent(turn)) return null;
    turn.pending?.abort();
    const abort = new AbortController();
    const identity = {...this.identity(turn), request_id: this.id()};
    turn.pending = abort;
    turn.request_id = identity.request_id;
    this.publish(status, {error: null, retry: null, message: null});
    const started = performance.now();
    try {
      const response = await call(identity, abort.signal);
      if (!this.isCurrent(turn) || turn.request_id !== identity.request_id) return null;
      const expected = audioOnly ? ['turn_id', 'request_id'] : Object.keys(identity);
      if (!expected.every(key => response[key] === identity[key])) {
        throw new Error('Response no longer matches this voice request. Retry this step.');
      }
      turn.timings[status] = {
        total_ms: Math.round(performance.now() - started), server_ms: response.elapsed_ms,
      };
      return response;
    } catch (error) {
      if (this.isCurrent(turn) && turn.request_id === identity.request_id && error.name !== 'AbortError') {
        this.fail(error, retry);
      }
      return null;
    } finally {
      if (turn.pending === abort) turn.pending = null;
    }
  }
}
