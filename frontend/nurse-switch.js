'use strict';
/* Patient picker for the nurse view: a list in the top bar, with previous/next buttons.
   Patients with something to check (text check-in or bedside survey flags) are listed first.
   Reads `role` and `caseId` from care.js and the case list from cases.js. */
(function () {
  if (typeof role === 'undefined' || role !== 'nurse' || typeof CASES === 'undefined') return;
  const mast = document.querySelector('.mast');
  if (!mast) return;
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const bedOf = c => c.bed.replace(/^ED · /, '');
  let concerns = {};        // patient id -> short reason

  const go = id => { if (!id || id === caseId) return; const q = new URLSearchParams(location.search); q.set('case', id); q.set('view', 'nurse'); location.search = q.toString(); };
  function order() {
    const flagged = CASES.filter(c => concerns[c.id]), rest = CASES.filter(c => !concerns[c.id]);
    return {flagged, rest, all: [...flagged, ...rest]};
  }
  function paint() {
    const {flagged, rest, all} = order(), i = all.findIndex(c => c.id === caseId);
    const opt = c => `<option value="${esc(c.id)}" ${c.id === caseId ? 'selected' : ''}>${concerns[c.id] ? '⚠ ' : ''}${esc(bedOf(c))} · ${esc(c.name)}${concerns[c.id] ? ' — ' + esc(concerns[c.id]) : ''}</option>`;
    let box = document.getElementById('ptSwitch');
    if (!box) {
      mast.insertAdjacentHTML('beforeend', '<nav class="pt-switch" id="ptSwitch" aria-label="Switch patient"></nav>');
      box = document.getElementById('ptSwitch');
      box.addEventListener('change', e => { if (e.target.id === 'ptSelect') go(e.target.value); });
      box.addEventListener('click', e => { const b = e.target.closest('[data-go]'); if (b) go(b.dataset.go); });
    }
    const focused = document.activeElement?.id === 'ptSelect';
    if (focused) return;                          // don't redraw under someone choosing
    box.innerHTML = `<button type="button" class="pt-step" data-go="${esc(all[(i - 1 + all.length) % all.length]?.id || '')}" aria-label="Previous patient">‹</button>
      <label class="pt-pick"><span class="sr-only">Patient</span><select id="ptSelect">
        ${flagged.length ? `<optgroup label="Needs checking (${flagged.length})">${flagged.map(opt).join('')}</optgroup><optgroup label="Other patients">${rest.map(opt).join('')}</optgroup>` : all.map(opt).join('')}
      </select></label>
      <button type="button" class="pt-step" data-go="${esc(all[(i + 1) % all.length]?.id || '')}" aria-label="Next patient">›</button>
      ${flagged.length ? `<span class="pt-count" title="Patients with check-in or survey flags">${flagged.length} to check</span>` : ''}`;
  }
  async function refresh() {
    const next = {};
    try {
      const [checks, links] = await Promise.all([fetch('/pain-checks').then(r => r.ok ? r.json() : []), fetch('/patient-view/links').then(r => r.ok ? r.json() : [])]);
      for (const l of links) { const f = l.submissions?.at(-1)?.flags; if (f?.length) next[l.patient_id] = f[0]; }
      for (const c of checks) if (c.flags?.length) next[c.patient_id] = c.flags[0];      // check-in flags win
    } catch { /* keep the last known list */ }
    concerns = next;
    paint();
  }
  paint();
  refresh();
  setInterval(() => { if (!document.hidden) refresh(); }, 15000);
})();
