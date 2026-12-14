# Dil-agent judge walkthrough

## The evening shift · five minutes

Run `./start-preview.ps1 -Approved -Port 8135` on Windows, then choose **Start tour** on the roster or in a physician chart. Use the arrows to move through the case. **Script** opens the speaker’s line and action for the current stop. The minus button hides the guide while you explore. **Esc** ends the tour. [Live workspace tour](http://127.0.0.1:8135/?tour=1)

| Time | Presenter | Workspace |
| --- | --- | --- |
| 0:00–1:15 | Mahek | Open on Shah’s estimate, rewind the troponin evidence, reveal the repeat, then ask the copilot what it means |
| 1:15–2:30 | Anirudh, then Ananya | Propose a correction, confirm it, inspect the before-and-after record, refresh the assessment and check guideline applicability |
| 2:30–3:45 | Ammielle | Verify the ECG source, explain a fitted driver, show held-out calibration, then show what happened with arrival-only inputs |
| 3:45–5:00 | Maggie | Open Cardiac symptom check-ins. Compare two time-stamped surveys and the SMS reminder. If the encounter is empty, identify the rehearsal example aloud. Show the SBAR handoff, then Shah’s plain-language heart blood test and check-in. |

On a fresh chart the untimed preparation screen points to **Confirm chart & score**. Review the findings, explicitly confirm, and choose **Begin tour**. An already confirmed chart opens directly on Shah’s current MI estimate. For a repeatable rehearsal of the original case, use a fresh browser profile. A prior confirmed withdrawal stays in the chart.

The first two evidence stops replay real scores calculated with only the eligible troponins changed. In the original approved-model fixture, 185 ng/L yielded 47.4%. Adding the 342 ng/L repeat yielded 61.6%. These are six-hour model comparisons using fixed non-lab inputs. The separate arrival-stage research appears later.

At the correction, **Use sample request** fills an empty composer. Send it and review the proposal before **Apply update**. With a confirmed edit the next two stops open the actual before-and-after record and current assessment. Skipping Apply uses the labelled recorded workflow. [Five-minute live presenter script](http://127.0.0.1:8135/tour-notes.html)

The illustrated story presentation has its own sequence. [Story presentation](http://127.0.0.1:8135/demo.html) · [Story run sheet](http://127.0.0.1:8135/demo.html?script)

## Short technical walkthrough

Start the development preview with `./start-preview.ps1` on Windows. Open the roster at [localhost:8128](http://127.0.0.1:8128/). Use the synthetic Shah encounter for the presentation. The walkthrough always scores the original challenge inputs, so it can be rehearsed without modifying a physician’s open chart.

## A 90-second presentation

| Time | On screen | Presenter |
| --- | --- | --- |
| 0–15 s | On the roster, drag the six-hour cutoff to arrival, then just past hour three. | “Shah arrived with shortness of breath and sweating, without chest pain. At arrival the chart contains a troponin of 185 ng/L. At three hours the repeat of 342 becomes available. This line connects his measurements.” |
| 15–30 s | Open **Explore how Dil-agent works**, select **Chart**, then **Troponin · 342**. | “We’re assessing possible acute MI using the first six hours. Select a finding and you can read the sentence that produced it. In the physician workspace, the doctor reviews the mapped inputs.” |
| 30–45 s | Open **Model scoring** and **Run Shah’s inputs**. | “The scorer returns the probability and each feature’s signed contribution. On this development build the probability is illustrative. The trained artifact and official evaluation are Ammielle’s part of the presentation.” |
| 45–60 s | Open **Guideline evidence** and **Retrieve passages**. Open a returned source. | “Cohere embeds the case question, retrieves Canadian Cardiovascular Society passages and reranks them. The physician can check the wording and population before requesting cited review questions.” |
| 60–77 s | Open **Confirmed updates**. In the recorded withdrawal scenario select **propose**, then the final **assessment**. | “Speech becomes editable text. A proposed correction waits for the physician. After confirmation the system keeps the history and refreshes the assessment. These steps and checks come from a recorded synthetic workflow.” |
| 77–90 s | Open **Care team** and select **Prepare handoff**. | “The nurse sees the confirmed chart revision and adds a request for the next shift. Shah can read his results in everyday language and tell the team how he feels.” |

The walkthrough supports keyboard arrows, chapter links and full screen. Retrieve passages before presenting if network latency is a concern, and leave that tab open. The retrieval and review buttons call the configured provider. Service failures remain visible. The roster shows the current browser chart, so use a fresh demo browser profile for the original two observations.

## What each screen runs

| Screen | Source and behavior |
| --- | --- |
| Six-hour graph | The roster uses the clinical timeline’s eligible, unretracted troponin observations in ng/L. Horizontal position is collection time. Availability controls when the result can appear. The playhead does not change the chart or rescore the patient. |
| Chart | The inspectable quotes and extracted facts come from the saved Cohere extraction of the organizer’s synthetic Shah note. In the physician workspace, coded encounter tables and the patient record can supply mapped fields. |
| Model | The walkthrough posts the saved inputs to the existing prediction API. Positive and negative bars show the active artifact’s signed contributions in log-odds. Development mode uses the mock. Approved mode displays an unavailable result when the selected artifact is missing. |
| Evidence | The walkthrough calls the existing CCS search and review endpoints. The review endpoint validates citations to known passages and facts. Its output is a draft for the clinician. |
| Revision | Scenario, router, stage, elapsed time, status and checks come from the exported evaluation traces. These are workflow checks on synthetic cases. Official model-performance reporting belongs to the HDN evaluation. |
| Care team | The nurse reads the physician’s browser-local case revision. The patient opens a shared visit brief and symptom survey from the workspace or bedside QR. The phone page only shows numerical blood results included in the shared, confirmed brief. |

The two-stage architecture follows the challenge and handbook. Training and evaluation took place inside HDN. The exported artifact and schema run locally. Only synthetic scenarios are used in the hackathon walkthrough. **Model development** links to the official grading plot. The five-minute presenter script includes the training report and recorded workflow for questions.

The screenshot and browser checks are in [the UI review directory](ui-review/judges/).
