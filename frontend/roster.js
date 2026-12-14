'use strict';
/* Roster prioritisation: time since arrival (0 → 6 h window), repeat troponin timer,
   "new result, not yet seen" flags, and sorting by the current estimate.

   Everything here is read "as of now": a result or model score is visible on the roster
   only once its time (hours after arrival) has passed. A flag stays on a patient until
   someone opens their record. Loaded before app.js; uses helpers from chart.js and timeline.js. */

/* Clock, time since arrival and repeat-troponin timing live in case-data.js (shared with the care views). */
const visibleAssessment = (p, h) => modelAssessments(p).filter(a => a.at <= (h ?? WINDOW_HOURS)).at(-1) || null;
function rosterState(p, h) {
  const a = visibleAssessment(p, h);
  return {tropIds: visibleTroponins(p, h).map(o => o.id), assessmentId: a?.id || null, probability: a?.probability ?? null, revision: p.revision};
}
const stateKey = s => JSON.stringify([s.tropIds, s.assessmentId, s.revision]);

/* Called whenever a record is on screen: whatever is visible now counts as seen. */
function markSeen(p) {
  if (!p) return;
  const escIds = escalationsFor(loadNursing(), p.id).map(e => e.id);
  if (escIds.some(id => !p.escalationsSeen?.includes(id))) { p.escalationsSeen = escIds; persist(); }
  const s = rosterState(p, elapsedHours(p));
  if (p.seen && stateKey(p.seen) === stateKey(s)) return;
  p.seen = {...s, at: new Date(nowMs()).toISOString()};
  persist();
}

/* null, or {kind, text} for the roster flag. */
function rosterFlag(p, h) {
  if (!p.seen) return {kind: 'unseen', text: 'Not yet opened'};
  const s = rosterState(p, h);
  if (stateKey(s) === stateKey(p.seen)) return null;
  const parts = [];
  const fresh = visibleTroponins(p, h).filter(o => !p.seen.tropIds.includes(o.id));
  if (fresh.length) parts.push('New troponin ' + fresh.map(o => numberLabel(o.value)).join(', ') + ' ng/L');
  if (s.probability !== null && p.seen.probability !== null && Math.abs(s.probability - p.seen.probability) >= 0.005)
    parts.push(`score ${pct(p.seen.probability)} → ${pct(s.probability)}`);
  else if (s.probability !== null && p.seen.probability === null) parts.push(`scored ${pct(s.probability)}`);
  if (!parts.length) parts.push('Chart updated');
  return {kind: 'new', text: parts.join(' · ') + ' · not yet seen'};
}

function windowCell(p, h) {
  if (h === null) return '<span class="muted">Arrival time unknown</span>';
  const left = WINDOW_HOURS - h, cls = h >= WINDOW_HOURS ? 'closed' : left <= 1 ? 'late' : '';
  return `<div class="win ${cls}"><div class="win-top"><strong>${minutesLabel(h)}</strong><small>${h >= WINDOW_HOURS ? '6 h window closed' : minutesLabel(left) + ' left'}</small></div>
    <div class="win-bar" role="progressbar" aria-label="Time since arrival" aria-valuemin="0" aria-valuemax="6" aria-valuenow="${Math.min(h, 6).toFixed(1)}" aria-valuetext="${minutesLabel(h)} of 6 hours"><i style="width:${Math.min(100, h / WINDOW_HOURS * 100)}%"></i><span class="win-mark" title="3 h: repeat troponin"></span></div></div>`;
}
function repeatCell(p, h) {
  const r = repeatStatus(p, h);
  const first = visibleTroponins(p, h)[0];
  const baseline = first ? 'First: ' + numberLabel(first.value) + ' ng/L' : 'First result pending';
  if (r.state === 'done') {
    const delta = r.values.at(-1) - r.values[0];
    return `<span class="trop done">${r.values.map(numberLabel).join(' → ')} ng/L</span><small class="cell-sub">Change: ${delta > 0 ? '+' : ''}${numberLabel(delta)} ng/L</small>`;
  }
  if (r.state === 'processing') return `<span class="trop due">Repeat pending</span><small class="cell-sub">${baseline}</small>`;
  if (r.state === 'due') return `<span class="trop due">◷ Due in ${minutesLabel(r.dueIn)}</span><small class="cell-sub">${baseline}${r.estimate ? ' · estimated' : ''}</small>`;
  if (r.state === 'overdue') return `<span class="trop overdue">! Overdue ${minutesLabel(r.dueIn)}</span><small class="cell-sub">${r.estimate ? 'Estimated from arrival · chart not pulled' : baseline}</small>`;
  if (r.state === 'missed') return `<span class="trop overdue">Not repeated</span><small class="cell-sub">Within the 6 h window</small>`;
  if (r.state === 'none') return `<span class="trop none">Not measured</span><small class="cell-sub">No troponin on the chart</small>`;
  return '<span class="muted">—</span>';
}
function rosterRiskCells(p, hours) {
  const a = visibleAssessment(p, hours);
  let percentage = '', level = 'Not scored', tone = 'neutral', reason = 'No current score';
  if (scoreIsCurrent(p) && a && a.revision === p.revision && Number.isFinite(a.probability) && !hasWithdrawnEvidence(p, a)) {
    const category = assessmentCategory(a);
    level = {high: 'High risk', intermediate: 'Medium risk', low: 'Low risk'}[category] || 'Cut-offs not set';
    tone = category === 'unassessed' ? 'neutral' : category;
    percentage = pct(a.probability, 1);
    reason = a.mainReason;
    if (!reason && a === latestModelAssessment(p)) reason = mainRiskReason(p.prediction);
    if (!reason) {
      // Earlier saved assessments carry their ranked drivers in the timeline explanation.
      const first = /Largest contributions: ([^↑↓]*?) ([↑↓])/.exec(a.reason || '');
      reason = first ? first[1] + (first[2] === '↑' ? ' raises the estimate.' : ' lowers the estimate.') : 'No driver available';
    }
  } else if (!p.confirmed) {
    reason = p.extraction ? 'Awaiting chart confirmation' : 'Awaiting chart extraction';
  } else if (workspaceModelStatus !== 'ready') {
    reason = 'Model unavailable';
  }
  return `<td>${percentage ? `<strong class="roster-risk-percent">${percentage}</strong>` : ''}<span class="badge ${tone}">${level}</span><span class="risk-reason">${escapeHtml(reason)}</span></td>`;
}
/* Vitals a nurse recorded in the nurse view (nursing store). Shown as a flag only: they never change the
   chart or the model input. A call-level red flag is shown in red. */
