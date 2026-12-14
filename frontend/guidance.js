'use strict';
/* Guidelines and points to review, on the MI assessment tab.
   1. POST /evidence/search: excerpts from the closed CCS collection. Passages that cannot apply are removed in
      code and weak matches are not returned, so "nothing applies" is a normal result.
   2. POST /review/draft: Cohere drafts points to review from the whole case context. Each point must quote its
      passage word for word; the backend drops any that fail the quote, citation or wording checks.
   3. POST /evidence/web: only when the clinician asks. A question the collection did not answer is searched on
      allow-listed sites; names, dates and identifiers are stripped first and results are marked as not reviewed. */

function guidanceEl(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function passageLink(passage) {
  const a = guidanceEl('a', 'guidance-source', passage.title + ' ↗');
  a.href = passage.url; a.target = '_blank'; a.rel = 'noopener';
  return a;
}
/* Words of the patient's name, sent so the backend can remove them from a typed question. */
const redactTerms = p => [p.name, ...String(p.name || '').split(/\s+/)].filter(t => t && t.replace(/[^A-Za-z]/g, '').length >= 3);

async function runWebSearch(p, question, host) {
  host.replaceChildren(guidanceEl('p', 'tool-hint', 'Searching allow-listed sites…'));
  try {
    const r = await api('/evidence/web', {question: question.slice(0, 300), model_input: p.input, redact: redactTerms(p), top_n: 4});
    host.replaceChildren();
    host.append(guidanceEl('p', 'external-tag', r.label + ' · ' + r.allowed_domains.join(', ')));
    if (!r.passages.length) host.append(guidanceEl('p', 'tool-hint', 'Nothing relevant enough was found for this question.'));
    for (const passage of r.passages) {
      const item = guidanceEl('article', 'review-item external');
      item.append(passageLink(passage), guidanceEl('p', '', passage.text.length > 480 ? passage.text.slice(0, 478) + '…' : passage.text));
      host.append(item);
    }
    const sent = guidanceEl('details'); sent.append(guidanceEl('summary', '', 'What was sent'), guidanceEl('p', '', r.query + (r.removed.length ? '  (removed before sending: ' + r.removed.join(', ') + ')' : '')));
    host.append(sent);
    (r.warnings || []).forEach(w => host.append(guidanceEl('p', 'tool-hint', w)));
  } catch (error) { host.replaceChildren(guidanceEl('p', 'time-alert', error.message)); }
}

function webAskForm(p, placeholder) {
  const wrap = guidanceEl('div', 'web-ask'), form = guidanceEl('form', 'web-ask-form'), input = guidanceEl('input'), button = guidanceEl('button', 'button small', 'Search the web'), out = guidanceEl('div');
  input.maxLength = 300; input.minLength = 5; input.required = true; input.placeholder = placeholder; input.setAttribute('aria-label', 'Question to search on allow-listed sites');
  form.append(input, button);
  form.onsubmit = e => { e.preventDefault(); runWebSearch(p, input.value.trim(), out); };
  wrap.append(guidanceEl('p', 'section-label', 'A QUESTION THE GUIDELINES DID NOT ANSWER'), form,
    guidanceEl('p', 'tool-hint', 'Searches society and journal sites only. The patient’s name, dates and record numbers are removed before the question is sent; results are not reviewed.'), out);
  return wrap;
}

function reviewItemNode(p, item, passages) {
  const node = guidanceEl('article', 'review-item drafted'), passage = passages.find(x => x.id === item.quote_passage_id) || passages.find(x => item.passage_ids.includes(x.id));
  node.append(guidanceEl('h3', '', item.title), guidanceEl('p', 'review-question', item.review_question));
  if (item.findings?.length) { node.append(guidanceEl('p', 'section-label', 'FINDINGS CITED')); const ul = guidanceEl('ul', 'cited-findings'); item.findings.forEach(t => ul.append(guidanceEl('li', '', t))); node.append(ul); }
  if (item.guideline_quote) node.append(guidanceEl('p', 'section-label', 'GUIDELINE TEXT'));
  if (item.guideline_quote) { const quote = guidanceEl('blockquote', 'guideline-quote', '“' + item.guideline_quote + '”'); node.append(quote); }
  if (passage) node.append(passageLink(passage));
  if (item.unresolved.length) {
    node.append(guidanceEl('p', 'section-label', 'STILL TO CHECK'));
    for (const question of item.unresolved) {
      const row = guidanceEl('div', 'unresolved-row'), search = guidanceEl('button', 'text-button', 'Search the web →'), out = guidanceEl('div', 'unresolved-results');
      search.type = 'button'; search.onclick = () => runWebSearch(p, question, out);
      row.append(guidanceEl('span', '', question), search); node.append(row, out);
    }
  }
  const copy = guidanceEl('button', 'text-button', 'Copy to session note');
  copy.type = 'button';
  copy.onclick = () => { appendEncounterDraft(p, 'Point to review (draft, requires clinician review): ' + item.title + '\n' + item.review_question + (item.unresolved.length ? '\nStill to check: ' + item.unresolved.join('; ') : '')); toast('Copied to this patient’s session draft.'); };
  node.append(copy);
  return node;
}

function mountGuidelines(p) {
  const host = guidanceEl('section', 'panel');
  host.id = 'guidancePanel';
  host.dataset.guidelineReview = '';
  host.innerHTML = '<div class="panel-head"><div><h2>Guidelines and points to review</h2><p>CCS excerpts for these findings, and drafted points that quote them</p></div><button class="button small">Find guidance</button></div><div class="card-body" aria-live="polite"></div>';
  document.querySelector('#patientContent .workspace-grid > .stack').append(host);
  const button = host.querySelector('button'), body = host.querySelector('.card-body');
  const intro = guidanceEl('div', 'guidance-intro');
  const head = host.querySelector('.panel-head');
  head.before(intro);
  intro.append(head);
  const ecgQuotes = [...new Set(factsOf(p).filter(f => f.field === 'ecg_st_elevation').map(f => f.source_text).filter(Boolean))];
  if (p.confirmed && ecgQuotes.length) {
    const scope = guidanceEl('details', 'guideline-scope');
    scope.append(guidanceEl('summary', '', 'Compare guideline scope with the ECG'),
      guidanceEl('small', '', '2019 CCS/CAIC focused update · page 2'),
      guidanceEl('a', 'guidance-source', 'Reperfusion within 12 hours of symptom onset ↗'));
    const source = scope.querySelector('a');
    source.href = 'https://caic-acci.org/wp-content/uploads/2020/03/2019-STEMI-Guidelines.pdf#page=2';
    source.target = '_blank';
    source.rel = 'noopener';
    scope.append(guidanceEl('p', '', 'This section addresses patients with ST-elevation myocardial infarction.'),
      guidanceEl('small', '', 'Confirmed ECG finding · chart source'));
    ecgQuotes.forEach(quote => scope.append(guidanceEl('blockquote', '', quote)));
    intro.append(scope);
  }
  if (typeof similarVerdictsMarkup === 'function') host.insertAdjacentHTML('beforeend', similarVerdictsMarkup(p));
  const ready = p.confirmed && !!p.input;
  button.disabled = !ready;
  body.append(guidanceEl('p', 'tool-hint', ready ? 'Uses the confirmed findings and the current estimate. Nothing is searched until you ask.' : 'Confirm the chart to look for guidance.'));
  if (ready) body.append(webAskForm(p, 'e.g. How does kidney disease affect troponin interpretation?'));
  button.onclick = async () => {
    button.disabled = true;
    body.replaceChildren(guidanceEl('p', 'tool-hint', 'Looking for CCS passages that apply…'));
    try {
      const found = await api('/evidence/search', {question: 'Which CCS guideline passages apply to these findings?', model_input: p.input, facts: factsOf(p), top_n: 5});
      if (!host.isConnected) return;
      body.replaceChildren();
      if (!found.passages.length) {
        body.append(guidanceEl('p', 'guidance-empty', 'No passage in the CCS collection applies to these findings.'));
      } else {
        const status = guidanceEl('p', 'tool-hint', 'Drafting points to review from the passages…');
        body.append(status);
        let draft = null;
        try { draft = await api('/review/draft', {model_input: p.input, facts: factsOf(p), patient_id: p.fhirId || null, passages: found.passages}); }
        catch (error) { status.className = 'time-alert'; status.textContent = 'Points to review could not be drafted: ' + error.message; }
        if (!host.isConnected) return;
        if (draft) {
          status.remove();
          body.append(guidanceEl('p', 'section-label', 'POINTS TO REVIEW · DRAFT FOR CLINICIAN REVIEW'));
          if (draft.items.length) draft.items.forEach(item => body.append(reviewItemNode(p, item, found.passages)));
          else body.append(guidanceEl('p', 'guidance-empty', (draft.dropped.length ? 'Every drafted point was removed by the safety checks.' : draft.reason) || 'No point could be drafted that the passages support word for word.'));
          if (draft.dropped.length) { const d = guidanceEl('details'); d.append(guidanceEl('summary', '', `${draft.dropped.length} drafted point${draft.dropped.length > 1 ? 's' : ''} removed by the safety checks`)); draft.dropped.forEach(t => d.append(guidanceEl('p', 'tool-hint', t))); body.append(d); }
        }
        const list = guidanceEl('details'); list.open = !draft || !draft.items.length;
        list.append(guidanceEl('summary', '', `CCS passages found (${found.passages.length})`));
        for (const passage of found.passages) { const a = guidanceEl('article', 'review-item'); a.append(passageLink(passage), guidanceEl('p', '', passage.text)); list.append(a); }
        body.append(list);
      }
      (found.warnings || []).forEach(w => body.append(guidanceEl('p', 'tool-hint', w)));
      const q = guidanceEl('details'); q.append(guidanceEl('summary', '', 'Retrieval query'), guidanceEl('p', '', found.query)); body.append(q);
      body.append(webAskForm(p, 'Ask something the passages did not cover'));
    } catch (error) { body.replaceChildren(guidanceEl('p', 'time-alert', error.message)); }
    finally { button.disabled = false; }
  };
}
