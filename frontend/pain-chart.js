'use strict';
/* Chest pain over time from text check-ins (1 = none or mild … 5 = worst) for the nurse and physician views.
   The bedside survey asks pain on a 0–10 scale, so it is not mixed into this chart.
   Plain script, no dependencies. painChartMarkup(points) returns HTML; points = [{at: ms, score: 1..5, src: 'text'}]. */
(function () {
  const L = 34, R = 14, T = 14, B = 28;      // plot margins inside the viewBox
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const clock = ms => new Date(ms).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'});
  const SRC = {text: 'Text check-in', voice: 'Voice check-in', survey: 'Bedside survey'};
  const LO = 1, HI = 5, SEVERE = 4;

  function niceStep(spanMin) {
    return [5, 10, 15, 30, 60, 120, 180, 240].find(s => spanMin / s <= 4) || 360;
  }

  function painChartMarkup(points, {title = 'Chest pain over time', now = Date.now(), width = 720} = {}) {
    const W = width, H = width < 500 ? 200 : 190;   // phones: a narrower drawing keeps the text readable
    const pts = (points || []).filter(p => Number.isFinite(p.at) && Number.isFinite(p.score)).sort((a, b) => a.at - b.at);
    if (!pts.length) return '';
    const t0 = pts[0].at, t1 = Math.max(pts.at(-1).at, Math.min(now, pts.at(-1).at + 3 * 3.6e6));
    const span = Math.max(t1 - t0, 20 * 60000), start = t0 - span * 0.04, end = t0 + span * 1.04;
    const x = t => L + (t - start) / (end - start) * (W - L - R);
    const y = v => T + (HI - v) / (HI - LO) * (H - T - B);
    const step = niceStep(span / 60000) * 60000;
    const ticks = [];
    for (let t = Math.ceil(start / step) * step; t <= end; t += step) ticks.push(t);
    const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.at).toFixed(1)},${y(p.score).toFixed(1)}`).join('');
    const last = pts.at(-1), first = pts[0];
    const marks = pts.map(p => {
      const cx = x(p.at).toFixed(1), cy = y(p.score).toFixed(1), label = `${p.score}/5 · ${SRC[p.src] || p.src} · ${clock(p.at)}${(p.note || p.said) ? ` · “${(n => n.length > 60 ? n.slice(0, 57) + '…' : n)(p.note || p.said)}”` : ''}`;
      const shape = p.src === 'survey'
        ? `<rect x="${cx - 4.5}" y="${cy - 4.5}" width="9" height="9" rx="1.5" class="pcx-mark"/>`
        : `<circle cx="${cx}" cy="${cy}" r="4.5" class="pcx-mark"/>`;
      return `<g class="pcx-pt" tabindex="0" data-tip="${esc(label)}" aria-label="${esc(label)}"><circle cx="${cx}" cy="${cy}" r="12" class="pcx-hit"/>${shape}</g>`;
    }).join('');
    const srcs = [...new Set(pts.map(p => p.src))];
    const change = pts.length > 1 ? last.score - first.score : 0;
    const summary = pts.length > 1
      ? `Now ${last.score}/5, ${change === 0 ? 'same as' : change > 0 ? `up ${change} from` : `down ${-change} from`} ${first.score}/5 at ${clock(first.at)}`
      : `${last.score}/5 at ${clock(last.at)}`;
    const peak = Math.max(...pts.map(p => p.score));
    return `<figure class="pcx" aria-label="${esc(title)}">
      <figcaption><strong>${esc(title)}</strong><span>${esc(summary)}${peak >= SEVERE && last.score < SEVERE ? ` · peaked at ${peak}/5` : ''}</span></figcaption>
      <div class="pcx-plot" style="max-width:${W}px"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}: ${esc(summary)}">
        <rect x="${L}" y="${y(HI)}" width="${W - L - R}" height="${y(SEVERE - 0.5) - y(HI)}" class="pcx-severe"/>
        <text x="${W - R - 4}" y="${y(HI) + 12}" text-anchor="end" class="pcx-band">Severe 4–5</text>
        ${[1, 2, 3, 4, 5].map(v => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="pcx-grid"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end" class="pcx-axis">${v}</text>`).join('')}
        ${ticks.map(t => `<text x="${x(t)}" y="${H - 8}" text-anchor="middle" class="pcx-axis">${clock(t)}</text>`).join('')}
        <path d="${line}" class="pcx-line"/>
        ${marks}
      </svg><div class="pcx-tip" role="status" hidden></div></div>
      ${srcs.length > 1 ? `<p class="pcx-legend"><span><svg width="12" height="12" aria-hidden="true"><circle cx="6" cy="6" r="4.5" class="pcx-mark"/></svg>${SRC.text}</span><span><svg width="12" height="12" aria-hidden="true"><rect x="1.5" y="1.5" width="9" height="9" rx="1.5" class="pcx-mark"/></svg>${SRC.survey}</span></p>` : ''}
      <details class="pcx-table"><summary>Show as a table</summary><table><thead><tr><th>Time</th><th>Pain</th><th>From</th><th>Said or wrote</th></tr></thead><tbody>
        ${pts.slice().reverse().map(p => `<tr><td>${clock(p.at)}</td><td>${p.score}/5</td><td>${SRC[p.src] || esc(p.src)}</td><td>${esc([p.said, p.note].filter(Boolean).join(' · '))}</td></tr>`).join('')}</tbody></table></details>
    </figure>`;
  }

  // One delegated hover/focus tooltip for every chart on the page.
  function showTip(g) {
    const fig = g.closest('.pcx'), tip = fig?.querySelector('.pcx-tip'), plot = fig?.querySelector('.pcx-plot');
    if (!tip || !plot) return;
    const box = g.querySelector('.pcx-mark').getBoundingClientRect(), host = plot.getBoundingClientRect();
    tip.textContent = g.dataset.tip; tip.hidden = false;
    const left = Math.min(Math.max(box.left + box.width / 2 - host.left, 60), host.width - 60);
    tip.style.left = left + 'px'; tip.style.top = (box.top - host.top - 8) + 'px';
  }
  const hide = e => { const tip = e.target.closest?.('.pcx')?.querySelector('.pcx-tip'); if (tip) tip.hidden = true; };
  document.addEventListener('pointerover', e => { const g = e.target.closest?.('.pcx-pt'); if (g) showTip(g); });
  document.addEventListener('pointerout', e => { if (e.target.closest?.('.pcx-pt')) hide(e); });
  document.addEventListener('focusin', e => { const g = e.target.closest?.('.pcx-pt'); if (g) showTip(g); });
  document.addEventListener('focusout', e => { if (e.target.closest?.('.pcx-pt')) hide(e); });

  window.painChartMarkup = painChartMarkup;
  /* Gather points from the two sources. */
  window.painPoints = ratings => (ratings || []).filter(r => r.score != null).map(r => ({at: r.at, score: r.score, src: r.via === 'voice' ? 'voice' : 'text', said: r.said || '', note: r.note || ''}));
  /* Notes and spoken answers, newest first. opts.title, opts.limit, opts.empty (text when there are none). */
  window.painNotesMarkup = (ratings, {title = 'Notes from the patient', limit = 5, empty = ''} = {}) => {
    const items = (ratings || []).filter(r => r.note || r.said).slice(-limit).reverse();
    if (!items.length) return empty ? `<p class="pcx-empty">${esc(empty)}</p>` : '';
    return `<div class="pcx-notes"><p class="pcx-notes-h">${esc(title)}</p><ul>${items.map(r => `<li><small>${clock(r.at)}${r.score != null ? ` · pain ${r.score}/5` : ''}${r.via === 'voice' ? ' · by voice' : ''}</small>${r.said ? `<span>“${esc(r.said)}”</span>` : ''}${r.note ? `<span>${esc(r.note)}</span>` : ''}</li>`).join('')}</ul></div>`;
  };
})();
