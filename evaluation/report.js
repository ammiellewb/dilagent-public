'use strict';
const run = JSON.parse(document.getElementById('evaluation-data').textContent);
const byId = id => document.getElementById(id);
const create = (tag, text) => {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = String(text);
  return element;
};
const pre = data => create('pre', JSON.stringify(data ?? null, null, 2));
function disclose(label, content) {
  const wrapper = create('details');
  wrapper.append(create('summary', label), content);
  return wrapper;
}
function table(headers, rows) {
  const output = create('table');
  const head = create('tr');
  const header = create('thead');
  headers.forEach(label => head.append(create('th', label)));
  header.append(head);
  const body = create('tbody');
  for (const data of rows) {
    const row = create('tr');
    data.forEach(value => row.append(create('td', value ?? '—')));
    body.append(row);
  }
  output.append(header, body);
  return output;
}

const mode = run.report_mode ?? run.mode;
byId('metadata').textContent = [
  mode, run.label, run.split, run.run_id, run.started_utc, 'commit ' + run.code.commit.slice(0, 9),
  run.code.relevant_dirty ? 'working files differed from Git' : 'committed code',
  'Provider calls ' + run.provider_calls + '/' + run.provider_budget,
].filter(Boolean).join(' · ');
const metric = stats => stats.n ? stats.median_ms + ' ms median (' + stats.range_ms.join('–') +
  ' ms, n=' + stats.n + ')' : 'No samples';
const matrix = Object.entries(run.comparison.models);
byId('comparison').append(create('p', run.comparison.paired_provider_cases +
  ' provider-handled pairs across ' + run.comparison.paired_cases + ' paired scenarios. SDK retries and router fallback disabled.'));
byId('comparison').append(table(['Requested router', 'Passed', 'Actual router intent', 'Local routing', 'Router latency',
  'Audio to proposal', 'Text to proposal', 'Apply to refreshed assessment'], matrix.map(([model, summary]) => [
  model, summary.scenarios_passed + '/' + summary.total,
  summary.actual_model_intents_correct + '/' + summary.actual_model_handled,
  summary.deterministic_handled, metric(summary.router_latency), metric(summary.audio_to_proposal),
  metric(summary.text_to_proposal), metric(summary.apply_to_assessment),
])));
for (const [model, summary] of matrix) byId('configuration').append(disclose(model + ' · counts, failures and timing samples', pre(summary)));
byId('configuration').append(disclose('Run configuration and code identity', pre({
  ...run.config, suite_sha256: run.suite_sha256, code: run.code, replay_code: run.replay_code,
  reruns_run_id: run.reruns_run_id, audio_provenance: run.audio_provenance,
})));