/* Inside the case: the latest nurse escalation, so opening the patient (which clears the roster flag) never hides it. */
function nurseEscalationStrip(p) {
  const e = escalationsFor(loadNursing(), p.id).at(-1);
  if (!e) return '';
  return `<section class="nurse-escalation" role="note"><b>Nurse escalation · ${escapeHtml(clock(e.at))}</b><span>${escapeHtml(e.flagText)} · ${escapeHtml(e.trigger)}</span><details><summary>Nurse’s note</summary><p>${escapeHtml(e.note)}</p></details></section>`;
}
function nurseFlagMarkup(p) {
  const s = typeof nursingSummary === 'function' ? nursingSummary(p) : null;
  if (!s) return '';
  const tip = s.escalation ? `${s.escalation.flagText} · ${s.escalation.trigger}${s.escalation.note ? '\n' + s.escalation.note : ''}` : s.flag ? s.flag.text + ' · ' + s.flag.trigger : 'Recorded in the nurse view';
  return `<span class="roster-flag nurse ${s.level || 'clear'}" title="${escapeHtml(tip)}"><span class="flag-dot" aria-hidden="true"></span>${escapeHtml(s.text)}</span>`;
}
/* A nurse escalation sent from the nurse view: a toast in any open physician tab, and the roster flag. */
let seenEscalations = new Set((loadNursing().escalations || []).map(x => x.id));
window.addEventListener('storage', e => {
  if (e.key !== NURSING_KEY) return;
  for (const x of loadNursing().escalations || []) {
    if (seenEscalations.has(x.id)) continue;
    seenEscalations.add(x.id);
    const p = patients.find(q => q.id === x.patientId);
    if (p && typeof toast === 'function') toast(`Nurse escalation · ${p.name}: ${x.flagText.replace(/:.*$/, '')} (${x.trigger})`);
  }
  if (typeof renderRows === 'function' && view === 'patients' && !selectedId && document.getElementById('directoryRows')) renderRows();
});
function flagMarkup(f) {
  return f ? `<span class="roster-flag ${f.kind}"><span class="flag-dot" aria-hidden="true"></span>${escapeHtml(f.text)}</span>` : '';
}

/* What the patient has told us, as a sort key only: it never changes the model's estimate.
   3: severe pain or a warning sign by text, voice or note · 2: pain rising, or no reply to check-ins
   1: a flag from the bedside survey (feels worse, chest pain now, breathless, faint) · 0: nothing reported. */
function patientConcern(p) {
  const flags = p.painCheck?.flags || [];
  if (flags.some(f => /^(Severe|Said by voice|In their note)/.test(f))) return 3;
  if (flags.length) return 2;
  const s = (p.patientSurveys || []).at(-1);
  return s?.flags?.length ? 1 : 0;
}

/* Sorting */
const ROSTER_SORTS = [['estimate', 'Highest estimate'], ['new', 'New results first'], ['patient', 'Patient concerns first'], ['troponin', 'Repeat troponin due'], ['window', 'Longest since arrival']];
let rosterSort = 'estimate';
function sortRoster(rows) {
  const h = new Map(rows.map(p => [p.id, elapsedHours(p)]));
  const est = p => visibleAssessment(p, h.get(p.id))?.probability ?? -1;
  const fresh = p => ({new: 2, unseen: 1}[rosterFlag(p, h.get(p.id))?.kind] || 0);
  const due = p => { const r = repeatStatus(p, h.get(p.id)); return r.state === 'overdue' ? -1000 + r.dueIn : r.state === 'due' ? r.dueIn : 1000; };
  const since = p => h.get(p.id) ?? -1;
  const cmp = {
    patient: (a, b) => patientConcern(b) - patientConcern(a) || est(b) - est(a),
    estimate: (a, b) => est(b) - est(a) || fresh(b) - fresh(a) || since(b) - since(a),
    new: (a, b) => fresh(b) - fresh(a) || est(b) - est(a),
    troponin: (a, b) => due(a) - due(b) || est(b) - est(a),
    window: (a, b) => since(b) - since(a),
  }[rosterSort];
  return rows.slice().sort(cmp);
}

/* Live updates: re-draw the roster rows every 30 s and announce new flags once. */
const announced = new Set();
function announceNewResults() {
  let count = 0;
  patients.forEach(p => {
    if (!isOnActiveRoster(p) || p.id === selectedId) return;
    const f = rosterFlag(p, elapsedHours(p));
    if (f?.kind !== 'new') return;
    const key = p.id + '|' + f.text;
    if (announced.has(key)) return;
    announced.add(key);
    toast(`${p.name}: ${f.text}`);
    count++;
  });
  return count;
}
function tickRoster() {
  if (view === 'patients' && !selectedId && document.getElementById('directoryRows') && !document.activeElement?.matches?.('[data-care-status]')) renderRows();
  announceNewResults();
  queueWatch();
  const hc = document.getElementById('hdrClock'), sp = selectedId && patients.find(x => x.id === selectedId);
  if (hc && sp) hc.innerHTML = hdrClockText(sp);
}
setInterval(tickRoster, 30000);

/* Collapsible sidebar (wide screens only; on narrow screens the sidebar is already a top bar). */
const sidebarKey = 'better-sidebar-collapsed';
function setSidebarCollapsed(collapsed) {
  document.body.classList.toggle('sb-collapsed', collapsed);
  const b = document.getElementById('toggleSidebar');
  if (b) { b.setAttribute('aria-expanded', String(!collapsed)); b.setAttribute('aria-label', collapsed ? 'Expand sidebar' : 'Collapse sidebar'); b.title = (collapsed ? 'Expand sidebar' : 'Collapse sidebar') + ' ( [ )'; }
  try { localStorage.setItem(sidebarKey, collapsed ? '1' : '0'); } catch {}
}
document.addEventListener('DOMContentLoaded', () => {
  let collapsed = false;
  try { collapsed = localStorage.getItem(sidebarKey) === '1'; } catch {}
  setSidebarCollapsed(collapsed);
  document.getElementById('toggleSidebar')?.addEventListener('click', () => setSidebarCollapsed(!document.body.classList.contains('sb-collapsed')));
  document.addEventListener('keydown', e => {
    if (e.key !== '[' || e.metaKey || e.ctrlKey || e.altKey || e.target.closest('input,textarea,select,[contenteditable]')) return;
    setSidebarCollapsed(!document.body.classList.contains('sb-collapsed'));
  });
});

