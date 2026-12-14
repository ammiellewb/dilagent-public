'use strict';
/* The cases on the roster. A case here is only an identity, a pointer to today's note and
   a FHIR patient id. Age, sex, history, results and symptoms are not written here: they come from
   extracting the note (POST /extract) and from the chart service (GET /chart/history).

   noteUrl stands in for the EHR's "current encounter note" until the chart service serves
   the note itself; the files are copies of extraction/fixtures/. */
const CASES = [
  {id: 'shah-demo', fhirId: 'shah-demo', name: 'Rohan Shah', initials: 'RS', bed: 'ED · Bed 12', reason: 'Shortness of breath and diaphoresis',
    source: 'Organizers’ supplied Mr. Shah scenario', noteUrl: 'notes/shah.txt', arrivedMinutesAgo: 160},
  {id: 'okafor-variant', demoCareStatus: 'review', fhirId: null, name: 'Adaeze Okafor', initials: 'AO', bed: 'ED · Bed 08', reason: 'Shortness of breath and diaphoresis',
    source: 'Independently authored fictional variant note', noteUrl: 'notes/okafor.txt', arrivedMinutesAgo: 205},
  /* Six more fictional patients for the ED board, notes assembled by demo_data/make_roster_notes.py. */
  {id: 'demo0002', demoCareStatus: 'monitoring', fhirId: 'DEMO0002', name: 'Luc Tremblay', initials: 'LT', bed: 'ED · Resus 2', reason: 'Chest pressure with sweating and nausea',
    source: 'Fictional demo case DEMO0002', noteUrl: 'notes/demo0002.txt', arrivedMinutesAgo: 260},
  {id: 'demo0003', demoCareStatus: 'pending', fhirId: 'DEMO0003', name: 'Simran Kaur', initials: 'SK', bed: 'ED · Bed 04', reason: 'Nausea, vomiting and fatigue',
    source: 'Fictional demo case DEMO0003', noteUrl: 'notes/demo0003.txt', arrivedMinutesAgo: 120},
  {id: 'demo0009', demoCareStatus: 'review', fhirId: 'DEMO0009', name: 'Isabelle Roy', initials: 'IR', bed: 'ED · Bed 10', reason: 'Breathless, chest discomfort since yesterday',
    source: 'Fictional demo case DEMO0009', noteUrl: 'notes/demo0009.txt', arrivedMinutesAgo: 140},
  {id: 'demo0012', demoCareStatus: 'monitoring', fhirId: 'DEMO0012', name: 'Ian Campbell', initials: 'IC', bed: 'ED · Bed 03', reason: 'Breathless with leg swelling',
    source: 'Fictional demo case DEMO0012', noteUrl: 'notes/demo0012.txt', arrivedMinutesAgo: 215},
  {id: 'demo0006', demoCareStatus: 'monitoring', fhirId: 'DEMO0006', name: 'Karim Haddad', initials: 'KH', bed: 'ED · Bed 06', reason: 'Leg swelling and reduced urine output',
    source: 'Fictional demo case DEMO0006', noteUrl: 'notes/demo0006.txt', arrivedMinutesAgo: 250},
  {id: 'demo0004', demoCareStatus: 'stable', fhirId: null, name: 'Minh Nguyen', initials: 'MN', bed: 'ED · Bed 15', reason: 'Sharp chest pain after exercise',
    source: 'Fictional demo case DEMO0004', noteUrl: 'notes/demo0004.txt', arrivedMinutesAgo: 320},
  /* Team test patients for the live demo: no note or chart, used to try text check-ins, notes and the bedside survey
     on our own phones. "Guest Test" is spare, for a judge's number. */
  ...[['maggie', 'Maggie', 'MT', 'Test 1'], ['ammielle', 'Ammielle', 'AT', 'Test 2'], ['ani', 'Ani', 'AT', 'Test 3'],
      ['mahek', 'Mahek', 'MT', 'Test 4'], ['ana', 'Ana', 'AT', 'Test 5'], ['guest', 'Guest', 'GT', 'Test 6']]
    .map(([id, first, initials, bed], i) => ({id: 'test-' + id, fhirId: null, name: first + ' Test', initials, bed: 'ED · ' + bed,
      reason: 'Demo test patient · text check-ins', source: 'Team test patient for the live demo (no chart)', arrivedMinutesAgo: 20 + i * 5})),
];
/* Fictional follow-up used by the "Insert demo ECG update" button (extraction/fixtures/ecg_update.txt). */
const DEMO_ECG_UPDATE = 'A prior ECG from 12 months earlier has now been retrieved. The clinician\'s comparison reports that the same T-wave inversions and pathological Q waves were present previously.';

// Fictional session notes for the prepared encounters, in minutes after arrival.
const DEMO_SESSION_NOTES = {
  'okafor-variant': [
    [10, 'Reports shortness of breath and sweating since this morning. Denies chest pain or syncope. History includes type 2 diabetes and hypertension.'],
    [45, 'Reviewed the admission ECG showing ST depression in V4–V6. No prior tracing is available for comparison. The ED note documents aspirin 324 mg.'],
  ],
  demo0002: [
    [5, 'Woke with persistent central chest pressure radiating to the left arm and jaw, with sweating and nausea. Symptoms did not ease with rest.'],
    [20, 'Reviewed the tracing obtained nine minutes after arrival. Anterior ST elevation and sinus tachycardia are documented.'],
  ],
  demo0003: [
    [10, 'Nausea and fatigue without chest pain or sweating. Reviewed the history of longstanding diabetes and rheumatoid arthritis.'],
    [55, 'Documented the lateral ST depression and T-wave inversion on the admission tracing. Serial troponin results are being tracked on the chart.'],
  ],
  demo0004: [
    [10, 'Sharp chest pain after exercise. Reviewed the history and the presenting complaint with the patient.'],
    [60, 'Admission ECG reviewed: sinus rhythm with no ST-segment abnormality documented. Patient remains listed as stable while the encounter is open.'],
  ],
  demo0006: [
    [10, 'One week of bilateral leg swelling, reduced urine output and weakness. Denies chest pain and breathlessness at rest.'],
    [60, 'Reviewed the documented stage 4 kidney disease, heart failure and prior left bundle branch block. Renal history recorded alongside the serial troponin measurements.'],
  ],
  demo0009: [
    [10, 'Reports chest heaviness and sweating yesterday evening. The heaviness has resolved, but walking across the room now causes breathlessness.'],
    [60, 'Reviewed the inferior Q waves and T-wave inversions on the admission tracing. The timing of yesterday’s symptoms is documented for cardiology review.'],
  ],
  demo0012: [
    [10, 'Five days of increasing breathlessness, difficulty lying flat and ankle swelling. Reports running out of diuretics last week. Denies chest pain.'],
    [60, 'Reviewed the admission tracing showing atrial fibrillation and the history of heart failure and stage 3 kidney disease. The patient is under monitoring.'],
  ],
};