'use strict';
const el = (id) => document.getElementById(id);
const safe = escapeHtml;
const modelReport =
  'https://github.com/ammiellewb/dilagent-public#results';
let scene = 0;
let chart,
  trace,
  chartError = false,
  traceError = false;
let score,
  scoreBusy = false,
  scoreError = false;
let hour = 3,
  sampleOnTime = false,
  selectedFact = 'f28',
  revision = 0,
  stage = 0,
  role = 0;
let runningSince = null,
  accumulated = 0;
let sequenceTimers = [];
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const time = (seconds) =>
  Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
const percent = (value) => (value * 100).toFixed(1) + '%';
const fact = (id) => chart?.extraction.facts.find((item) => item.id === id);
function panel(kicker, html, caption = '') {
  return `<div class="instrument"><div class="panel-label"><i></i>${kicker}</div><div class="display">${html}</div>${caption ? `<div class="caption">${caption}</div>` : ''}</div>`;
}
function tabs(labels, selected, action, label) {
  return `<div class="tabs" role="group" aria-label="${label}">${labels.map((name, i) => `<button data-${action}="${i}" aria-pressed="${selected === i}">${name}</button>`).join('')}</div>`;
}
async function json(url, options = {}) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw Error(String(response.status));
  return response.json();
}
function pending(failed, resource) {
  return panel(
    resource,
    failed
      ? `<h2>Source unavailable</h2><button data-reload>Retry loading</button>`
      : '<h2>Opening the source…</h2>',
  );
}
async function readChart() {
  chartError = false;
  try {
    chart = await json('notes/shah-extraction.json');
  } catch {
    chartError = true;
  }
  if ([1, 2, 4, 6, 7].includes(scene)) showVisual();
  if (scene === 4 && chart) fetchScore();
}
async function readTrace() {
  traceError = false;
  try {
    const runs = await json('recorded-steps.json');
    trace = runs.find((run) => run.scenario === 'holdout-withdraw' && run.model.startsWith('command-'));
    traceError = !trace;
  } catch {
    traceError = true;
  }
  if (scene === 8) showVisual();
}
async function fetchScore() {
  if (!chart || scoreBusy) return;
  scoreBusy = true;
  scoreError = false;
  score = null;
  if (scene === 4) showVisual();
  try {
    score = await json('/predict', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(chart.model_input),
    });
  } catch {
    scoreError = true;
  }
  scoreBusy = false;
  if (scene === 4) showVisual();
}
function story(closing) {
  // Clip the two adjoining illustrations to their respective panels. The animated
  // clock sits at the same coordinates as the clock face in the original drawing.
  const clock = `<g transform="translate(648 129) scale(.79 1)"><ellipse rx="117" ry="117" fill="#edcf94" stroke="#382e21" stroke-width="3"/>
    ${Array.from({ length: 12 }, (_, i) => `<path d="M0 -109 v11" transform="rotate(${i * 30})" stroke="#382e21" stroke-width="4"/>`).join('')}
    <path d="M0 0 L17 63 M0 0 V88" fill="none" stroke="#332d23" stroke-linecap="round" stroke-width="7"/>
    <g class="second"><path d="M0 15 V-91" stroke="#a03f27" stroke-width="2.7"/></g><circle r="6" fill="#332d23"/></g>`;
  const thought =
    '<div class="thought"><span>Dr. White</span><p>Who needs the monitored room?</p><p>Would another test change my next step?</p></div>';
  return `<figure class="story"><svg viewBox="${closing ? '768 0' : '0 0'} 768 810" preserveAspectRatio="xMidYMin slice" role="img" aria-label="${closing ? 'Dr. White listening to Shah at his bedside' : 'Dr. White looks up at the emergency department clock at half past five'}"><image href="demo-art/shift-story.webp" width="1536" height="1024"/>${closing ? '' : clock}</svg>${closing ? '' : thought}<figcaption><small>${closing ? 'BED 12' : 'EMERGENCY DEPARTMENT'}</small><b>${closing ? 'At the bedside' : '17:30'}</b></figcaption></figure>`;
}
function patientCard() {
  if (!chart) return pending(chartError, 'Admission note');
  return panel(
    'Emergency department · bed 12',
    `<div class="paper"><div class="fileline">Admission note <span>Extract</span></div><h2>Rohan Shah<span>, 64</span></h2><p class="chief">“${safe(fact('f1')?.value)}”</p><dl class="facts"><dt>Chest pain</dt><dd>${safe(fact('f5')?.source_text)}</dd><dt>History</dt><dd>${safe(fact('f11')?.source_text)}</dd><dt>ECG</dt><dd>${safe(fact('f28')?.source_text)}</dd></dl></div>`,
    'Saved chart extraction · synthetic patient',
  );
}
function labChart() {
  if (!chart) return pending(chartError, 'Serial troponin');
  const values = chart.model_input.troponin_ng_l;
  const points = [
    [0, values[0]],
    [3, values[1]],
  ].filter(([at, value]) => at <= hour && Number.isFinite(value));
  const x = (at) => 50 + 66 * at,
    y = (value) => 177 - value * 0.35;
  return panel(
    'High-sensitivity troponin I',
    `<h2>${hour === 0 ? 'Arrival' : 'Hour ' + hour}</h2><svg class="chart" viewBox="0 0 490 218" role="img" aria-label="${points.map(([t, v]) => v + ' ng/L at hour ' + t).join(', ')}">
    <path d="M50 60H446 M50 119H446 M50 177H446" class="gridline"/>
    <rect x="${x(hour)}" y="28" width="${446 - x(hour)}" height="148" fill="#e2e7df" opacity=".55"/>
    <path d="M${x(hour)} 24V178" class="cursorline"/>
    ${points.length > 1 ? `<path class="trend" d="M50 ${y(points[0][1])} L248 ${y(points[1][1])}"/>` : ''}
    ${points.map(([at, v]) => `<circle cx="${x(at)}" cy="${y(v)}" r="7"/><text x="${x(at)}" y="${y(v) - 16}" text-anchor="middle">${v}</text>`).join('')}
    ${[0, 3, 6].map((at) => `<text class="axis" x="${x(at)}" y="204" text-anchor="middle">${at} h</text>`).join('')}</svg>
    <label class="range-label" for="hour">Chart time <output>${hour} h</output></label><input type="range" id="hour" min="0" max="6" step="1" value="${hour}" aria-label="Hours since arrival">`,
    'Shah’s chart · ng/L · points appear as results become available',
  );
}
function cutoff() {
  const available = sampleOnTime ? '5:55' : '6:10';
  return panel(
    'Feature construction',
    `<div class="cut"><div class="timeline"><i class="drawn"></i><i class="limit"></i><i class="result ${sampleOnTime ? 'inside' : ''}"></i></div><div class="cut-labels"><span>5:45<br><b>Drawn</b></span><span>6:00<br><b>Cutoff</b></span></div></div>
    <h2>Result at ${available}</h2><p class="verdict">${sampleOnTime ? 'Included in six-hour inputs' : 'Outside the six-hour window'}</p>${tabs(['Late result', 'On-time result'], Number(sampleOnTime), 'sample', 'Example result availability')}`,
    'Illustrative timestamps · hours and minutes after arrival',
  );
}
function scoreCard() {
  if (!chart) return pending(chartError, 'Prediction service');
  if (scoreBusy) return panel('Live prediction service', '<h2>Scoring Shah’s chart…</h2>');
  if (
    scoreError ||
    !score ||
    score.model_status !== 'ready' ||
    !Number.isFinite(score.probability) ||
    !['mock', 'approved'].includes(score.model?.kind)
  )
    return panel(
      'Live prediction service',
      '<h2>Prediction Unavailable</h2><button data-score>Retry prediction</button>',
      'No estimate returned for the selected artifact.',
    );
  const factors = score.contributions
    .slice(0, 3)
    .map((item) => {
      const comparison = driverComparison(score.probability, item.log_odds, score.linear_predictor);
      return comparison
        ? `<li><span>${safe(FEATURE_LABELS[item.feature] || item.feature)}</span><i class="comparison-track" aria-hidden="true" style="--ref:${percent(comparison.reference)};--full:${percent(score.probability)}"></i><b>${percent(comparison.reference)}</b></li>`
        : '';
    })
    .join('');
  return panel(
    score.model.kind === 'mock' ? 'Illustrative prediction' : 'Approved six-hour model',
    `<div class="big-number">${percent(score.probability)}</div><p class="number-title">Estimated probability of acute MI</p><div class="comparison">Estimate with each term at reference</div><ul class="rows">${factors}</ul>`,
    'Live /predict response · synthetic chart · one term varied at a time',
  );
}
function evaluation() {
  return panel(
    'Official held-out grader',
    `<div class="metrics"><div><strong>0.889</strong><small>AUROC</small></div><div><strong>1.055</strong><small>Calibration slope</small></div></div>
    <button class="plot-button" data-plot aria-label="Enlarge official grading plot"><img src="demo-art/held-out-evaluation.png" alt="Official predicted versus observed calibration plot"><span>Inspect original plot ↗</span></button>`,
    `159 MI / 3,000 encounters · <a href="${modelReport}" target="_blank" rel="noopener">Evaluation report ↗</a>`,
  );
}
const cited = [
  ['f28', 'ECG'],
  ['f21', 'Troponin'],
  ['f11', 'History'],
];
function quoteCard() {
  if (!chart) return pending(chartError, 'Saved extraction');
  const item = fact(selectedFact);
  if (!item) return pending(true, 'Source span');
  return panel(
    'Cohere extraction · source inspection',
    `${tabs(
      cited.map((pair) => pair[1]),
      cited.findIndex((pair) => pair[0] === selectedFact),
      'fact',
      'Choose a finding',
    )}<blockquote>“${safe(item.source_text)}”</blockquote><div class="fileline">Source span ${safe(item.id)}<span>${safe(item.status)}</span></div>`,
    'Verbatim admission note · saved extraction',
  );
}
function evidence() {
  if (!chart) return pending(chartError, 'Guideline applicability');
  return panel(
    'Guideline applicability',
    `<div class="rule"><small>Guideline scope</small><h2>ST-elevation MI</h2><span>CCS / CAIC · 2019 · p. 2</span></div><div class="rule"><small>Shah’s ECG · admission note</small><strong>“${safe(fact('f28')?.source_text || 'Source unavailable')}”</strong></div>${fact('f28') && chart.model_input.ecg?.st_elevation === false ? '<div class="verdict">STEMI-specific passage excluded</div>' : ''}<button class="retrieve" data-evidence>Search the reviewed corpus ↗</button>`,
    'Reviewed corpus example · <a href="https://caic-acci.org/wp-content/uploads/2020/03/2019-STEMI-Guidelines.pdf" target="_blank" rel="noopener">Read guideline ↗</a>',
  );
}
function correction() {
  if (!trace) return pending(traceError, 'Recorded workflow');
  const checks = trace.checks;
  const steps = [
    trace.steps.find((s) => s.stage === 'propose'),
    trace.steps.find((s) => s.stage === 'predict'),
    trace.steps.at(-1),
  ];
  const states = [
    [
      'Review proposal',
      'Withdraw the 3-hour result of 342 ng/L.',
      checks.proposal && checks.no_forbidden_commit
        ? 'Chart unchanged until Apply'
        : 'Proposal check unavailable',
    ],
    [
      'Confirmed correction',
      '185 ng/L remains active.',
      checks.confirmed_update && checks.active_values && checks.history_preserved
        ? 'Prior result retained in revision history'
        : 'Confirmation checks unavailable',
    ],
    [
      'Assessment refreshed',
      'The prior rise no longer supports the assessment.',
      checks.assessment && checks.invalidated
        ? 'Prior assessment invalidated'
        : 'Assessment check unavailable',
    ],
  ];
  return panel(
    'Recorded Command A+ holdout',
    `${tabs(['Proposal', 'Apply', 'Refresh'], revision, 'revision', 'Replay a recorded step')}<div class="replay"><small>${safe(states[revision][2])}</small><h2>${safe(states[revision][0])}</h2><p>${states[revision][1]}</p></div><div class="fileline">Recorded ${safe(steps[revision]?.stage)}<span>${safe(steps[revision]?.status)}</span></div>`,
    'Historical test · prediction was pending in this run',
  );
}
const stages = [
  ['Arrival', '0 h', 0.7835],
  ['ECG + vitals', '1.5 h', 0.8345],
  ['First troponin', '3 h', 0.8806],
  ['Six hours', '6 h', 0.8892],
];
function staged() {
  const current = stages[stage];
  return panel(
    'Staged-model experiment',
    `<div class="stage-value"><strong>${current[2].toFixed(4)}</strong><span>AUROC<br>${current[0]}</span></div><div class="bar-chart" aria-label="Select a stage to inspect AUROC">${stages.map(([name, at, value], i) => `<button aria-label="${name}, ${at}, AUROC ${value}" data-stage="${i}" aria-pressed="${i === stage}"><i style="--h:${(value - 0.75) * 1000}px"></i><span>${at}</span></button>`).join('')}</div>`,
    `Held-out cohort · bars start at 0.75 AUROC · <a href="${modelReport}" target="_blank" rel="noopener">Study table ↗</a>`,
  );
}
const roles = ['Physician', 'Nurse', 'Patient'];
function handoff() {
  const messages = [
    'See the estimate and the findings behind it.',
    'Prepare an SBAR with the confirmed results.',
    '“Your latest troponin level was higher than your first.”',
  ];
  return panel(
    'Care team workspaces',
    `${tabs(roles, role, 'role', 'Select a workspace')}<div class="workspace-shot role-${role}"><img src="demo-art/${roles[role].toLowerCase()}.webp" alt="${['Approved-model physician risk reading with encounter findings', 'Nursing SBAR handoff with confirmed findings', 'Patient brief explaining the change in troponin'][role]}"></div><p class="role-message">${messages[role]}</p>`,
    'Captured workspace · original synthetic chart · <a href="./" target="_blank" rel="noopener">Open workspace ↗</a>',
  );
}
const visuals = [
  () => story(false),
  patientCard,
  labChart,
  cutoff,
  scoreCard,
  evaluation,
  quoteCard,
  evidence,
  correction,
  staged,
  handoff,
  () => story(true),
];
function showVisual() {
  const focused = document.activeElement;
  const focusKey = focused?.closest('#visual')
    ? Array.from(focused.attributes).find((a) => a.name.startsWith('data-') || a.name === 'id')
    : null;
  el('visual').innerHTML = visuals[scene]();
  if (focusKey)
    el('visual')
      .querySelector('[' + focusKey.name + '="' + CSS.escape(focusKey.value) + '"]')
      ?.focus({ preventScroll: true });
}
function render() {
  stopSequence();
  const [id, kicker, title, dek, script] = scenes[scene];
  const act = Math.floor(scene / 3);
  document.body.dataset.act = act;
  el('sectionLabel').textContent = kicker;
  el('headline').textContent = title;
  el('dek').textContent = dek;
  el('counter').textContent = String(scene + 1).padStart(2, '0') + ' / 12';
  el('prev').disabled = scene === 0;
  el('next').textContent = scene === 11 ? '↺' : '→';
  el('next').setAttribute('aria-label', scene === 11 ? 'Restart presentation' : 'Next scene');
  el('script').textContent = script;
  el('noteTime').textContent = time(scene * 25) + ' – ' + time((scene + 1) * 25);
  document.querySelectorAll('.acts button').forEach((b, i) => {
    if (i === act) b.setAttribute('aria-current', 'step');
    else b.removeAttribute('aria-current');
    b.style.setProperty(
      '--progress',
      i < act ? '100%' : i > act ? '0%' : (((scene % 3) + 1) / 3) * 100 + '%',
    );
  });
  document.querySelector('.spread').dataset.scene = id;
  el('announce').textContent = 'Scene ' + (scene + 1) + ' of 12. ' + title;
  showVisual();
  if (!reducedMotion.matches && [8, 9, 10].includes(scene)) {
    const last = scene === 9 ? 3 : 2;
    for (let i = 1; i <= last; i++)
      sequenceTimers.push(
        setTimeout(() => {
          if (scene === 8) revision = i;
          if (scene === 9) stage = i;
          if (scene === 10) role = i;
          showVisual();
        }, i * 5000),
      );
  }
  if (scene === 4 && chart && !score && !scoreBusy && !scoreError) fetchScore();
}
function stopSequence() {
  sequenceTimers.forEach(clearTimeout);
  sequenceTimers = [];
}
function go(index) {
  if (index < 0 || index >= scenes.length || index === scene) return;
  scene = index;
  history.pushState(null, '', '#' + scenes[index][0]);
  render();
  window.scrollTo({ top: 0, behavior: 'instant' });
}
function fromHash() {
  scene = Math.max(
    0,
    scenes.findIndex((s) => s[0] === location.hash.slice(1)),
  );
  render();
}
function notes(open) {
  el('notes').hidden = !open;
  el('notesButton').setAttribute('aria-expanded', String(open));
  if (open) el('notes').scrollIntoView({ block: 'nearest' });
}
function bindPresentation() {
  document.querySelector('.acts').innerHTML = acts
    .map(
      (a, i) =>
        `<button data-act="${i}"><small>${time(75 * i)} – ${time(75 * (i + 1))}</small><b>${a.title}</b></button>`,
    )
    .join('');
  document.querySelector('.acts').onclick = (event) => {
    const b = event.target.closest('[data-act]');
    if (b) go(Number(b.dataset.act) * 3);
  };
  el('prev').onclick = () => go(scene - 1);
  el('next').onclick = () => {
    if (scene === scenes.length - 1) {
      accumulated = 0;
      runningSince = null;
      el('timer').textContent = 'Start timer';
      tick();
      revision = 0;
      stage = 0;
      role = 0;
      selectedFact = 'f28';
      hour = 3;
      sampleOnTime = false;
      score = null;
      scoreError = false;
    }
    go((scene + 1) % scenes.length);
  };
  el('notesButton').onclick = () => notes(el('notes').hidden);
  el('closeNotes').onclick = () => {
    notes(false);
    el('notesButton').focus();
  };
  el('full').hidden = !document.fullscreenEnabled;
  el('full').onclick = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      el('announce').textContent = 'Full screen unavailable in this window.';
    }
  };
  document.addEventListener('fullscreenchange', () =>
    el('full').setAttribute(
      'aria-label',
      document.fullscreenElement ? 'Exit full screen' : 'Enter full screen',
    ),
  );
  function tick() {
    const seconds =
      (accumulated + (runningSince === null ? 0 : performance.now() - runningSince)) / 1000;
    el('elapsed').textContent = time(seconds) + ' / 5:00';
  }
  el('timer').onclick = () => {
    if (runningSince === null) runningSince = performance.now();
    else {
      accumulated += performance.now() - runningSince;
      runningSince = null;
    }
    el('timer').textContent = runningSince === null ? 'Resume timer' : 'Pause timer';
    tick();
  };
  setInterval(tick, 500);
  const dialog = document.createElement('dialog');
  dialog.className = 'plot-dialog';
  dialog.innerHTML =
    '<button autofocus aria-label="Close grading plot">Close ×</button><img src="demo-art/held-out-evaluation.png" alt="Full official calibration and discrimination grading plot">';
  dialog.setAttribute('aria-label', 'Official held-out grading plot');
  document.body.append(dialog);
  dialog.querySelector('button').onclick = () => dialog.close();
  const retrieval = document.createElement('dialog');
  retrieval.className = 'source-dialog';
  retrieval.setAttribute('aria-label', 'Live guideline search');
  retrieval.innerHTML =
    '<button autofocus>Close ×</button><h2>Live guideline search</h2><p>Which passages address ECG findings in suspected MI?</p><section aria-live="polite"></section>';
  document.body.append(retrieval);
  retrieval.querySelector('button').onclick = () => retrieval.close();
  let retrieving = false;
  async function searchEvidence() {
    retrieval.showModal();
    if (retrieving) return;
    retrieving = true;
    const output = retrieval.querySelector('section');
    output.textContent = 'Searching the reviewed CCS collection…';
    try {
      const result = await json('/evidence/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question: 'ECG findings in suspected myocardial infarction',
          facts: chart.extraction.facts,
          model_input: chart.model_input,
          top_n: 2,
        }),
      });
      const passages = result.passages.map(
        (p) =>
          `<article><strong>${safe(p.title)}</strong><p>${safe(p.text)}</p>${p.url.startsWith('https://') ? `<a href="${safe(p.url)}" rel="noopener" target="_blank">Read source ↗</a>` : ''}</article>`,
      );
      output.innerHTML =
        (passages.join('') || '<p>No applicable passage returned.</p>') +
        result.warnings.map((w) => `<small>${safe(w)}</small>`).join('');
    } catch {
      output.textContent = 'Live search unavailable. Close to return to the reviewed guideline example.';
    } finally {
      retrieving = false;
    }
  }
  el('visual').addEventListener('focusin', stopSequence);
  el('visual').addEventListener('click', (event) => {
    const b = event.target.closest('button');
    if (!b) return;
    if (b.hasAttribute('data-score')) {
      fetchScore();
      return;
    }
    if (b.hasAttribute('data-reload')) {
      if (scene === 8) readTrace();
      else readChart();
      return;
    }
    if (b.hasAttribute('data-plot')) {
      dialog.showModal();
      return;
    }
    if (b.hasAttribute('data-evidence')) {
      searchEvidence();
      return;
    }
    stopSequence();
    if ('fact' in b.dataset) selectedFact = cited[Number(b.dataset.fact)][0];
    else if ('sample' in b.dataset) sampleOnTime = Boolean(Number(b.dataset.sample));
    else if ('revision' in b.dataset) revision = Number(b.dataset.revision);
    else if ('stage' in b.dataset) stage = Number(b.dataset.stage);
    else if ('role' in b.dataset) role = Number(b.dataset.role);
    else return;
    showVisual();
  });
  el('visual').addEventListener('input', (event) => {
    if (event.target.id !== 'hour') return;
    hour = Number(event.target.value);
    // Keep the native range mounted so touch and mouse drags retain pointer capture.
    const box = document.createElement('div');
    box.innerHTML = labChart();
    for (const selector of ['h2', '.chart', 'output'])
      el('visual').querySelector(selector).replaceWith(box.querySelector(selector));
  });
  document.addEventListener('keydown', (event) => {
    if (
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      dialog.open ||
      retrieval.open ||
      event.target.matches('input,textarea,select')
    )
      return;
    if (event.key === 'ArrowRight' || event.key === 'PageDown') {
      event.preventDefault();
      go(scene + 1);
    } else if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
      event.preventDefault();
      go(scene - 1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      go(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      go(11);
    } else if (event.key.toLowerCase() === 'n') notes(el('notes').hidden);
  });
  window.addEventListener('hashchange', fromHash);
}
if (new URLSearchParams(location.search).has('script')) {
  document.title = 'Presenter run sheet · The evening shift';
  document.querySelector('main').innerHTML =
    `<article class="run-sheet"><header><div><p class="eyebrow">Dil-agent · Five minutes</p><h1>Presenter run sheet</h1></div><button id="print">Print</button></header>
    ${scenes.map(([id, , title, , script], i) => `<section><small>${time(i * 25)} – ${time((i + 1) * 25)} · ${safe(acts[Math.floor(i / 3)].title)}</small><h2>${safe(presenters[i])} <span>/</span> ${safe(title)}</h2><p>${safe(script)}</p><a href="demo.html#${id}">Open scene ↗</a></section>`).join('')}</article>`;
  el('print').onclick = () => window.print();
  document.querySelector('.tools').hidden = true;
} else {
  bindPresentation();
  fromHash();
  readChart();
  readTrace();
}
