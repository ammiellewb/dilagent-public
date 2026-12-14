# Patient and nursing views

Open an encounter in Dil. Use **Physician workspace** (the Dil menu on a phone), then choose **Patient view** or **Nurse view**. Each opens a new tab for that encounter. To rehearse with Shah, confirm the admission findings in the physician tab and watch the other two tabs update.

## Design decisions

| Evidence reviewed | Decision in Dil |
|---|---|
| The organizer’s Heart Attack Challenge asks how patients or physicians can use the estimate and understand next steps. The revised rubric scores clinical impact and the quality of the actual prediction. | Each audience sees the same chart revision. The patient gets a conversation guide. The nurse gets bedside observations and a handoff draft. Physician scoring, evidence retrieval and confirmed edits remain in the clinical workspace. |
| The CDC Clear Communication Index emphasizes one main message, everyday language and a clear action. | The patient sees one sentence about the available samples, then an optional list of values. The bedside call-bell instruction is visible without opening the numbers. [CDC Clear Communication Index](https://www.cdc.gov/ccindex/index.html) |
| MedlinePlus explains that troponin indicates heart muscle injury, that other conditions can raise it and that interpretation can require repeat measurements. An ECG records the heart’s electrical activity. | The guide describes the direction between documented samples. It gives a different explanation when only one result remains. The patient can expand definitions and read the source. [Troponin](https://medlineplus.gov/lab-tests/troponin-test/) · [ECG](https://medlineplus.gov/lab-tests/electrocardiogram/) |
| MedlinePlus encourages patients to make a list of questions and concerns before talking with the clinician. | A patient can select questions, add one in their own words and show the list at the bedside. The list lasts for the open tab. [Talking With Your Doctor](https://medlineplus.gov/talkingwithyourdoctor.html) |
| The Institute for Healthcare Improvement describes SBAR as a structure for communicating a situation, its background, an assessment and the action being requested. | The handoff cites active measurements by time, identifies charted history and lets the nurse add a bedside assessment and write the request. The copy action becomes available when the nurse enters a request on the confirmed revision. [IHI SBAR tool](https://www.ihi.org/library/tools/sbar-tool-situation-background-assessment-recommendation) |

[Patient screen](ui-review/care-views/patient-desktop.png) · [Nursing observations](ui-review/care-views/nurse-desktop.png) · [Handoff draft](ui-review/care-views/nurse-handoff.png)

## Nursing workspace

**My patients** (`care.html?view=nurse`) lists the nurse's patients, chosen under “Choose my patients” and saved in this browser. Each row shows time since arrival against the 6-hour window, the latest NEWS2 and when vitals are next due, the repeat troponin, and the top red flag. The list is sorted by who needs the physician now, then overdue care, then NEWS2. Repeat-troponin times for a chart that has not been pulled are marked as estimates and never raised above *Watch*.

**One patient** shows, from the top:
- **Red flags.** Rules in `frontend/nursing.js`, not AI. *Call now*: NEWS2 ≥ 7, new or worse chest pain, SpO₂ ≤ 91%, systolic ≤ 90 mmHg, ST elevation on the chart. *Urgent*: NEWS2 5–6 or any single parameter scoring 3, repeat troponin overdue, a rising troponin the physician has not opened. *Watch*: NEWS2 incomplete, 6-hour window closing. Each flag names the value that triggered it and its source, either the nurse entry with its time or the admission note with its quote.
- **Due next.** Vitals at the NEWS2 monitoring frequency (≥ 7 continuous, 5–6 or a single 3 hourly, otherwise every 4 h as the ED minimum), completing an incomplete NEWS2, the repeat troponin, and the window closing.
- **Vital signs.** Admission vitals read from the note plus every nurse entry, each value shaded by its NEWS2 points ([RCP NEWS2, 2017](https://www.rcp.ac.uk/improving-care/resources/national-early-warning-score-news-2/), SpO₂ scale 1). An unrecorded parameter is shown as “—” and makes the score *incomplete* (shown as “NEWS2 ≥ n”). It is never scored as normal. **Record vitals** adds a timestamped set.
- **Observations.** Troponin and ECG as before, plus home medicines, allergies and key labs (potassium, creatinine, haemoglobin, glucose) with their source quotes. Allergies are not among the extracted fields yet, so the sheet says to check the chart rather than implying none.

**SBAR.** Situation, Background and Assessment are assembled by code from the chart, the latest vitals and the active red flags. **Draft with Dil** sends those as numbered items to `POST /nursing/sbar`. Cohere drafts an assessment summary and a suggested request, and every line must cite the items. Lines that cite nothing, cite unknown items or state a percentage not in the items are removed and listed. Under the draft, **verified %** (lines that passed those checks) sits beside **AI confidence %** (`POST /confidence/rate`, Cohere's own rating of each line; not calibrated, and never a risk of disease). *Use as my request* copies the suggestion into the editable request box. A new chart revision or new vitals discards the draft.

**Physician roster.** When a nurse records vitals, the physician's patient list shows a flag such as “Nurse · NEWS2 6 · SpO₂ 91% · chest pain new · 11:06”, in red for a *Call now* flag. Nurse vitals are kept in their own browser store (`dil-nursing-v1`) and never change the chart, its revision or the model input.

## Data and workflow

Both views read the same browser case store as the physician workspace and use its existing first-six-hour troponin filter. They update when a physician tab saves a revision. A chart change clears the nursing request so an earlier draft cannot be copied against a later revision. Source quotations on the nursing sheet are available by opening the relevant finding. Unconfirmed extracted findings are identified on that sheet. Patient values and handoff preparation require confirmation. A patient estimate additionally requires an approved model matching the current artifact and chart revision. The illustrative model is available in the physician workspace.

The tabs are presentation modes for the synthetic local demo. They share storage within a browser profile and origin. Clinical deployments would need authenticated patient and staff identities, server-enforced encounter access and a delivery workflow for messages. Copying a handoff uses the browser clipboard. Patient questions stay on screen for discussion.

## Verify

Run `python docs/ui-review/care_views.py` against the local development preview (`SIX_HOURS_MODE=development MODEL_SELECTION=mock`). The browser check opens the views from the clinical workspace, confirms Shah, prepares questions, copies a handoff and applies a synthetic storage update to check how both views handle a withdrawn measurement. It checks mobile layout, cross-tab refresh and an unknown encounter ID. It also records nurse vitals, checks the NEWS2 score, the *Call now* flags, the physician roster flag and that nothing reached the chart store. Set `CARE_LIVE_DRAFT=1` to also request a real Dil SBAR draft and its confidence. Set `CARE_LIVE_UPDATE=1` to exercise a real typed copilot request and clinician-confirmed withdrawal instead of injecting the storage update. Automated checks establish prototype behavior. Patient comprehension, nurse usability and time saved require observed sessions with the intended users.

### Nursing workspace, round 2
- **Role switcher** "Physician | Nurse | Patient" in each top bar (physician: roster top bar and case desk bar). Plain same-tab links that keep the open patient (`index.html?view=physician&case=ID`, `care.html?view=nurse|patient&case=ID`), so Back works. With no patient open, Patient is disabled (the patient view is always about one patient).
- **Escalate to physician** on Call now / Urgent flags: a prefilled, editable note (flag, trigger, source, latest vitals). Saved to `dil-nursing-v1.escalations` only on Send; the flag then shows "Sent HH:MM". The physician roster shows "Escalated by nurse …" (and a toast in an open tab) until the physician opens the patient; the case shows the escalation strip.
- **Troponin on the board**: "342 ↑ from 185" in amber when rising; neutral when flat or falling. Green only when the team has set the assay 99th-percentile limit (physician Settings, `dil-troponin-limit-v1`) and every result is below it and not rising. No limit ships with the app.
- **NEWS2** reads "4 so far · consciousness not recorded" (sum of recorded values only). One-tap A/C/V/P/U completes the latest set; on the admission set it is stored as a nurse addendum and attributed to the nurse.
- **Chest pain** absent reads "Denies · admission note" with the quote on tap; never "None".
- **Board**: "Showing n of m" chip; unpulled charts with no vitals collapse to one quiet line with **Pull chart** (opens the physician page with `&pull=1`, which runs the normal pull).
- **Bedside record**: flags, due, vitals and voice first; troponin table, ECG and labs inside "Physician detail" (closed).
- **Nurse copilot** (Copilot button in the top bar, on every patient page; panel laid out like the physician copilot; speak, type or tap word-only prompts): `/voice/transcribe` → `/extract` on the nurse's words → a pending card of quote-checked vitals and findings. Nothing is saved until Confirm; a partial set starts a new vitals set and NEWS2 stays incomplete (no values carried over).
- Styling matches the physician workspace (palette, Inter, Copilot mic button).
