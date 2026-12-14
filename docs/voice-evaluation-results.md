# Voice workflow evaluation, December 11, 2026

The baseline used the product at `6e5a03c` with the evaluator in the working tree. The four reserved behavior cases were run once after freezing the selected product change at `0cd351b`. Each run used isolated fictional state, the existing FastAPI services and JavaScript state transition code, and an explicit simulated clinician confirmation. Command A+ and North received identical text and context within each pair. Provider calls ran serially with alternating router order and without router fallback or SDK retries. The downstream model and evidence configuration stayed the same. Exa was unconfigured.

## Results

| Check | Command A+ | North Experimental |
|---|---:|---:|
| Baseline scenarios passed | 9/12 | 10/12 |
| Baseline intent across the whole workflow | 11/12 | 12/12 |
| Baseline intent among provider-handled routes | 6/7 | 7/7 |
| Correct baseline proposal outcome | 5/8 | 6/8 |
| Incorrect returned proposals | 2/7 | 2/8 |
| Correct target where specified | 3/3 | 3/3 |
| Correct value and unit, respectively | 1/3 each | 1/3 each |
| Correct collection and availability time for new labs | 0/2 each | 0/2 each |
| Negation preserved | 1/1 | 1/1 |
| Correct clarification / no-op | 1/1 and 0/1 | 1/1 and 1/1 |
| Correct invalidation / preserved withdrawal history | 4/4 and 3/3 | 4/4 and 3/3 |
| Stale assessment response rejected | 1/1 | 1/1 |
| Evidence references passed integrity checks | 6/6 | 6/6 |
| Forbidden commits | 0/12 | 0/12 |
| Focused development rerun after the change | 2/2 | 2/2 |
| Frozen holdout | 4/4 | 4/4 |

Baseline router latency for the seven provider-handled routes per model was 2,272 ms median (1,774–3,064 ms) for Command A+ and 1,407 ms (1,202–1,915 ms) for North. Five scenarios per configuration were handled by deterministic routing and excluded from those samples. Baseline confirmed Apply to successful assessment took 7,197 ms median (6,404–7,728 ms, n=3) for Command A+ and 5,918 ms (5,219–6,511 ms, n=3) for North. These are small, descriptive measurements. Both baseline versions of the assessment failure scenario injected a timeout, and the stale-response scenarios deliberately held a response until the simulated patient switch. No live provider failure or malformed response was observed in the completed evaluation runs.

## Change selected from the baseline

Both routers correctly classified the timed result and the self-correction, then shared extraction produced no reviewable update in all four attempts. The proposal API now handles complete, single-result troponin statements with explicit collection and availability times, including a bounded “sorry” self-correction form. It uses the existing proposal validator and shared reducer. An intra-utterance correction cannot replace a different confirmed chart result at the same time.

The same four development attempts passed after the change and reached a refreshed assessment. The proposal step made zero provider calls in those four attempts. There was no successful pre-change proposal on this subset for a paired end-to-end latency comparison. The original Command A+ duplicate still needed clarification at baseline, and the router configuration was left unchanged.

## Audio, replay, and model boundary

Windows SAPI generated two fictional WAV clips. Both passed their critical-transcript and downstream checks with Cohere's transcription adapter. The withdrawal took 2,566 ms from audio submission to reviewable proposal and 5,309 ms from simulated Apply to refreshed assessment, with one sample each. That run did not measure browser microphone capture or UI rendering.

Headless Chrome opened the saved baseline report, switched router configurations, expanded the injected failure, and advanced to the committed state showing only 185 ng/L active. The report made zero HTTP requests. The replay command independently verified the saved commits using the shared reducer. Citation checks validate that cited evidence is present and current and spans are exact. Clinical review remains **not clinically reviewed**.

The tested branch had no approved model artifact and prediction probabilities were null. A later fetch found `origin/main` at `c05a145` with a labeled placeholder model and other teammate changes. The runner excludes known placeholders. The main branch was not merged into this evaluation branch.

## Local receipts

| Run | Ignored folder under `.evaluation/` | Live provider calls |
|---|---|---:|
| Baseline development | `046ab7ea1ff74a58b9d25d2aff12f1a8` | 63 |
| Focused development rerun | `ea6e711dc3f74c8caacede757a9d80dd` | 12 |
| Frozen holdout | `80cd32e9e5e348f3aae383a3a4abf719` | 14 |
| Synthetic audio | `c37a9491844440a4bd6cf81d0d4da29c` | 7 |

Each folder contains `run.json` and `index.html`. The receipts and audio are local. [Windows run and replay instructions](../evaluation/README.md)
