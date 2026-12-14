# Voice evaluation and recorded replay

Run from the repository root in Windows PowerShell using the existing Python environment and Node. Live mode uses the app's credential loading. The normal server can stay running. The runner uses its own FastAPI TestClient instance and a Node worker with a fresh fictional case for each scenario.

```powershell
# Exercise deterministic stages and injected failures with no external calls.
.\.venv\Scripts\python.exe -B -m evaluation run --label offline

# Run the paired development suite through the real providers.
.\.venv\Scripts\python.exe -B -m evaluation run --live --split development --budget 64 --label baseline

# Rebuild a report from a saved run and verify saved commits with the current shared reducer.
.\.venv\Scripts\python.exe -B -m evaluation replay .\.evaluation\<run-id>\run.json

# Open the report path printed by either command. Replace <run-id> with the printed ID.
Start-Process .\.evaluation\<run-id>\index.html
```

The default runner has no external calls. A provider-dependent check can be unavailable in an offline report. Live provider attempts count against the supplied budget, including Exa if configured. The runner alternates model order, uses concurrency one for provider calls, and disables router fallback and SDK retries. Local deterministic routing appears separately. Successful latency measurements include individual samples, median, and range. Failures and timeouts remain visible, and timing excludes clinician review and browser rendering. A last-step provider outage test is deliberately injected and labeled.

Choose a subset with `--scenarios navigate timed-add self-correction withdraw` or a single requested router with `--router command` or `--router north`. Run the reserved behavior cases with `--split holdout` after fixing the development configuration. This suite has no connection to the protected prediction-model dataset.

To rerun a saved live selection with current code and fresh provider calls, pass the saved receipt. The runner checks the frozen suite and input hashes and restores the recorded model settings it can reproduce. It refuses incompatible downstream source or prediction artifacts. Fresh outputs can vary.

```powershell
.\.venv\Scripts\python.exe -B -m evaluation run --live --like .\.evaluation\<run-id>\run.json --budget 64 --label rerun
```

Compare text routes using the development or holdout splits. The audio split uses a single router by default in the commands below so ASR variability does not affect the paired metrics. The script produces authorized fictional synthetic audio in ignored storage and records its local voice. An alternate `--audio-dir` must contain only intentionally authored, authorized fictional audio with the frozen filenames.

```powershell
.\evaluation\generate-audio.ps1
.\.venv\Scripts\python.exe -B -m evaluation run --live --split audio --router command --budget 12 --label synthetic-audio
```

Each run prints a path to `run.json` and `index.html` under ignored `.evaluation/`. The receipt preserves frozen expectations, model and code identity, synthetic input hashes, stage outputs and durations, checks, and sanitized provider status and usage when returned. It omits raw audio, credentials, provider prompts, and private reasoning. A simulated confirmation requires both an explicit scenario step and a proposal matching the frozen independent criteria. Incorrect proposals fail the score even when Apply was withheld.

Open the HTML locally. Select a scenario and configuration, expand service attempts or the assessment diff, and use **Previous state** and **Next state** under **Recorded replay**. The HTML uses only saved state and blocks network requests. The replay command additionally verifies each saved commit by applying its recorded input to the production reducer. A browser can export manual review notes separately. Clinical interpretation defaults to **not clinically reviewed**. Citation checks validate identity, currency, and exact spans.

Audio runs exercise the real multipart adapter, transcription, and downstream workflow. They do not measure microphone capture or rendering. Prediction uses the production artifact when loaded and remains unavailable otherwise.
