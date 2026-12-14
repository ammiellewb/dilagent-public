# Product and visual verification

## Decision review

- [Confirmed ECG comparison](decision-review/ecg-comparison.png) and [confirmed specimen withdrawal](decision-review/withdrawal-comparison.png). The live development session started at 61.59%, retained that illustrative score after historical ECG context, and returned 47.32% after withdrawal. The refreshed assessment and cited review both completed. An earlier live attempt left the interpretation awaiting review after a provider timeout.
- [Review-first controls](decision-review/review-first-laptop.png) and [phone layout](decision-review/review-first-mobile.png). Missing and conflicting findings precede model drivers. The source and editable value stay together.
- [Arrival evidence](decision-review/arrival-laptop.png) and [phone layout](decision-review/arrival-mobile.png). The supplied arrival view shows 185 ng/L. A separate synthetic timing check withheld the three-hour result until its simulated four-hour reporting time.
- [Clinician exercise](../../evaluation/CLINICIAN_EXERCISE.md). The two exercise modes and receipt scoring were smoke-tested. No clinician sessions were conducted in this release.

Run `python docs/ui-review/decision_review.py` for the desktop and phone checks. The live clinical flow also checks the unchanged ECG score and the revised withdrawal comparison.

## Physician copilot release

| Interaction | Laptop | Phone |
|---|---|---|
| Confirmed illustrative score and active-model drivers | [Risk](copilot/risk-laptop.png) | [Risk](copilot/risk-mobile.png) |
| Signed contributions | [Drivers](copilot/drivers-laptop.png) | [Drivers](copilot/drivers-mobile.png) |
| Select a troponin measurement and inspect its source | [Evidence](copilot/evidence-laptop.png) | [Evidence](copilot/evidence-mobile.png) |
| Speak, type or use a clinical shortcut | [Copilot](copilot/copilot-laptop.png) | [Copilot](copilot/copilot-mobile.png) |
| Active microphone and reachable Stop control | [Recording](copilot/listening-synthetic-input-laptop.png) | [Recording](copilot/listening-synthetic-input-mobile.png) |

The [first pass](copilot/first-risk-laptop.png) put the case views in a rail and the responsive ribbon beside the estimate. On a short laptop, the review action fell below the fold and the workspace title repeated the brand. The second pass shortened the hero and introduced the current view in the breadcrumb. The toast moved above the phone dock. Inspecting the [second-pass voice panel](copilot/second-copilot-mobile.png) showed that the microphone state and typing area blended together. The final pass gave recording its own input surface, kept the development label visible during scroll and checked that returning by voice to the current view closes the panel and focuses the requested finding.

The live rehearsal used a [synthetic microphone](copilot/listening-synthetic-input-laptop.png), opened a [cited answer](copilot/grounded-answer-mobile.png), inspected the [proposed withdrawal](copilot/proposed-withdrawal-mobile.png) and completed the [case refresh](copilot/refreshed-history-laptop.png) at revision 5.

Run `python docs/ui-review/copilot_review.py` with the development server on port 8128. It confirms a disposable case through the normal chart form, checks signed drivers and source lookup, exercises navigation, and verifies pointer response, opt-in tilt with simulated orientation events, and reduced motion. The width checks cover all six case surfaces from 320 to 1440 pixels.

The configured Python suite passed all 150 tests, including live provider checks. All 20 frontend regressions passed. The browser recording check used a synthetic microphone. Physical phone sensors and presentation-room acoustics remain untested.

## Approved configuration and earlier iterations

| View | Before | Release |
|---|---|---|
| Desktop, 1440 × 900 | [Team workspace](before-desktop.png) | [Risk](final-desktop.png) |
| Mobile, 390 × 844 | [Team workspace](before-mobile.png) | [Risk](final-mobile.png) |
| Laptop, 1366 × 768 | | [Risk](final-laptop.png) |
| Tablet, 834 × 1112 | | [Risk](final-tablet.png) |

## Screenshot-driven changes

| Inspection | Findings and changes |
|---|---|
| Baseline → [first desktop](pass1-desktop.png) and [mobile](pass1-mobile.png) | The initial route led to the roster, the selected patient opened on intake instructions, and mobile extended to 549 CSS pixels. Made Shah the entry point, put the risk state at the top and replaced the sidebar with a responsive patient header. |
| First pass → [second desktop](pass2-desktop.png) and [mobile](pass2-mobile.png) | The wordmark wrapped on mobile, header actions stacked, and the voice caption broke across lines. Kept header controls inline, sized mobile typography and tightened the voice control. |
| Second pass → [third desktop](pass3-desktop.png) and [mobile](pass3-mobile.png) | Missing model weights left little clinical context in view, the patient switch required the roster, and confirmed changes were difficult to find. Added the source-labeled troponin strip, direct patient selector and History view. |
| Third pass → release | On a short laptop the review action fell below the viewport. The mobile orb floated apart from its label. The original button CSS also overrode HTML hidden states inside voice. Shortened the laptop hero, grouped the mobile voice controls and enforced hidden state. Spoken navigation collapses voice and focuses the trend. Added a close control and real amplitude response in the open panel. |