/* ---- ED board: what to do next for each patient ---- */
/* urgency: now (act now) · soon (within ~30 min) · wait (scheduled) · info (working) · done */
function nextAction(p, h) {
  if (busy.has(p.id)) return {label: 'Updating chart', tab: 'chart', urgency: 'info'};
  if (p.completed) return {label: 'Encounter saved', tab: 'encounter', urgency: 'done'};
  const f = rosterFlag(p, h), r = repeatStatus(p, h), left = h === null ? null : WINDOW_HOURS - h;
  if (!p.extraction) return {label: 'Pull chart', tab: 'chart', urgency: h > 0.5 ? 'now' : 'soon'};
  if (!p.confirmed) return {label: 'Confirm chart', tab: 'chart', urgency: 'now'};
  if (f?.kind === 'new') return {label: 'Review results', tab: 'summary', urgency: 'now'};
  if (r.state === 'overdue') return {label: 'Repeat troponin', tab: 'overtime', urgency: 'now'};
  if (r.state === 'missed') return {label: 'Check repeat test', tab: 'overtime', urgency: 'now'};
  if (left !== null && left > 0 && left <= 1) return {label: 'Review care plan', tab: 'assessment', urgency: 'now'};
  if (r.state === 'due' && r.dueIn <= 0.5) return {label: 'Repeat troponin', tab: 'overtime', urgency: 'soon'};
  if (p.reviewedRevision !== p.revision) return {label: 'Review assessment', tab: 'assessment', urgency: 'soon'};
  if (r.state === 'due') return {label: 'Track repeat test', tab: 'overtime', urgency: 'wait'};
  return {label: 'Save encounter', tab: 'assessment', urgency: 'wait'};
}
function actionMarkup(p, h) {
  const a = nextAction(p, h), icon = {now: '!', soon: '◷', wait: '·', info: '', done: '✓'}[a.urgency];
  return `<button class="next-action ${a.urgency}" data-open="${escapeHtml(p.id)}" data-tab="${a.tab}">${a.urgency === 'info' ? '<span class="spinner" aria-hidden="true"></span>' : `<span class="na-icon" aria-hidden="true">${icon}</span>`}<span>${escapeHtml(a.label)}</span><span class="na-go" aria-hidden="true">→</span></button>`;
}

/* ---- Care status: where each patient is in their ED course ----
   The board suggests a status from the results it can see; anyone on the care team can set one instead.
   A status someone set stays until they change it or switch back to automatic. */
