'use strict';
/* Risk tab: contributing factors with their share, and the team's own verdict ("local practice").

   Contributing factors: the same percentage-point comparison used in Model details (driverRows in pages.js):
   the full estimate against the estimate with that input at its training mean. The differences do not add up.

   Local practice: the pragmatic next step the team decided for this patient, in their own words, with the care
   status it implies. Saving sets the patient's care status (so the patient list shows the label) and keeps the
   wording. Earlier verdicts, for this patient and for others, are listed so the same wording can be reused. This is
   the unit's practice, not guideline text, and it is kept in this browser only. */

function factorsMarkup(p, resp) {
  if (!resp) return '';
  const rows = groupedDrivers(resp).map(r => ({...r, points: driverComparison(resp.probability, r.log_odds, resp.linear_predictor)?.points}))
    .filter(r => Number.isFinite(r.points)).sort((a, b) => Math.abs(b.points) - Math.abs(a.points));
  const shown = rows.filter(r => Math.abs(r.points) >= .05).slice(0, 8), rest = rows.length - shown.length;
  const imputed = (resp.imputed || []).map(f => FEATURE_LABELS[f] || f);
  return `<section class="factor-sheet" aria-label="Contributing factors"><header><div><small class="micro">Why this estimate</small><h3>Contributing factors</h3></div>
    <p>Full model estimate ${(resp.probability * 100).toFixed(1)}%. Largest differences first.</p></header>
    <div class="factor-rows">${driverRows(resp, shown)}</div>
    <p class="factor-note">${driverMethod} Troponin terms are compared together.${rest > 0 ? ` ${rest} smaller input${rest > 1 ? 's' : ''} not shown.` : ''}${imputed.length ? ` Not known, so the typical value was used: ${escapeHtml(imputed.join(', '))}.` : ''}</p></section>`;
}

const practiceKey = 'dil-local-practice-v1';
function practiceLibrary() { try { return JSON.parse(localStorage.getItem(practiceKey)) || []; } catch { return []; } }
function rememberPractice(text, statusId) {
  const list = practiceLibrary(), key = text.trim().toLowerCase(), found = list.find(e => e.text.trim().toLowerCase() === key && e.statusId === statusId);
  if (found) { found.uses++; found.at = new Date(nowMs()).toISOString(); }
  else list.push({text: text.trim(), statusId, uses: 1, at: new Date(nowMs()).toISOString()});
  try { localStorage.setItem(practiceKey, JSON.stringify(list.sort((a, b) => b.uses - a.uses || b.at.localeCompare(a.at)).slice(0, 40))); } catch {}
}
function practiceMarkup(p) {
  const h = elapsedHours(p), s = careStatus(p, h), own = (p.careStatusLog || []).filter(e => e.note).slice().reverse();
  const library = practiceLibrary().filter(e => !own.some(o => o.note === e.text)).slice(0, 6);
  const option = ([id, label]) => `<option value="${id}" ${s.id === id ? 'selected' : ''}>${escapeHtml(label)}</option>`;
  return `<section class="practice-sheet" id="localPractice"><header><div><small class="micro">Institutional knowledge</small><h3>What we do next here</h3></div>
    <p>The team’s own pragmatic next step, in your words. This is local practice, not guideline text.</p></header>
    <form id="practiceForm"><label class="practice-note"><span>Verdict and next step</span>
      <textarea name="note" rows="3" maxlength="400" required placeholder="e.g. Re-monitor. Nurse checking every hour. ECG monitor now."></textarea></label>
      <div class="practice-row"><label><span>Status on the patient list</span><select name="status">${CARE_STATUSES.map(option).join('')}</select></label>
      <button class="review-action" type="submit">Save verdict <span aria-hidden="true">→</span></button></div>
      <small class="practice-hint">Saving sets this patient’s status label on the patient list. It does not place an order or record a diagnosis.</small></form>
    ${library.length ? `<div class="practice-reuse"><small class="micro">Used here before · tap to reuse</small>${library.map((e, i) => `<button type="button" class="practice-chip" data-reuse="${i}"><b>${escapeHtml(careStatusInfo(e.statusId)[1])}</b> ${escapeHtml(e.text)}${e.uses > 1 ? ` <i>×${e.uses}</i>` : ''}</button>`).join('')}</div>` : ''}
    <nav class="practice-links" aria-label="Related views"><button type="button" class="detail-link" data-go="history">${own.length ? own.length + ' verdict' + (own.length > 1 ? 's' : '') + ' for this patient' : 'Verdicts and status changes'} in History →</button>
      <button type="button" class="detail-link" data-go="assessment">Guidance and similar patients in Review →</button></nav></section>`;
}
function bindPractice(p) {
  const form = document.getElementById('practiceForm');
  if (!form) return;
  const library = practiceLibrary().filter(e => !(p.careStatusLog || []).some(o => o.note === e.text)).slice(0, 6);
  document.querySelectorAll('#localPractice [data-reuse]').forEach(b => b.onclick = () => { const e = library[+b.dataset.reuse]; form.note.value = e.text; form.status.value = e.statusId; form.note.focus(); });
  form.onsubmit = e => {
    e.preventDefault();
    const note = form.note.value.trim(), id = form.status.value;
    if (!note) return;
    const probability = p.confirmed && scoreIsCurrent(p) ? p.prediction?.probability : undefined;
    setCareStatus(p, id, {via: 'risk review', note, probability});
    rememberPractice(note, id);
    toast(`${p.name}: ${careStatusInfo(id)[1]}. Verdict saved.`);
    render();
  };
}