The final polish replaced the voice sculpture with a labeled Dictation control and a live input meter. The patient name opens the switcher. A navy masthead, underlined tabs and a two-point series keep the admission chart and prediction in view.

| Polish pass | What changed |
|---|---|
| [Previous desktop](pre-polish-desktop.png) and [mobile](pre-polish-mobile.png) | The animated control occupied more space than the chart. The Risk view now gives that space to the measured values, their units and collection times. |
| [First desktop revision](polish-first-desktop.png) and [mobile](polish-first-mobile.png) | Inspection exposed a wrapped wordmark and uneven header spacing. The navigational hierarchy and small-screen spacing were tightened. |
| [Release desktop](final-desktop.png), [mobile](final-mobile.png) and [mobile chart](chart-mobile.png) | Checked six case views at widths of 320, 390 and 1366 pixels for horizontal overflow. The approved configuration shows its actual unavailable state. |

In the latest live development run, the reviewed input scored 61.59%. Adding the historical ECG comparison preserved that value. Withdrawing the fictional misfiled three-hour result left 185 ng/L, changed only the troponin series in the prediction input and produced 47.32%. Both values came from the illustrative model. The case finished at revision 5 with refreshed assessment items and a guideline-linked review. Two completed development rehearsals measured 3.97 and 3.63 seconds from Stop to trend navigation using synthetic audio.

## Interaction captures

- [Illustrative reading on laptop](illustrative-risk-laptop.png), [on mobile](illustrative-risk-mobile.png) and [underlying model contributions](illustrative-explanation-laptop.png). The voice and confirmed-update captures below are also from the development run.

- [Model details](explanation-desktop.png), [mobile voice](voice-mobile.png), [mobile source chart](chart-mobile.png)
- [Browser listening with synthetic WAV input](listening-synthetic-input-laptop.png), [live transcription in progress](transcribing-laptop.png), [spoken navigation result](spoken-trend-laptop.png)
- [Clinical answer with a source expanded](grounded-answer-laptop.png), [guideline-linked review](clinical-review-laptop.png)
- [Proposed withdrawal](proposed-withdrawal-laptop.png), [immediate post-Apply state](after-apply-laptop.png), [refreshed case history](refreshed-history-laptop.png)
- [Permission-denied typed fallback](microphone-error-mobile.png), [recorded service trace](recorded-replay-mobile.png)

## Verification results

- Integrated baseline Python suite had 128 passes, two evaluator failures and six skips. The final polish suite had 144 offline passes and six opt-in skips. With live Cohere access and the synthetic WAV enabled, the full suite passed all 150 tests, including both voice routers, transcription, chart extraction and ECG update. Node passed 20 of 20 voice and workspace tests.
- Separate live checks passed for both router configurations, transcription, Shah extraction and ECG update. The opt-in router checks measured Command A+ at 3,755 ms median and North at 2,145 ms median across three provider-handled routes each. A 3.78-second synthetic clip took 1,267 ms on the transcription endpoint.
- An earlier approved-mode browser exercise confirmed the chart, recorded a synthetic audio device, encoded it, transcribed through Cohere, navigated to the series, asked a grounded question, opened a citation, reviewed and applied an old ECG update, then reviewed and applied the fictional withdrawal. The final revision was 4 with 185 ng/L as the sole active troponin. Retrieval and review drafting returned HTTP 200. Physical microphone acoustics and permissions on the presentation hardware still need a check.
- Three successful browser runs measured approximately 3.26, 3.54 and 6.50 seconds from Stop to trend navigation, including screenshot automation. These are local synthetic-audio observations. One fresh mobile Chromium session reached loaded chart and risk controls in 1.71 seconds.
- The recorded holdout replay rechecked two commits with zero reducer mismatches. The developer panel includes both router configurations across four frozen workflow scenarios. The offline runner completed with zero provider calls.
- No authorized prediction artifact or held-out challenge PNG was supplied. Numerical parity and imputation are tested with isolated test weights. Clinical validation and held-out model performance are separate from workflow QA.

## Reproduce the browser checks

Install Python Playwright and Pillow and install Playwright Chromium. Run the app on port 8128. Use `python docs/ui-review/capture.py final` for fresh reduced-motion captures. For the live prototype workflow, set `VERIFY_MOCK=1` and run `python docs/ui-review/clinical_flow.py`. With that flag unset, the workflow checks the approved server on port 8130. To exercise browser capture, set `VOICE_LIVE_WAV` to an absolute path to a fictional spoken navigation WAV. The browser test uses a disposable context. `APP_URL` and `CHROME_BINARY` override the local URL and Chromium executable.