function autoCareStatus(p, h) {
  if (busy.has(p.id)) return {id: 'workup', why: 'Chart being pulled'};
  if (!p.extraction) return {id: 'workup', why: 'Chart not pulled yet'};
  if (!p.confirmed) return {id: 'workup', why: 'Chart facts not confirmed'};
  const seeded = p.demoConfirmedRevision === p.revision && !p.careStatusLog?.length && CASES.find(c => c.id === p.id)?.demoCareStatus;
  if (seeded) return {id: seeded, why: 'Initial status in the fictional demo scenario'};
  const r = repeatStatus(p, h), a = visibleAssessment(p, h), c = a ? assessmentCategory(a) : null;
  if (r.state === 'processing') return {id: 'pending', why: 'Repeat sample collected; result pending'};
  if (r.state === 'overdue') return {id: 'pending', why: 'Repeat troponin overdue'};
  if (r.state === 'due') return {id: 'pending', why: `Repeat troponin due in ${minutesLabel(r.dueIn)}`};
  if (r.state === 'none') return {id: 'pending', why: 'No troponin on the chart'};
  if (!a) return {id: 'pending', why: 'Not scored yet'};
  if (c === 'high' || c === 'intermediate') return {id: 'monitoring', why: `${categoryText[c]} on the model estimate`};
  if (r.state === 'missed') return {id: 'monitoring', why: 'Troponin not repeated within 6 h'};
  if (c === 'low' && r.state === 'done') return {id: 'stable', why: 'Low likelihood, serial troponins resulted'};
  return {id: 'monitoring', why: 'Assessment in progress'};
}
function careStatus(p, h) {
  const auto = autoCareStatus(p, h);
  if (!p.careStatus?.id) return {...auto, manual: false, auto};
  const at = Date.parse(p.careStatus.at);
  const newer = visibleTroponins(p, h).some(o => p.seen && !p.seen.tropIds.includes(o.id)) || rosterFlag(p, h)?.kind === 'new';
  return {id: currentStatusId(p.careStatus.id), manual: true, auto, newer,
    note: p.careStatus.note || '',
    why: `${p.careStatus.note ? p.careStatus.note + ' · ' : ''}${p.careStatus.via ? 'Approved from ' + p.careStatus.via : 'Set by team'}${Number.isFinite(at) ? ' · ' + new Date(at).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'}) : ''}`};
}
function setCareStatus(p, id, {via = null, note = '', probability} = {}) {
  if (!p) return;
  const h = elapsedHours(p), at = new Date(nowMs()).toISOString();
  if (id === 'auto') delete p.careStatus;
  else p.careStatus = {id, at, ...(via ? {via} : {}), ...(note ? {note} : {})};
  p.careStatusLog = [...(p.careStatusLog || []), {id, auto: autoCareStatus(p, h).id, at, hour: h, ...(via ? {via} : {}), ...(note ? {note} : {}), ...(Number.isFinite(probability) ? {probability} : {})}];
  persist();
}
const timeLabel = iso => { const t = Date.parse(iso); return Number.isFinite(t) ? new Date(t).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'}) : ''; };

/* Status changes, newest first. */
function careHistoryMarkup(p, limit = 6) {
  const log = (p.careStatusLog || []).slice().reverse();
  if (!log.length) return '<p class="tool-hint cs-empty">No changes yet. The board sets the status from results until someone on the care team changes it.</p>';
  const items = log.slice(0, limit).map(e => {
    const [, label, tone] = careStatusInfo(e.id === 'auto' ? e.auto : e.id);
    const what = e.id === 'auto' ? `Back to automatic · ${escapeHtml(label)}` : `Set to ${escapeHtml(label)}`;
    return `<li><span class="cs-hist-dot ${tone}" aria-hidden="true"></span><div><strong>${what}</strong><small>${timeLabel(e.at)}${Number.isFinite(e.hour) ? ' · ' + minutesLabel(e.hour) + ' after arrival' : ''}${e.via ? ' · approved from ' + escapeHtml(e.via) : ''}</small></div></li>`;
  }).join('');
  return `<ol class="cs-history">${items}</ol>${log.length > limit ? `<p class="tool-hint">${log.length - limit} earlier change${log.length - limit > 1 ? 's' : ''} not shown.</p>` : ''}`;
}
function careStatusPanel(p, {history = true, title = 'Care status'} = {}) {
  const h = elapsedHours(p), s = careStatus(p, h), autoLabel = careStatusInfo(s.auto.id)[1];
  const differs = s.manual && s.auto.id !== s.id;
  return `<section class="panel care-panel"><div class="panel-head"><div><h2>${title}</h2><p>${s.manual ? escapeHtml(s.why) : 'Suggested by the board from results so far'}</p></div>${careStatusMarkup(p, h, {compact: true})}</div><div class="card-body">
    ${s.manual && !s.newer ? '' : `<p class="cs-why">${escapeHtml(s.newer ? 'A new result has come in since this was set. Check that it still applies.' : s.why + '.')}</p>`}
    ${differs ? `<p class="tool-hint cs-suggest" style="${s.newer ? '' : 'margin-top:0'}">Board would suggest <strong>${escapeHtml(autoLabel)}</strong>: ${escapeHtml(s.auto.why.toLowerCase())}.</p>` : ''}
    ${history ? `<p class="section-label">Changes</p>${careHistoryMarkup(p)}` : ''}
    <p class="tool-hint">Status is a shared note for the care team. It does not place an order or record a diagnosis.</p></div></section>`;
}
/* Put the status where it helps on each tab of the patient record. */
function mountCareStatus(p) {
  const h = elapsedHours(p);
  if (activeTab === 'summary') {
    const reason = document.querySelector('#patientContent .summary-reason');
    const s = careStatus(p, h);
    reason?.insertAdjacentHTML('afterend', `<div class="summary-status"><span class="eyebrow">CARE STATUS</span>${careStatusMarkup(p, h, {compact: true})}<span class="ss-why">${escapeHtml(s.manual ? (s.newer ? 'New result since this was set' : s.why) : 'Auto · ' + s.why)}</span>${(p.careStatusLog || []).length ? `<button class="text-button" data-go="overtime">History →</button>` : ''}</div>`);
    if (p.insight && !p.insight.loading) reason?.nextElementSibling?.insertAdjacentHTML('afterend', `<div class="summary-insight">${insightMarkup(p)}</div>`);
  }
  if (activeTab === 'assessment' || activeTab === 'encounter') {
    const right = document.querySelector('#patientContent .notes-layout > .notes-column:last-child')
      || document.querySelector('#patientContent .workspace-grid > .stack:last-child');
    right?.insertAdjacentHTML('afterbegin', careStatusPanel(p, {history: activeTab === 'assessment', title: activeTab === 'encounter' ? 'Care status' : 'Care status & disposition'}));
  }
  if (activeTab === 'overtime') {
    const right = document.querySelector('#patientContent .time-main-grid > .stack:last-child');
    right?.insertAdjacentHTML('afterbegin', careStatusPanel(p, {title: 'Care status over time'}));
  }
  bindCareStatus(document.getElementById('main'), render);
  bindInsights(document.getElementById('patientContent'), render);
  if (typeof mountPatientLink === 'function') mountPatientLink(p);
}
function careStatusMarkup(p, h, {compact = false} = {}) {
  const s = careStatus(p, h), [, label, tone] = careStatusInfo(s.id), autoLabel = careStatusInfo(s.auto.id)[1];
  const options = `<option value="auto" ${s.manual ? '' : 'selected'}>Automatic: ${escapeHtml(autoLabel)}</option>
    <optgroup label="Set status">${CARE_STATUSES.map(([id, l]) => `<option value="${id}" ${s.manual && s.id === id ? 'selected' : ''}>${escapeHtml(l)}</option>`).join('')}</optgroup>`;
  return `<div class="care-status ${tone} ${s.manual ? 'manual' : 'auto'}${s.newer ? ' stale' : ''}" title="${escapeHtml(s.manual ? s.why + ' · board suggests: ' + autoLabel : 'Suggested by the board: ' + s.why + ' · click to set')}">
    <label class="cs-pill"><span class="cs-dot" aria-hidden="true"></span><span class="cs-text">${escapeHtml(label)}</span><span class="cs-caret" aria-hidden="true">▾</span><select data-care-status="${escapeHtml(p.id)}" aria-label="Care status for ${escapeHtml(p.name)}: ${escapeHtml(label)}">${options}</select></label>
    ${compact ? `<small class="cs-mini">${s.manual ? 'set by team' : 'auto'}</small>` : s.newer ? '<small class="cell-sub">New result since this was set</small>' : ''}</div>`;
}
function bindCareStatus(root, onChange) {
  root.querySelectorAll('[data-care-status]').forEach(sel => {
    sel.closest('.care-status').addEventListener('click', e => e.stopPropagation());
    sel.onchange = () => {
      const p = patients.find(x => x.id === sel.dataset.careStatus);
      setCareStatus(p, sel.value);
      toast(sel.value === 'auto' ? `${p.name}: status back to automatic.` : `${p.name}: ${careStatusInfo(sel.value)[1]}.`);
      onChange();
    };
  });
}

/* Board filters double as the summary counts at the top of the page. */
const ROSTER_FILTERS = [
  ['all', 'All patients', ''], ['action', 'Action now', 'alert'], ['new', 'New results', 'alert'],
  ['trop', 'Troponin due soon', 'warn'], ['closing', 'Under 1 h left', 'warn'], ['high', 'High likelihood', 'alert'], ['review', 'Needs review', ''],
];
function rosterFilter(p, h, id) {
  if (id === 'all') return true;
  if (id === 'action') return nextAction(p, h).urgency === 'now';
  if (id === 'new') return !!rosterFlag(p, h);
  if (id === 'trop') { const r = repeatStatus(p, h); return r.state === 'overdue' || (r.state === 'due' && r.dueIn <= 0.5); }
  if (id === 'closing') return h !== null && h < WINDOW_HOURS && WINDOW_HOURS - h <= 1;
  if (id === 'high') return patientCategory(p) === 'high';
  if (id === 'review') return p.reviewedRevision !== p.revision;
  return true;
}
const clockLabel = () => new Date(nowMs()).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'});

/* 0 → 6 h lane: hour grid, troponin results as dots, the repeat due time as a marker. */
function laneCell(p, h) {
  if (h === null) return '<span class="muted">Arrival time unknown</span>';
  const left = WINDOW_HOURS - h, cls = h >= WINDOW_HOURS ? 'closed' : left <= 1 ? 'late' : '';
  const pos = t => Math.max(0, Math.min(100, t / WINDOW_HOURS * 100)).toFixed(1) + '%';
  const dots = visibleTroponins(p, h).map(o => `<span class="lane-dot" style="left:${pos(o.takenAt ?? o.availableAt ?? 0)}" title="hs-troponin ${numberLabel(o.value)} ng/L at ${hourLabel(o.takenAt ?? o.availableAt)}"></span>`).join('');
  const r = repeatStatus(p, h);
  const due = (r.state === 'due' || r.state === 'overdue') ? `<span class="lane-due ${r.state}" style="left:${pos(h + r.dueIn)}" title="Repeat troponin due"></span>` : '';
  return `<div class="win ${cls}"><div class="win-top"><strong>${minutesLabel(h)}</strong><small>${h >= WINDOW_HOURS ? 'window closed' : minutesLabel(left) + ' left'}</small></div>
    <div class="win-bar" role="progressbar" aria-label="Time since arrival" aria-valuemin="0" aria-valuemax="6" aria-valuenow="${Math.min(h, 6).toFixed(1)}" aria-valuetext="${minutesLabel(h)} of 6 hours"><i style="width:${pos(h)}"></i>${dots}${due}</div></div>`;
}

// Run one automatic extraction at a time. Failed pulls remain available for manual retry.
const attemptedChartPulls = new WeakSet();
let pullingIncomingCharts = false;
async function pullIncomingCharts() {
  if (pullingIncomingCharts) return;
  pullingIncomingCharts = true;
  try {
    while (true) {
      const p = patients.find(patient => isOnActiveRoster(patient) && !patient.extraction && !busy.has(patient.id) &&
        !attemptedChartPulls.has(patient));
      if (!p) break;
      attemptedChartPulls.add(p);
      const pull = pullChart(p, {background: true});
      refreshBoard();
      await pull;
      refreshBoard();
    }
  } finally {
    pullingIncomingCharts = false;
  }
}

/* ===== Cohere on the board: shift handoff and "Ask the board" =====
   The backend only sees this snapshot of what the board shows now; probabilities come from the trained model. */
function boardSnapshot() {
  return patients.filter(isOnActiveRoster).map(p => {
    const h = elapsedHours(p), a = p.prediction?.model?.kind === 'mock' ? null : visibleAssessment(p, h), r = repeatStatus(p, h), f = rosterFlag(p, h), na = nextAction(p, h);
    const cat = a ? assessmentCategory(a) : null;
    const prev = p.seen?.probability ?? null;
    return {
      id: p.id, name: p.name, bed: p.bed, concern: p.reason,
      age: p.input?.age ?? null, sex: p.input?.sex ?? null,
      minutes_since_arrival: h === null ? null : Math.round(h * 60),
      chart_pulled: !!p.extraction, chart_confirmed: !!p.confirmed,
      probability: a?.probability ?? null, previous_probability: a && prev !== null && prev !== a.probability ? prev : null,
      times_average: a ? timesAverage(a.probability, a.prevalence) : null, category: cat && cat !== 'unassessed' ? cat : null,
      troponins: visibleTroponins(p, h).map(o => ({value: o.value, hours: o.takenAt ?? o.availableAt ?? null})),
      repeat_troponin: {state: r.state || 'unknown', due_in_min: r.dueIn === undefined ? null : Math.round(r.dueIn * 60), estimate: !!r.estimate},
      ecg: p.input ? (p.input.ecg || null) : null, symptoms: p.input?.symptoms || null, comorbidities: p.input?.comorbidities || [],
      top_drivers: p.prediction?.model?.kind !== 'mock' && p.prediction?.contributions ? groupedDrivers(p.prediction).slice(0, 3).map(d => d.label + (d.log_odds > 0 ? ' raises the estimate' : ' lowers the estimate')) : [],
      flag: f?.text || null, next_action: na.label, next_action_urgency: na.urgency,
      care_status: careStatusInfo(careStatus(p, h).id)[1], care_status_set_by_team: !!p.careStatus?.id,
    };
  });
}

/* ---- 1. Shift handoff ---- */
let lastHandoff = null;
function handoffDialog() {
  let d = document.getElementById('handoffDialog');
  if (!d) {
    d = document.createElement('dialog');
    d.id = 'handoffDialog'; d.className = 'handoff-dialog'; d.setAttribute('aria-labelledby', 'handoffTitle');
    document.body.append(d);
    d.addEventListener('click', e => { if (e.target === d) d.close(); });
  }
  return d;
}
function handoffText(h) {
  const sec = (t, pts) => pts.length ? `${t}\n` + pts.map(p => `- ${p.patient_name}: ${p.text}`).join('\n') + '\n' : '';
  return `Shift handoff · ${clockLabel()}\n${h.headline}\n\n` + sec('ACT NOW', h.act_now) + sec('DUE SOON', h.due_soon) + sec('WATCH', h.watch);
}
function renderHandoff(state) {
  const d = handoffDialog();
  const head = `<div class="dialog-head"><div><p class="eyebrow">SHIFT HANDOFF · ${escapeHtml(clockLabel())}</p><h2 id="handoffTitle">Board summary</h2></div><button class="icon-button" data-close aria-label="Close">×</button></div>`;
  if (state === 'loading') {
    d.innerHTML = head + `<div class="handoff-loading"><span class="spinner" aria-hidden="true"></span>Cohere is reading the board and drafting the handoff…</div>`;
  } else if (state?.error) {
    d.innerHTML = head + `<div class="notice"><span class="notice-icon">!</span><p>${escapeHtml(state.error)}</p></div><div class="dialog-actions"><button class="button" data-regen>Try again</button></div>`;
  } else {
    const h = state;
    const section = (title, cls, pts) => pts.length ? `<section class="handoff-section ${cls}"><h3>${title} <span>${pts.length}</span></h3>${pts.map(p => `
      <article class="handoff-point"><button class="hp-name" data-open="${escapeHtml(p.patient_id)}">${escapeHtml(p.patient_name)} →</button>
        <p>${escapeHtml(p.text)} ${p.cites.map((c, i) => `<span class="hp-cite" tabindex="0" title="${escapeHtml(p.cited_text[c] || c)}">${i + 1}</span>`).join('')}</p></article>`).join('')}</section>` : '';
    d.innerHTML = head + `<p class="handoff-headline">${escapeHtml(h.headline)}</p>
      ${section('Act now', 'now', h.act_now)}${section('Due soon', 'soon', h.due_soon)}${section('Watch', 'watch', h.watch)}
      ${h.dropped.length ? `<details class="handoff-dropped"><summary>${h.dropped.length} draft line${h.dropped.length > 1 ? 's' : ''} removed by the grounding check</summary><ul>${h.dropped.map(x => `<li>${escapeHtml(x)}</li>`).join('')}</ul></details>` : ''}
      <p class="handoff-foot">Drafted by Cohere ${escapeHtml(h.model)} from the board; each line cites the board items it uses (hover the numbers). Estimates come from the trained model. Review before use.</p>
      <div class="dialog-actions"><button class="button" data-regen>Regenerate</button><button class="button primary" data-copy>Copy as text</button></div>`;
  }
  d.querySelector('[data-close]').onclick = () => d.close();
  d.querySelectorAll('[data-open]').forEach(b => b.onclick = () => { d.close(); openPatient(b.dataset.open); });
  d.querySelector('[data-regen]')?.addEventListener('click', generateHandoff);
  d.querySelector('[data-copy]')?.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(handoffText(lastHandoff)); toast('Handoff copied.'); } catch { toast('Could not copy to the clipboard.'); }
  });
  if (!d.open) d.showModal();
}
async function generateHandoff() {
  renderHandoff('loading');
  try {
    lastHandoff = await api('/board/handoff', {patients: boardSnapshot(), as_of: clockLabel()});
    renderHandoff(lastHandoff);
  } catch (e) { renderHandoff({error: e.message}); }
}

