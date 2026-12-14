# Clinician workflow exercise

This exercise measures whether a physician detects a misfiled specimen, explains its effect on the assessment and finds the original evidence. It uses the organizer’s synthetic Shah note and an explicitly fictional laboratory correction. Model performance is evaluated separately inside HDN.

## Setup

Start the development preview with `./start-preview.ps1`. Use Python with Playwright and Chromium installed. Assign each consenting clinician one condition before the session, alternating or randomizing assignments across clinicians. Use a new participant for each run. Seeing the same correction twice introduces a learning effect.

Run `python -m evaluation.clinician_exercise --arm copilot` or `python -m evaluation.clinician_exercise --arm chart`. The chart condition opens the original note. The copilot condition prepares the supplied chart and illustrative model score in a disposable session. Keep the moderator console and rubric out of the participant’s view.

## Conduct and scoring

Read the same on-screen task verbatim to both groups. Let the participant choose how to use the record. Start the clock when they begin. Record each outcome in the console as the behavior occurs, and enter concrete hesitations such as “looked for the withdrawn result under Notes.” A lower score alone earns no credit. Give no hints. Finish when the clinician gives their handover or decides to stop.

| Key | Observable behavior |
|---|---|
| rise | Identifies that the 185 to 342 ng/L rise is unsupported after the correction. |
| remaining | Identifies the surviving 185 ng/L result and explains why a single result cannot establish a serial rise. |
| source | Shows the original repeat-result passage or archived source quote. |

The receipt records elapsed time, time to each independently observed outcome and hesitations. A missing observation stays null. Files remain in the ignored local `.evaluation/clinician-sessions` directory. Omit names, identifiers and real clinical information. Report participant counts and completion fractions by arm. Report times alongside incomplete tasks, and use the observed hesitations to guide revisions. With few sessions, describe observations and sample sizes directly. Browser and scripted smoke tests do not count as clinician sessions.

Run `python -m evaluation.clinician_exercise --summary` to report the session counts, completions, source-finding times and missing observations by arm.
