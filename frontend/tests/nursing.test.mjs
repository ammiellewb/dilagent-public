import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createContext, runInContext} from 'node:vm';

const scripts = await Promise.all(['case-data.js', 'nursing.js'].map(name => readFile(new URL('../' + name, import.meta.url), 'utf8')));
function load(extra = {}) {
  const ctx = createContext({...extra});
  scripts.forEach(s => runInContext(s, ctx));
  return code => runInContext(code, ctx);
}
const fact = (field, value, status = 'present', source_text = value) => ({id: field, field, value, unit: '', status, source_text});
const shah = () => ({id: 'shah', revision: 1, confirmed: true, arrivedAt: new Date(Date.now() - 2 * 3.6e6).toISOString(),
  extraction: {facts: [fact('blood_pressure', '148/92 mmHg'), fact('heart_rate', '98 beats/min'), fact('respiratory_rate', '24 breaths/min'),
    fact('oxygen_saturation', '94%', 'present', 'Oxygen saturation 94% on room air'), fact('temperature', '37.1 °C'),
    fact('chest_pain', '', 'absent', 'Denies chest pain'), fact('ecg_st_elevation', '', 'absent', 'No ST elevation')]},
  temporal: {observations: [{id: 't1', test: 'troponin', value: 185, unit: 'ng/L', takenAt: 0, availableAt: 0.5},
    {id: 't2', test: 'troponin', value: 342, unit: 'ng/L', takenAt: 3, availableAt: 3.5}]}});

test('NEWS2 on Shah admission vitals: parts scored, unrecorded consciousness makes it incomplete, never normal', () => {
  const run = load({p: shah()});
  const s = run('news2(admissionVitals(p))');
  assert.equal(s.parts.rr, 2); assert.equal(s.parts.spo2, 1); assert.equal(s.parts.hr, 1); assert.equal(s.parts.sbp, 0);
  assert.equal(s.parts.temp, 0); assert.equal(s.parts.onO2, 0);
  assert.equal(s.parts.acvpu, null);
  assert.deepEqual([...s.incomplete], ['Consciousness']);
  assert.equal(s.total, 4); assert.equal(s.level, 'low');
  assert.equal(run('news2Label(news2(admissionVitals(p)))'), 'NEWS2 4 so far');
  assert.equal(run('news2Missing(news2(admissionVitals(p)))'), 'consciousness not recorded');
});

test('NEWS2 boundaries and bands', () => {
  const run = load();
  const v = o => JSON.stringify({rr: 16, spo2: 97, onO2: false, sbp: 120, hr: 70, acvpu: 'A', temp: 37, ...o});
  const total = o => run(`news2(${v(o)}).total`);
  assert.equal(total({}), 0);
  assert.equal(total({rr: 8}), 3); assert.equal(total({rr: 9}), 1); assert.equal(total({rr: 21}), 2); assert.equal(total({rr: 25}), 3);
  assert.equal(total({spo2: 91}), 3); assert.equal(total({spo2: 92}), 2); assert.equal(total({spo2: 95}), 1); assert.equal(total({spo2: 96}), 0);
  assert.equal(total({sbp: 90}), 3); assert.equal(total({sbp: 101}), 1); assert.equal(total({sbp: 220}), 3);
  assert.equal(total({hr: 40}), 3); assert.equal(total({hr: 131}), 3); assert.equal(total({hr: 111}), 2);
  assert.equal(total({temp: 35.0}), 3); assert.equal(total({temp: 39.1}), 2); assert.equal(total({onO2: true}), 2); assert.equal(total({acvpu: 'C'}), 3);
  assert.equal(run(`news2(${v({rr: 25})}).level`), 'low-medium');
  assert.equal(run(`news2(${v({rr: 22, hr: 115, spo2: 94})}).level`), 'medium');
  assert.equal(run(`news2(${v({rr: 25, hr: 115, spo2: 93})}).level`), 'high');
});

test('vitals frequency follows the NEWS2 response chart, capped at 4 h', () => {
  const run = load();
  assert.equal(run(`vitalsDue({level:'zero'}, 1).dueAt`), 5);
  assert.equal(run(`vitalsDue({level:'low'}, 1).interval`), 4);
  assert.equal(run(`vitalsDue({level:'medium'}, 1).dueAt`), 2);
  assert.equal(run(`vitalsDue({level:'low-medium'}, 1).interval`), 1);
  assert.equal(run(`vitalsDue({level:'high'}, 1).continuous`), true);
});

