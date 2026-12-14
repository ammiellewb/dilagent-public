# Mr. Shah in 90 seconds

Use the illustrative prototype on port 8128 for rehearsals. Once the approved export is available, launch the judging configuration with `./start-preview.ps1 -Approved` on port 8130. Before presenting, review and confirm the organizer’s unchanged admission note, let the assessment finish, open Risk, and check microphone access. A fresh browser profile starts a new rehearsal. The mock rehearsal displays **Illustrative prediction** throughout.

| Time | Show and say |
|---|---|
| 0–15 s | Open on Shah. “Our question is the probability of MI at presentation, using the first six hours.” In the prototype, say "The development model gives an illustrative 62% for this chart." Open Model details for its actual drivers. For an approved run, read the percentage returned by that model. If the screen says **Prediction unavailable**, say that the approved export is pending. |
| 15–30 s | “His troponin went from 185 to 342 ng/L over three hours. The ECG shows T-wave inversion and Q waves without ST elevation. He has CKD G3b.” Tap the ECG row to show the chart wording and missing prior comparison. |
| 30–48 s | Tap the kidney-disease question. Show the answer, the confirmed fact and the linked passage. Read one line that changes how the result should be interpreted. Allow the live request to finish, or show its actual status. |
| 48–65 s | Start a fresh copilot turn. Ask “Does the STEMI reperfusion passage apply to this patient?” Open the citation. “This targets STEMI. His chart does not establish that indication. We can inspect the source and decide what else to review.” |
| 65–90 s | “Now a fictional correction. The lab says the three-hour sample belongs to a different encounter.” Request withdrawal of the 342 ng/L result, inspect the exact target and reason, then Apply. Show the surviving 185, the archived source and the assessment refresh. A single remaining sample cannot establish a serial rise. |

The [observed clinician exercise](../evaluation/CLINICIAN_EXERCISE.md) measures whether someone can find the source and explain the correction. Present measured counts only after observed sessions. Provider latency varies. Keep the source chart open if a request is still pending.
