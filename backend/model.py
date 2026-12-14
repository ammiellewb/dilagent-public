"""Load the exported model and score a case.

The artifact is the plain dict written by heart_attack_final.ipynb (section 4):
features, impute_median, scale_mean, scale_sd, weight, intercept, definitions,
training. mi_model.joblib and mi_model.json hold the same dict. Scoring here is
the notebook's score() function.
"""

from __future__ import annotations

from functools import lru_cache
from hashlib import sha256
import json
import math
import os
from pathlib import Path
from typing import Optional

from extraction.config import REPO_ROOT, _read_dotenv

from backend.schemas import ClinicalInput, Contribution, Interval, ModelInfo, PredictResponse

DEFAULT_PATHS = ("models/mi_model.joblib", "models/mi_model.json", "mi_model.joblib", "mi_model.json")
REQUIRED_KEYS = ("features", "impute_median", "scale_mean", "scale_sd", "weight", "intercept")


MOCK_PATH = REPO_ROOT / "models" / "development" / "team_mock.json"


def selected_model() -> str:
    settings = _read_dotenv(REPO_ROOT / ".env")
    mode = os.environ.get("SIX_HOURS_MODE", settings.get("SIX_HOURS_MODE", "production")).lower()
    selection = os.environ.get("MODEL_SELECTION", settings.get("MODEL_SELECTION", "approved")).lower()
    if mode in {"production", "demo", "development"} and selection == "approved":
        return "approved"
    if mode == "development" and selection == "mock":
        return "mock"
    return "unavailable"


@lru_cache(maxsize=4)
def load_selected(path: Path, selection: str, modified_ns: int, size: int):
    """Cache by artifact, selection and filesystem revision."""
    artifact = load_artifact(path)
    marker = str(artifact.get("_note", "")) + str(artifact.get("training", {}).get("status", ""))
    illustrative = any(word in marker.casefold() for word in ("placeholder", "test fixture", "simulated bootstrap", "mock"))
    if selection == "approved" and illustrative:
        return None
    if selection == "mock" and (path != MOCK_PATH or not illustrative):
        return None
    features = artifact["features"]
    if not features or len(set(features)) != len(features):
        return None
    for feature in features:
        parameters = [artifact[name][feature] for name in ("weight", "scale_mean", "impute_median", "scale_sd")]
        if not all(math.isfinite(value) for value in parameters) or artifact["scale_sd"][feature] <= 0:
            return None
    if not math.isfinite(artifact["intercept"]):
        return None
    return {**artifact, "_kind": selection, "_version": sha256(path.read_bytes()).hexdigest()}


def model_path() -> Optional[Path]:
    """MODEL_PATH from the environment or .env, else the first default location that exists."""
    configured = os.environ.get("MODEL_PATH") or _read_dotenv(REPO_ROOT / ".env").get("MODEL_PATH")
    candidates = [configured] if configured else DEFAULT_PATHS
    for c in candidates:
        p = Path(c) if Path(c).is_absolute() else REPO_ROOT / c
        if p.is_file():
            return p
    return None


def load_artifact(path: Path) -> dict:
    if path.suffix == ".json":
        artifact = json.loads(path.read_text(encoding="utf-8"))
    else:
        import joblib

        artifact = joblib.load(path)
    missing = [k for k in REQUIRED_KEYS if k not in artifact]
    if missing:
        raise ValueError(f"{path.name} is not the expected model dict; missing keys: {missing}")
    return artifact


