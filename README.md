# Dil-agent

A heart attack early-warning model and clinician workspace, built in about 21 hours at the Canada–India AI Hackathon (Cohere, Toronto, December 10–11, 2026).

The challenge: heart attacks can be missed in patients who come to hospital for other reasons or without typical symptoms. Teams trained a model on a synthetic dataset of hospital encounters to estimate the probability of a myocardial infarction (MI) from the first six hours of data, then built a tool around it that helps a physician act on the estimate.

This is a hackathon prototype on synthetic and fictional data. It is not a medical device and has had no clinical validation.

## What it does

1. **Reads the chart.** Cohere Command extracts findings from the admission note, each tied to the sentence it came from. The physician confirms or corrects them before anything is scored.
2. **Scores the encounter.** A logistic regression over 20 inputs returns the MI probability and each input's signed contribution, so the physician can see why the number is what it is.
3. **Updates as results arrive.** A repeat troponin rescores the patient, and the history keeps every revision with its inputs.
4. **Grounds the next step.** Questions are answered from Canadian Cardiovascular Society guideline passages retrieved with Cohere Embed and Rerank, with citations.
5. **Carries it to the bedside.** A nurse view drafts the handoff, and a patient view explains the tests in plain language without showing the risk number.

Nothing written by a language model reaches the chart or the score until a clinician confirms it.

## Results

The model was trained on 12,000 synthetic encounters (637 with MI, 5.3%) and graded once by the organisers' script on a held-out test set of 3,000 encounters (159 with MI).

| Metric | Held-out test set |
|---|---|
| AUROC | 0.889 (95% bootstrap interval 0.863 to 0.915) |
| Brier score | 0.038 |
| Calibration slope / intercept | 1.055 / 0.113 |
| Mean absolute calibration error | 0.008 |
| Share of all MIs in the top 10% of scores | 60% |

Cross-validated AUROC on the training data was 0.871.

### How early can it be trusted?

The model was fitted on the full six hours. Scored with only what is known at earlier points, it loses accuracy, so each stage was also refitted on its own inputs.

| Data available | Hours | Six-hour model AUROC | Stage-specific refit AUROC |
|---|---|---|---|
| Arrival | 0 | 0.763 | 0.784 |
| ECG and vitals | 1.5 | 0.822 | 0.835 |
| First troponin | 3 | 0.883 | 0.881 |
| Six hours | 6 | 0.889 | 0.889 |

The refits help before the first troponin and add nothing after it.

### Modelling notes

- **Missing tests are signal.** A troponin or ECG that was never ordered usually means nobody suspected a cardiac cause, so each has an explicit "measured" flag instead of an imputed value.
- **Troponin change is U-shaped.** Both a sharp rise and a sharp fall mark acute injury, so the model uses the absolute log change between first and last result.
- **Fewer features, same accuracy.** Paired bootstrap comparisons cut 26 candidate inputs to 20 with no measurable loss, and showed that gradient-boosted trees did not beat logistic regression.
- **One model across five hospitals.** Testing habits differ between sites but the troponin scale and MI rate do not, so there is no hospital input.

The notebooks are in `models/`. They were run inside the organisers' protected data environment and are committed without outputs.

## Data and model

- The challenge dataset stays in the organisers' environment under its terms of use. No rows or labels from it are in this repository.
- **The trained weights are not included.** Without them the app runs and shows "Prediction unavailable" where the estimate would be, and the tests that need weights are skipped.
- Every patient in the app is fictional. Mr. Shah is the organisers' supplied synthetic case; the other eleven were written by hand (`demo_data/`).
- `backend/ccs_passages.json` holds short excerpts from published Canadian Cardiovascular Society guidelines, each with its source, for retrieval only.

## Run it

Needs Python 3.12 or newer.

```bash
python -m venv .venv
.venv/bin/pip install -r requirements.txt
cp .env.example .env          # add COHERE_API_KEY for extraction, retrieval and voice
.venv/bin/uvicorn backend.app:app --port 8000
```

Open http://localhost:8000. To score, put a model export with the layout described in `backend/model.py` at `models/mi_model.json`, or set `MODEL_PATH` in `.env`.

```bash
.venv/bin/python -m pytest -q          # backend
cd frontend && node --test tests/*.mjs # frontend
```

## Layout

| Path | Contents |
|---|---|
| `models/` | Exploratory, final and staged-model notebooks |
| `backend/` | FastAPI app: scoring, fact-to-input mapping, retrieval, copilot, nursing and patient endpoints |
| `extraction/` | Cohere note extraction with quote checking |
| `chart/` | Read-only MCP server that serves past records as FHIR R4 resources |
| `frontend/` | Physician, nurse and patient views in plain HTML, CSS and JavaScript |
| `demo_data/` | Scripts and tables for the fictional cases |
| `evaluation/` | Replayable workflow evaluation for the voice copilot |
| `docs/` | Demo walkthroughs and interface screenshots |

## Team

Ammielle Wambo Becker (risk model, scoring backend, chart server, demo data), Anirudh Dabas, Maggie Lu, Mahek Patel and Ananya.