/* ---- 2. Ask the board ---- */
let askState = null;   // null | {question, loading} | {question, ...AskResponse} | {question, error}
const askIds = () => (askState && askState.patient_ids?.length) ? new Set(askState.patient_ids) : null;
async function askBoard(question, {voice = false} = {}) {
  question = question.trim();
  if (!question) return;
  askState = {question, voice, loading: true};
  renderRows();
  try {
    const r = await api('/board/ask', {patients: boardSnapshot(), question, as_of: clockLabel()});
    askState = {question, voice, ...r, actions: (r.actions || []).map(a => { const p = patients.find(x => x.id === a.patient_id); return {...a, state: 'pending', from: p ? careStatusInfo(careStatus(p, elapsedHours(p)).id)[1] : ''}; })};
  }
  catch (e) { askState = {question, error: e.message}; }
  renderRows();
}
function askMarkup() {
  if (!askState) return '';
  const s = askState;
  if (s.loading) return `<div class="ask-result"><span class="spinner" aria-hidden="true"></span><span>${s.voice ? '🎙 Heard' : 'Asking Cohere'}: “${escapeHtml(s.question)}”…</span></div>`;
  if (s.error) return `<div class="ask-result error"><span>“${escapeHtml(s.question)}”: ${escapeHtml(s.error)}</span><button class="text-button" data-ask-clear>Clear</button></div>`;
  const names = s.patient_ids.map(id => patients.find(p => p.id === id)).filter(Boolean);
  const open = s.open_patient_id && patients.find(p => p.id === s.open_patient_id);
  return `<div class="ask-result"><div class="ask-main"><span class="ask-q">${s.voice ? '🎙 Heard: ' : ''}“${escapeHtml(s.question)}”</span><p>${escapeHtml(s.answer)}</p>${actionsMarkup(s.actions || [])}
      <div class="ask-chips">${names.map(p => `<button class="ask-chip" data-open-patient="${escapeHtml(p.id)}">${escapeHtml(p.name)}</button>`).join('')}${open ? `<button class="button small primary" data-open-patient="${escapeHtml(open.id)}">Open ${escapeHtml(open.name)} →</button>` : ''}</div>
      ${(s.tool_calls?.length || s.reasoning?.length) ? `<details class="ask-trace"><summary>How it answered</summary>${s.tool_calls.map(t => `<code>${escapeHtml(t)}</code>`).join('')}${(s.reasoning || []).map(r => `<p>${escapeHtml(r)}</p>`).join('')}</details>` : ''}</div>
    <div class="ask-side"><small>${names.length ? `Board filtered to ${names.length} patient${names.length > 1 ? 's' : ''}` : 'No patients matched'} · ${escapeHtml(s.model)}</small><button class="text-button" data-ask-clear>Clear</button></div></div>`;
}


