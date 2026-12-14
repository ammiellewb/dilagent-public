'use strict';
/* Two confidence percentages shown under AI-drafted text (classic-script version of the sidekick module).

   Verified %       computed here: the share of drafted lines that passed this page's own checks (cited a real
                    item, no invented percentage). Each check can be traced.
   AI confidence %  POST /confidence/rate: Cohere's own 0-100 judgement of how sure it is each line is correct, from
                    the cited items and medical knowledge. The mean is shown; each line's score is on hover.
                    Not calibrated, and never a risk of disease. */
const confidenceCache = new Map();
let onConfidenceChange = () => {};
const confHash = s => { let h = 5381; for (let i = 0; i < s.length; i++) h = (h * 33 ^ s.charCodeAt(i)) >>> 0; return h.toString(36); };

async function rateConfidence(key, statements) {
  const entry = confidenceCache.get(key);
  try {
    const res = await fetch('/confidence/rate', {method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({statements}), signal: AbortSignal.timeout(60000)});
    if (!res.ok) throw Error((await res.json().catch(() => ({}))).detail || 'HTTP ' + res.status);
    const r = await res.json();
    Object.assign(entry, {state: 'ok', overall: r.overall, note: r.note, lines: r.ratings.map((x, i) => ({...x, text: statements[i].text}))});
  } catch (e) {
    Object.assign(entry, {state: 'err', error: String(e?.message || e)});
  }
  onConfidenceChange();
}

/* passed/total: the page's own checks. statements: [{text, sources:[string]}]. */
function confidenceRow(passed, total, unit, statements) {
  const items = statements.filter(s => s.text).slice(0, 20).map(s => ({text: String(s.text).slice(0, 2000), sources: (s.sources || []).filter(Boolean).map(String).slice(0, 20)}));
  const key = 'c' + confHash(JSON.stringify([passed, total, unit, items]));
  if (!confidenceCache.has(key)) {
    confidenceCache.set(key, {passed, total, unit, state: items.length ? 'busy' : 'none'});
    if (items.length) rateConfidence(key, items);
  }
  return `<div class="conf" data-conf="${key}">${confidenceInner(key)}</div>`;
}
function confidenceInner(key) {
  const e = confidenceCache.get(key);
  if (!e) return '';
  const tone = x => x >= 80 ? 'hi' : x >= 60 ? 'md' : 'lo';
  const pct = e.total ? Math.round(100 * e.passed / e.total) : null;
  const ver = pct === null ? '<span class="cv"><b>—</b> verified</span>'
    : `<span class="cv ${tone(pct)}" title="Checked by this page, not by the AI"><b>${pct}%</b> verified<small> · ${e.passed} of ${e.total} ${escapeHtml(e.unit)}</small></span>`;
  let ai;
  if (e.state === 'busy') ai = '<span class="ca">AI confidence <b class="wait">…</b></span>';
  else if (e.state === 'none') ai = '<span class="ca">AI confidence <b>—</b><small> · nothing to rate</small></span>';
  else if (e.state === 'err') ai = `<span class="ca" title="${escapeHtml(e.error)}">AI confidence <b>—</b><small> · unavailable</small></span>`;
  else {
    const tip = [...e.lines.map(l => `${l.confidence}% · ${l.text}\n   ${l.reason}`), '', e.note].join('\n');
    const weak = e.lines.filter(l => l.confidence < 60).length;
    const sub = e.lines.length === 1 ? escapeHtml(e.lines[0].reason) : weak ? `${weak} of ${e.lines.length} lines below 60%` : `${e.lines.length} lines · hover for each`;
    ai = `<span class="ca ${tone(e.overall)}" title="${escapeHtml(tip)}" tabindex="0">AI confidence <b>${e.overall}%</b><small> · ${sub}</small></span>`;
  }
  return ver + ai;
}
function fillConfidence(root = document) {
  root.querySelectorAll('[data-conf]').forEach(el => { el.innerHTML = confidenceInner(el.dataset.conf); });
}