/* ---- verdicts on other tabs ----
   History tab: every status change and verdict for this patient, newest first.
   Review tab: verdicts the team saved for other patients with a similar profile. Similarity is worked out in code
   from the confirmed model inputs (troponin direction, ECG findings, chest discomfort, the estimate) and the matching
   findings are listed, so the clinician can see why a verdict is offered. The verdict text is never sent to a
   language model; it stays in this browser. */
function verdictHistoryMarkup(p) {
  const log = (p.careStatusLog || []).slice().reverse();
  return `<section class="verdict-log" id="verdictLog"><small class="micro">Care status and verdicts</small>${log.length ? `<ol>${log.map(e => {
    const [, label, tone] = careStatusInfo(e.id === 'auto' ? e.auto : e.id);
    return `<li><span class="cs-hist-dot ${tone}" aria-hidden="true"></span><div><strong>${e.id === 'auto' ? 'Back to automatic · ' : ''}${escapeHtml(label)}</strong>${e.note ? `<p>${escapeHtml(e.note)}</p>` : ''}<small>${timeLabel(e.at)}${Number.isFinite(e.hour) ? ' · ' + minutesLabel(e.hour) + ' after arrival' : ''}${Number.isFinite(e.probability) ? ' · estimate was ' + pct(e.probability) : ''}${e.via ? ' · from ' + escapeHtml(e.via) : ''}</small></div></li>`;
  }).join('')}</ol>` : '<p class="practice-empty">No status change or verdict yet. Verdicts are recorded on the Risk tab.</p>'}</section>`;
}

function caseProfile(p) {
  const x = p.input;
  if (!p.confirmed || !x) return null;
  const t = x.troponin_ng_l || [], e = x.ecg, items = [];
  if (t.length > 1) items.push(t.at(-1) > t[0] * 1.2 ? 'rising troponin' : t.at(-1) < t[0] * .8 ? 'falling troponin' : 'flat troponin');
  else items.push(t.length ? 'single troponin' : 'no troponin yet');
  if (e) {
    const found = [['st_elevation', 'ST elevation'], ['st_depression', 'ST depression'], ['t_inverted', 'T-wave inversion'], ['q_pathological', 'pathological Q waves']].filter(([k]) => e[k]).map(([, l]) => l);
    items.push(...(found.length ? found : ['no ECG change coded']));
  }
  items.push(x.symptoms?.chest_discomfort ? 'chest discomfort' : 'no chest discomfort');
  return {items, probability: scoreIsCurrent(p) ? p.prediction?.probability : undefined};
}
function similarVerdicts(p) {
  const mine = caseProfile(p);
  if (!mine) return [];
  return patients.filter(o => o !== p).flatMap(o => {
    const entry = (o.careStatusLog || []).filter(e => e.note).at(-1), theirs = entry && caseProfile(o);
    if (!theirs) return [];
    const shared = theirs.items.filter(i => mine.items.includes(i));
    const a = mine.probability, b = Number.isFinite(entry.probability) ? entry.probability : theirs.probability;
    const close = Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= .15;
    if (close) shared.push('similar estimate');
    return shared.length >= 2 ? [{name: o.name, entry, shared, probability: b, score: shared.length}] : [];
  }).sort((a, b) => b.score - a.score).slice(0, 3);
}
function similarVerdictsMarkup(p) {
  if (!p.confirmed) return '';
  const rows = similarVerdicts(p);
  return `<div class="similar-verdicts"><small class="micro">Previous verdicts · similar patients here</small>${rows.length ? rows.map(r => `<article><strong>${escapeHtml(careStatusInfo(r.entry.id)[1])}</strong><p>${escapeHtml(r.entry.note)}</p><small>${escapeHtml(r.name)}${Number.isFinite(r.probability) ? ' · estimate was ' + pct(r.probability) : ''} · shares: ${escapeHtml(r.shared.join(', '))}</small></article>`).join('') : '<p class="practice-empty">No verdict saved yet for a patient with a similar profile. Verdicts are recorded on the Risk tab.</p>'}<small class="practice-hint">Local practice from this team, matched on the confirmed findings. Not guideline text and not a recommendation.</small></div>`;
}