def derive_features(x: ClinicalInput) -> dict[str, Optional[float]]:
    """ClinicalInput -> the notebook's feature names. None means unknown (imputed at scoring).
    Includes the features cut from the final model, so an artifact with a different list still works."""
    log = lambda v: math.log10(max(v, 0.1))
    trop = x.troponin_ng_l
    cm = set(x.comorbidities)
    ecg = x.ecg
    f: dict[str, Optional[float]] = {
        "age": x.age,
        "male": None if x.sex is None else float(x.sex == "M"),
        "cm_count": float(len(cm)),
        "cm_ckd": float("Chronic kidney disease" in cm),
        "cm_diabetes": float("Diabetes" in cm),
        "cm_heart_failure": float("Congestive heart failure" in cm),
        "hx_ischemic_heart_disease": float(x.prior_ischemic_heart_disease),
        "trop_measured": float(len(trop) > 0),
        "trop_repeated": float(len(trop) > 1),
        "trop_log_max": log(max(trop)) if trop else 0.0,
        "trop_log_first": log(trop[0]) if trop else 0.0,
        "trop_abs_log_change": abs(log(trop[-1]) - log(trop[0])) if len(trop) > 1 else 0.0,
        "ecg_done": float(ecg is not None),
        "ecg_st_elevation": float(bool(ecg and ecg.st_elevation)),
        "ecg_st_depression": float(bool(ecg and ecg.st_depression)),
        "ecg_t_inverted": float(bool(ecg and ecg.t_inverted)),
        "ecg_q_pathological": float(bool(ecg and ecg.q_pathological)),
        "sx_chest_discomfort": float(x.symptoms.chest_discomfort),
        "sx_radiation": float(x.symptoms.radiation),
        "sx_sweating": float(x.symptoms.sweating),
        "sx_cough_fever": float(x.symptoms.cough_or_fever),
        "resp_rate_first": x.resp_rate_first,
    }
    return f


INTERVAL_LEVEL = 0.90


def bootstrap_interval(m: dict, used: dict[str, float]) -> Optional[Interval]:
    """Percentile interval over the refits stored in the model file by the notebook:
    m["bootstrap"] = {"intercept": [B], "coef": {feature: [B]}}, on raw (unscaled) feature values."""
    boot = m.get("bootstrap")
    if not boot or not boot.get("intercept"):
        return None
    probs = []
    for b, intercept in enumerate(boot["intercept"]):
        z = intercept + sum(boot["coef"][k][b] * used[k] for k in m["features"])
        probs.append(1 / (1 + math.exp(-z)))
    probs.sort()
    tail = (1 - INTERVAL_LEVEL) / 2
    pick = lambda q: probs[min(len(probs) - 1, max(0, round(q * (len(probs) - 1))))]
    return Interval(level=INTERVAL_LEVEL, low=round(pick(tail), 4), high=round(pick(1 - tail), 4),
                    method="bootstrap refits of the model, percentile", n_resamples=len(probs))


def predict(x: ClinicalInput, artifact: Optional[dict], source: str = "") -> PredictResponse:
    derived = derive_features(x)
    if artifact is None:
        return PredictResponse(model_status="pending", features=derived,
                               warnings=["Prediction model not loaded: put mi_model.joblib in models/ or set MODEL_PATH"])
    m, warnings, imputed, contributions = artifact, [], [], []
    z = m["intercept"]
    used: dict[str, Optional[float]] = {}
    for k in m["features"]:
        v = derived.get(k)
        if k not in derived:
            warnings.append(f"model feature {k!r} is not derived by the backend; training median used")
        if v is None:
            v = m["impute_median"][k]
            imputed.append(k)
        used[k] = v
        term = m["weight"][k] * (v - m["scale_mean"][k]) / m["scale_sd"][k]
        z += term
        contributions.append(Contribution(feature=k, value=v, log_odds=round(term, 4)))
    contributions.sort(key=lambda c: -abs(c.log_odds))
    mock = m.get("_kind") == "mock"
    interval = None if mock else bootstrap_interval(m, used)
    if mock:
        warnings.append("Illustrative prediction · development mock model.")
    elif interval is None:
        warnings.append("No uncertainty interval: the model file has no bootstrap section")
    t = {} if mock else m.get("training", {})
    return PredictResponse(
        model_status="ready",
        model=ModelInfo(kind=m.get("_kind", "approved"), version=m.get("_version"), name=m.get("model", "unknown"), target=m.get("target", "unknown"),
                        window_hours=m.get("window_hours", 6.0), n_features=len(m["features"]),
                        training=t, source=source),
        probability=round(1 / (1 + math.exp(-z)), 4),
        linear_predictor=z,
        interval=interval,
        prevalence=round(t["mi"] / t["n"], 4) if t.get("n") else None,
        features=used, imputed=imputed, contributions=contributions, warnings=warnings,
    )