/* ---- Agent actions: Ask the board proposes, a clinician approves ----
   The agent can only queue proposals. Each one changes the record only when someone clicks Approve. */
function actionsMarkup(actions) {
  if (!actions.length) return '';
  const pending = actions.filter(a => a.state === 'pending').length;
  return `<div class="ask-actions"><div class="aa-head"><div><strong>Proposed action${actions.length > 1 ? 's' : ''}</strong><small>Nothing changes until you approve</small></div>${pending > 1 ? '<button class="button small primary" data-act-all>Approve all</button>' : ''}</div>${actions.map(actionCard).join('')}</div>`;
}
function actionCard(a) {
  const p = patients.find(x => x.id === a.patient_id);
  const name = escapeHtml(p?.name || a.patient_name);
  let body;
  if (a.type === 'set_status') {
    const id = a.status === 'Automatic' ? null : CARE_STATUSES.find(x => x[1] === a.status)?.[0];
    const now = a.from ?? (p ? careStatusInfo(careStatus(p, elapsedHours(p)).id)[1] : '');
    const tone = id ? careStatusInfo(id)[2] : 'neutral';
    body = `<div class="aa-what"><span class="aa-kind">Status</span><span><strong>${name}</strong>: ${escapeHtml(now)} → <span class="aa-status ${tone}">${escapeHtml(a.status === 'Automatic' ? 'Automatic' : a.status)}</span></span></div>${a.reason ? `<small class="aa-reason">${escapeHtml(a.reason)}</small>` : ''}`;
  } else {
    body = `<div class="aa-what"><span class="aa-kind">Note</span><span>Draft for <strong>${name}</strong>'s encounter note</span></div><blockquote class="aa-note">${escapeHtml(a.text)}</blockquote>`;
  }
  const approve = a.type === 'set_status' ? 'Approve' : 'Add to note draft';
  const done = a.state === 'approved'
    ? `<span class="aa-done">✓ ${a.type === 'set_status' ? 'Status updated' : 'Added to the encounter draft'}</span>${a.type === 'draft_note' ? `<button class="text-button" data-act-open="${escapeHtml(a.patient_id)}">Open draft →</button>` : ''}`
    : a.state === 'dismissed' ? '<span class="aa-dismissed">Dismissed</span>'
    : a.state === 'error' ? '<span class="aa-dismissed">Patient is no longer on the board</span>'
    : `<button class="button small primary" data-act-approve="${escapeHtml(a.id)}">${approve}</button><button class="button small" data-act-dismiss="${escapeHtml(a.id)}">Dismiss</button>`;
  return `<div class="aa-card ${a.state}">${body}<div class="aa-buttons">${done}</div></div>`;
}
function approveAction(a) {
  if (!a || a.state !== 'pending') return false;
  const p = patients.find(x => x.id === a.patient_id);
  if (!p) { a.state = 'error'; return false; }
  if (a.type === 'set_status') {
    const id = a.status === 'Automatic' ? 'auto' : CARE_STATUSES.find(x => x[1] === a.status)?.[0];
    if (!id) { a.state = 'error'; return false; }
    setCareStatus(p, id, {via: 'Ask the board'});
  } else {
    appendEncounterDraft(p, `Drafted with Ask the board at ${clockLabel()}. Review before saving:\n${a.text}`);
  }
  a.state = 'approved';
  return true;
}
function bindActions(root) {
  const find = id => askState?.actions?.find(a => a.id === id);
  root.querySelectorAll('[data-act-approve]').forEach(b => b.onclick = e => {
    e.stopPropagation();
    const a = find(b.dataset.actApprove);
    if (approveAction(a)) toast(a.type === 'set_status' ? `${a.patient_name}: ${a.status}.` : `Note added to ${a.patient_name}'s encounter draft.`);
    renderRows();
  });
  root.querySelectorAll('[data-act-dismiss]').forEach(b => b.onclick = e => { e.stopPropagation(); const a = find(b.dataset.actDismiss); if (a) a.state = 'dismissed'; renderRows(); });
  root.querySelectorAll('[data-act-all]').forEach(b => b.onclick = () => {
    const n = (askState?.actions || []).filter(approveAction).length;
    toast(`${n} action${n === 1 ? '' : 's'} approved.`);
    renderRows();
  });
  root.querySelectorAll('[data-act-open]').forEach(b => b.onclick = () => { openPatient(b.dataset.actOpen); setTab('encounter'); });
}