const scenarios = [...new Set(run.results.map(result => result.scenario_id))];
function showScenario(id) {
  const results = run.results.filter(result => result.scenario_id === id);
  const detail = byId('detail');
  detail.replaceChildren();
  const section = create('section');
  section.append(create('h2', id));
  const options = create('select');
  const label = create('label', 'Requested configuration ');
  label.append(options);
  results.forEach((result, index) => options.append(Object.assign(create('option',
    result.requested_model + (result.scores.passed ? ' · pass' : ' · inspect failures')), {value: index})));
  const content = create('div');
  section.append(label, content);
  detail.append(section);
  function showVariant() {
    const result = results[Number(options.value)];
    const actual = result.turn ?? {};
    const badge = create('h3', result.scores.passed ? 'Passed' : 'Failed / unavailable checks');
    badge.className = result.scores.passed ? 'pass' : 'fail';
    content.replaceChildren(badge, create('p', 'Fictional input · ' + result.input_kind + ' · ' + result.started_utc),
      create('p', result.input_kind === 'audio' ? 'ASR: ' + (actual.raw_transcript ?? 'unavailable') : result.scenario.text),
      disclose('Frozen expectations and scripted steps', pre(result.scenario)),
      disclose('Actual intent, proposal, answer or error', pre(actual)),
      table(['Check', 'Outcome'], Object.entries(result.scores.checks).map(([check, pass]) => [check, pass ? 'Pass' : 'Failed'])));

    content.append(create('h3', 'Pipeline timeline'));
    const timeline = table(['Offset', 'Stage', 'Status / detail'], result.events.map(event => [
      event.at_ms + ' ms', event.stage, event.decision ?? event.error ?? event.status ?? event.target ?? '—',
    ]));
    content.append(timeline, create('h3', 'Service attempts, failures and unavailable stages'));
    for (const attempt of result.services) {
      const message = attempt.error?.code ?? attempt.result?.error ?? attempt.status;
      const title = [attempt.stage, attempt.baseline ? 'initial' : '', message, attempt.duration_ms + ' ms',
        attempt.injected ? 'injected fault' : ''].filter(Boolean).join(' · ');
      content.append(disclose(title, pre(attempt)));
    }
    const intended = ['interpret'];
    if (result.input_kind === 'audio') intended.unshift('transcribe');
    if (result.scenario.expect.proposal) intended.push('propose');
    if (result.scenario.expect.answer) intended.push('answer');
    if (result.scenario.steps.includes('confirm')) intended.push('assessment', 'predict');
    const skipped = intended.filter(stage => !result.services.some(service => service.stage === stage &&
      !service.baseline) && !(stage === 'propose' && actual.plan?.action === 'clarify'));
    if (skipped.length) content.append(create('p', 'Stages not reached: ' + skipped.join(', ')));
    content.append(disclose('Committed change, audit receipt and assessment diff', pre({
      receipt: result.receipt, assessment: result.final.assessment?.result?.diff,
      citations: result.final.assessment?.result?.passages, prediction: result.final.prediction ?? null,
    })));
    content.append(create('h3', 'Recorded replay'), create('p',
      'Saved case states only. No provider calls. ' +
      (result.reducer_verification ? 'Shared reducer verification: ' + result.reducer_verification + '.' : '')));
    const frames = result.events.flatMap(event => {
      if (event.snapshot) return [{label: event.stage, state: event.snapshot}];
      if (event.assessment) return [{label: event.stage + ' · ' + event.status, state: event.assessment}];
      return [];
    });
    const controls = create('div');
    controls.className = 'bar';
    const prev = create('button', 'Previous state');
    const next = create('button', 'Next state');
    const seek = Object.assign(create('input'), {type: 'range', min: 0, max: frames.length - 1, value: 0});
    seek.setAttribute('aria-label', 'Recorded replay frame');
    const caption = create('output');
    caption.setAttribute('aria-live', 'polite');
    const panel = create('div');
    function paint() {
      const index = Number(seek.value);
      prev.disabled = index === 0;
      next.disabled = index >= frames.length - 1;
      caption.textContent = (index + 1) + '/' + frames.length + ' · ' + frames[index].label;
      const state = frames[index].state;
      const summary = create('div');
      summary.append(create('p', (state.id ?? state.case_id) + ' · revision ' + (state.revision ?? state.case_revision)));
      if (state.observations) summary.append(create('p', 'Active troponin: ' +
        (state.observations.map(o => o.value + ' ' + o.unit + ' at ' + (o.taken_at ?? 'unknown') + ' h')
          .join(', ') || 'none')));
      const assessment = state.assessment ?? state;
      if (assessment.items) summary.append(table(['Assessment item', 'Review status'],
        assessment.items.map(item => [item.title ?? item.id, item.review_status])));
      panel.replaceChildren(summary, disclose('Recorded state data', pre(state)));
    }
    prev.onclick = () => { seek.stepDown(); paint(); };
    next.onclick = () => { seek.stepUp(); paint(); };
    seek.oninput = paint;
    controls.append(prev, seek, next, caption);
    content.append(controls, panel);
    paint();
    const notes = create('textarea');
    const notesLabel = create('label', 'Manual clinical review notes');
    notesLabel.append(notes);
    const download = create('button', 'Download review note');
    download.onclick = () => {
      const url = URL.createObjectURL(new Blob([JSON.stringify({run_id: run.run_id, scenario_id: id,
        router: result.requested_model, note: notes.value}, null, 2)], {type: 'application/json'}));
      const link = create('a');
      link.href = url;
      link.download = 'fictional-review-note.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    content.append(create('h3', 'Clinical review'), create('p', result.scores.clinical_review), notesLabel, download);
  }
  options.onchange = showVariant;
  showVariant();
}

for (const id of scenarios) {
  const records = run.results.filter(result => result.scenario_id === id);
  const button = create('button', id + ' · ' + records.filter(result => result.scores.passed).length + '/' + records.length);
  button.onclick = () => {
    for (const control of byId('scenarios').children) control.setAttribute('aria-pressed', String(control === button));
    showScenario(id);
  };
  button.setAttribute('aria-pressed', 'false');
  byId('scenarios').append(button);
}
byId('scenarios').firstElementChild?.click();