test('red flags: nurse-entered low SpO2 and new chest pain call the physician, with their source', () => {
  const p = shah();
  const store = {version: 1, patients: {shah: {vitals: [{id: 'n1', source: 'nurse', at: new Date().toISOString(), hour: 2,
    rr: 22, spo2: 91, onO2: false, sbp: 130, dbp: 80, hr: 104, acvpu: 'A', temp: 37, chestPain: 'new'}]}}};
  const run = load({p, store});
  const flags = run('redFlags(p, store, 2)');
  const calls = flags.filter(f => f.level === 'call').map(f => f.text);
  assert.ok(calls.some(t => /New chest pain/.test(t)));
  assert.ok(calls.some(t => /Low oxygen/.test(t)));
  assert.match(flags[0].source, /Nurse entry/);
  assert.equal(flags[0].level, 'call');
  const sum = run('nursingSummary(p, store)');
  assert.equal(sum.level, 'call');
  assert.match(sum.text, /NEWS2 \d+ · SpO₂ 91% · chest pain new/);
});

test('red flags: ST elevation from the chart, overdue repeat troponin, rising troponin; no nurse entry means no roster flag', () => {
  const p = shah();
  p.extraction.facts = p.extraction.facts.filter(f => f.field !== 'ecg_st_elevation').concat(fact('ecg_st_elevation', '', 'present', 'ST elevation in V2-V4'));
  p.temporal.observations = [p.temporal.observations[0]];
  const run = load({p, store: {version: 1, patients: {}}});
  const texts = run('redFlags(p, store, 4)').map(f => f.level + ':' + f.text);
  assert.ok(texts.some(t => t.startsWith('call:ST elevation')));
  assert.ok(texts.some(t => t.startsWith('urgent:Repeat troponin is overdue')));
  assert.equal(run('nursingSummary(p, store)'), null);
  const q = shah(); q.seen = {tropIds: ['t1']};
  const run2 = load({p: q, store: {version: 1, patients: {}}});
  assert.ok(run2('redFlags(p, store, 4)').some(f => f.level === 'urgent' && /not opened/.test(f.text)));
});

test('tasks: what is due next, soonest first', () => {
  const p = shah(); p.temporal.observations = [p.temporal.observations[0]];
  const run = load({p, store: {version: 1, patients: {}}});
  const tasks = run('nursingTasks(p, store, 2)');
  assert.deepEqual([...tasks.map(t => t.kind)], ['news2', 'troponin', 'vitals', 'window']);
  assert.equal(run('dueText(nursingTasks(p, store, 2)[1])'), 'in 1 h 00 min');
});

test('one ACVPU tap on the admission set completes NEWS2 and is attributed to the nurse', () => {
  const p = shah();
  const store = {version: 1, patients: {shah: {admissionAddenda: {acvpu: 'A', at: new Date().toISOString()}}}, escalations: []};
  const run = load({p, store});
  assert.equal(run('news2Label(news2(latestVitals(p, store)))'), 'NEWS2 4');
  assert.equal(run('news2(latestVitals(p, store)).incomplete.length'), 0);
  assert.match(run("vitalsSource(latestVitals(p, store), 'acvpu')"), /^Nurse · /);
  assert.ok(!run('redFlags(p, store, 2)').some(f => /so far/.test(f.text)));
});

test('chest pain is "Denies" with its source, never "None"', () => {
  const run = load({p: shah()});
  assert.deepEqual([...run('painLabel(admissionVitals(p))')], ['Denies', 'admission note']);
});

test('troponin trend: amber when rising, neutral otherwise, green only below a set limit', () => {
  const p = shah();
  const run = load({p, localStorage: {getItem: () => null, setItem() {}}});
  const t = run('troponinTrend(p, 4)');
  assert.equal(t.text, '342 ↑ from 185'); assert.equal(t.tone, 'amber');
  p.temporal.observations = [{id: 'a', test: 'troponin', value: 12, unit: 'ng/L', takenAt: 0, availableAt: .5}, {id: 'b', test: 'troponin', value: 11, unit: 'ng/L', takenAt: 3, availableAt: 3.5}];
  assert.equal(run('troponinTrend(p, 4)').tone, '');                     // no limit set: never green
  const store = {};
  const run2 = load({p, localStorage: {getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = v; }}});
  run2('saveTroponinLimit(26)');
  const g = run2('troponinTrend(p, 4)');
  assert.equal(g.tone, 'green'); assert.equal(g.text, '11 ↓ from 12');
  p.temporal.observations[1].value = 30;                                  // one above the limit and rising
  assert.equal(run2('troponinTrend(p, 4)').tone, 'amber');
});

test('an escalation takes priority on the physician roster', () => {
  const p = shah();
  const store = {version: 1, patients: {}, escalations: [{id: 'e1', patientId: 'shah', flagText: 'Troponin is rising', trigger: '185 → 342 ng/L', at: new Date().toISOString()}]};
  const run = load({p, store});
  const s = run('nursingSummary(p, store)');
  assert.equal(s.level, 'call'); assert.match(s.text, /^Escalated by nurse .* · Troponin is rising$/);
});