/* ===== Result watcher =====
   Runs on its own whenever a new troponin reaches the board for a scored patient: Cohere writes one cited line
   on the flag and may suggest a status. The suggestion changes nothing until someone approves it. */
const watchQueue = [];
let watching = false, watchOff = false;
const tropKey = (p, h) => JSON.stringify(visibleTroponins(p, h).map(o => o.id));
function queueWatch() {
  if (watchOff) return;
  patients.forEach(p => {
    if (!isOnActiveRoster(p) || !p.extraction || !p.confirmed) return;
    const h = elapsedHours(p), key = tropKey(p, h);
    if (p.watchBase === undefined) { p.watchBase = key; return; }          // first sighting: baseline, no call
    if (p.watchBase === key || watchQueue.some(q => q.id === p.id)) return;
    p.watchBase = key;
    watchQueue.push({id: p.id, key});
  });
  runWatch();
}
function watchBaseline() {
  patients.forEach(p => { if (p.extraction && p.confirmed && p.watchBase === undefined) p.watchBase = tropKey(p, elapsedHours(p)); });
}
function refreshBoard() {
  if (view === 'patients' && !selectedId && document.getElementById('directoryRows') && !document.activeElement?.matches?.('[data-care-status]')) renderRows();
}
async function runWatch() {
  if (watching) return;
  watching = true;
  while (watchQueue.length) {
    const {id, key} = watchQueue.shift();
    const p = patients.find(x => x.id === id);
    if (!p) continue;
    const snap = boardSnapshot().find(x => x.id === id);
    if (!snap) continue;
    p.insight = {key, loading: true};
    refreshBoard();
    try {
      const r = await api('/board/watch', snap);
      p.insight = r.line || r.proposed_status ? {key, line: r.line, cited: r.cited_text || {}, model: r.model, at: new Date(nowMs()).toISOString(),
        proposal: r.proposed_status ? {status: r.proposed_status, reason: r.status_reason, state: 'pending'} : null} : null;
    } catch (e) {
      p.insight = null;
      if (/not configured|COHERE|503/i.test(e.message)) { watchOff = true; watchQueue.length = 0; }
    }
    persist();
    refreshBoard();
  }
  watching = false;
}
function insightMarkup(p) {
  const i = p.insight;
  if (!i) return '';
  if (i.loading) return '<span class="insight loading"><span class="spinner" aria-hidden="true"></span>Cohere is reading the new result…</span>';
  const cites = Object.values(i.cited || {}).join('\n');
  const prop = i.proposal;
  const propHtml = !prop ? '' : prop.state === 'pending'
    ? `<span class="insight-prop" data-stop><span>Suggests <b>${escapeHtml(prop.status)}</b>${prop.reason ? ': ' + escapeHtml(prop.reason) : ''}</span><button class="mini-btn ok" data-insight-approve="${escapeHtml(p.id)}">Approve</button><button class="mini-btn" data-insight-dismiss="${escapeHtml(p.id)}" aria-label="Dismiss suggestion">✕</button></span>`
    : prop.state === 'approved' ? `<span class="insight-prop done">✓ ${escapeHtml(prop.status)} approved</span>` : '';
  return `<span class="insight" title="${escapeHtml('From the board:\n' + cites)}">${i.line ? `<span class="insight-line">${escapeHtml(i.line)}</span>` : ''}${propHtml}</span>`;
}
function bindInsights(root, onChange = renderRows) {
  root.querySelectorAll('[data-stop]').forEach(el => el.addEventListener('click', e => e.stopPropagation()));
  root.querySelectorAll('[data-insight-approve]').forEach(b => b.onclick = e => {
    e.stopPropagation();
    const p = patients.find(x => x.id === b.dataset.insightApprove), prop = p?.insight?.proposal;
    const id = prop && CARE_STATUSES.find(x => x[1] === prop.status)?.[0];
    if (!id) return;
    setCareStatus(p, id, {via: 'the result watcher'});
    prop.state = 'approved'; persist();
    toast(`${p.name}: ${prop.status}.`);
    onChange();
  });
  root.querySelectorAll('[data-insight-dismiss]').forEach(b => b.onclick = e => {
    e.stopPropagation();
    const p = patients.find(x => x.id === b.dataset.insightDismiss);
    if (p?.insight?.proposal) { p.insight.proposal.state = 'dismissed'; persist(); onChange(); }
  });
}

/* ===== Voice commands: speak to Ask the board (Cohere Transcribe → the agent → approval cards) ===== */
let mic = null;   // null | {recorder} | 'working'
function setMic(state, level = 0) {
  const b = document.getElementById('askMic');
  if (!b) return;
  b.dataset.state = state;
  b.style.setProperty('--lvl', Math.min(1, level * 6).toFixed(2));
  b.setAttribute('aria-label', state === 'listening' ? 'Stop and send' : state === 'working' ? 'Transcribing' : 'Speak a request');
  b.title = state === 'listening' ? 'Listening… click to send' : state === 'working' ? 'Transcribing with Cohere…' : 'Speak to the board (e.g. “Mark bed 12 for cardiology consult”)';
}
async function toggleMic() {
  if (mic === 'working') return;
  let rec, client;
  try {
    const [r, c] = await Promise.all([import('./voice-recorder.mjs'), import('./voice-client.mjs')]);
    rec = r; client = c.voiceClient;
  } catch { toast('Voice is not available in this browser. Type instead.'); return; }
  if (!mic) {
    const recorder = new rec.VoiceRecorder({maxSeconds: 20});
    mic = {recorder};
    setMic('listening');
    try {
      await recorder.start({onLevel: ({level}) => setMic('listening', level), onLimit: () => toggleMic(),
        onFailure: e => { mic = null; setMic('idle'); toast(e.message); }});
    } catch (e) { mic = null; setMic('idle'); toast(e.message); }
    return;
  }
  const {recorder} = mic;
  mic = 'working';
  setMic('working');
  try {
    const blob = await recorder.stop();
    if (!blob) throw new Error('Nothing was recorded. Try again.');
    const wav = await rec.convertToWav(blob, 20);
    const id = crypto.randomUUID();
    const r = await client.transcribe(wav, {turn_id: id, request_id: id, language: 'en'});
    const input = document.getElementById('askInput');
    if (input) input.value = r.text;
    askBoard(r.text, {voice: true});
  } catch (e) { toast(e.message); }
  finally { mic = null; setMic('idle'); }
}

/* ===== Patient header: the facts a clinician scans first, at a readable size ===== */
const sexLabel = x => ({M: 'Male', F: 'Female'})[x] || x || '';
function patientFacts(p) {
  const h = elapsedHours(p), a = scoreIsCurrent(p) ? latestModelAssessment(p) : null;
  const who = p.input ? [p.input.age != null ? `${p.input.age} y` : null, sexLabel(p.input.sex)].filter(Boolean).join(' · ') : '';
  const left = WINDOW_HOURS - h, tone = left <= 0 ? 'late' : left <= 1 ? 'soon' : '';
  return `<div class="identity-facts">
    ${who ? `<span class="fact-chip strong">${escapeHtml(who)}</span>` : ''}
    <span class="fact-chip strong"><span class="fc-k">Bed</span>${escapeHtml(p.bed.replace(/^ED · /, ''))}</span>
    <span class="fact-chip ${tone}" id="hdrClock" title="Time since arrival in the 0 to 6 hour window">${hdrClockText(p)}</span>
    ${a ? `<span class="fact-chip estimate"><span class="fc-k">${p.prediction?.model?.kind === "mock" ? "Illustrative prediction" : "MI estimate"}</span>${assessmentBadge(a)}</span>` : ''}
    <span class="fact-chip review ${p.confirmed ? 'ok' : ''}"><span class="fc-k">Chart</span>${escapeHtml(reviewText(p).replace(/^Chart /, '').replace(/^./, c => c.toUpperCase()))}</span>
    <span class="fact-chip muted" title="Record ID">ID ${escapeHtml(p.id)}</span>
  </div>${p.reason ? `<p class="identity-concern"><span class="fc-k">Presenting</span>${escapeHtml(p.reason)}</p>` : ''}`;
}
function hdrClockText(p) {
  const h = elapsedHours(p), left = WINDOW_HOURS - h;
  return `<span class="fc-k">Arrived</span>${minutesLabel(h)} ago<span class="fc-sub">${left > 0 ? minutesLabel(left) + ' left in window' : 'past 6 h'}</span>`;
}
