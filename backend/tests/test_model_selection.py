"""Mode boundaries and numerical parity against the team's six-hour export contract."""
import json
import math

import pytest
from fastapi.testclient import TestClient

from backend import model
from backend.app import app
from backend.tests.test_api import SHAH


FEATURES = (
    "age male cm_count cm_ckd cm_heart_failure hx_ischemic_heart_disease "
    "trop_measured trop_repeated trop_log_max trop_abs_log_change "
    "ecg_done ecg_st_elevation ecg_st_depression ecg_t_inverted ecg_q_pathological "
    "sx_chest_discomfort sx_radiation sx_sweating sx_cough_fever resp_rate_first"
).split()


@pytest.fixture
def configured(monkeypatch, tmp_path):
    monkeypatch.setenv("MODEL_PATH", str(tmp_path / "approved.json"))

    def configure(mode, selection):
        monkeypatch.setenv("SIX_HOURS_MODE", mode)
        monkeypatch.setenv("MODEL_SELECTION", selection)
        return TestClient(app)

    return configure


@pytest.mark.parametrize("mode,selection", [
    ("production", "approved"), ("demo", "approved"), ("development", "approved"),
    ("production", "mock"), ("demo", "mock"), ("invalid", "mock"),
    ("development", "typo"),
])
def test_no_implicit_mock(configured, mode, selection):
    client = configured(mode, selection)
    assert client.get("/health").json()["model_status"] == "pending"
    assert client.post("/predict", json=SHAH).json()["probability"] is None


def test_approved_never_loads_renamed_team_mock(configured, tmp_path):
    (tmp_path / "approved.json").write_bytes(model.MOCK_PATH.read_bytes())
    assert configured("demo", "approved").post("/predict", json=SHAH).json()["probability"] is None


def test_mock_contract_and_contributions(configured):
    client = configured("development", "mock")
    artifact = json.loads(model.MOCK_PATH.read_text())
    assert artifact["features"] == FEATURES
    assert artifact["definitions"]["troponin_unit"] == "ng/L"
    for name in ("weight", "scale_mean", "scale_sd", "impute_median"):
        assert set(artifact[name]) == set(FEATURES)
    result = client.post("/predict", json=SHAH).json()
    values = [64, 1, 3, 1, 0, 0, 1, 1, math.log10(342), abs(math.log10(342/185)),
              1, 0, 0, 1, 1, 0, 0, 1, 0, 24]
    assert result["features"] == pytest.approx(dict(zip(FEATURES, values)))
    terms = {f: artifact["weight"][f]*(v-artifact["scale_mean"][f])/artifact["scale_sd"][f]
             for f, v in zip(FEATURES, values, strict=True)}
    expected = 1/(1+math.exp(-artifact["intercept"]-sum(terms.values())))
    assert result["probability"] == round(expected, 4)
    assert {c["feature"]: c["log_odds"] for c in result["contributions"]} == {
        f: round(v, 4) for f, v in terms.items()}
    assert result["model"]["kind"] == "mock"
    assert result["model"]["version"] == client.get("/health").json()["model_version"]
    assert result["interval"] is None and result["model"]["training"] == {}
    missing = client.post("/predict", json={}).json()
    assert set(missing["imputed"]) == {"age", "male", "resp_rate_first"}
    for f in missing["imputed"]:
        assert missing["features"][f] == artifact["impute_median"][f]
    assert missing["features"]["trop_measured"] == missing["features"]["trop_log_max"] == 0
    single = client.post("/predict", json={"troponin_ng_l": [0]}).json()
    assert single["features"]["trop_log_max"] == -1
    assert single["features"]["trop_abs_log_change"] == 0


def test_selection_precedence_with_both_files(configured, tmp_path):
    # Controlled test export with distinguishable coefficients; never used by a running app.
    artifact = model.load_artifact(model.MOCK_PATH)
    weights = {k: 0 for k in FEATURES}
    test_export = {k: artifact[k] for k in model.REQUIRED_KEYS}
    test_export.update(intercept=0, weight=weights)
    (tmp_path / "approved.json").write_text(json.dumps(test_export))
    for mode in ("demo", "production", "development"):
        score = configured(mode, "approved").post("/predict", json=SHAH).json()
        assert score["model"]["kind"] == "approved" and score["model"]["source"] == "approved.json"
        assert score["probability"] == 0.5
        assert all(c["log_odds"] == 0 for c in score["contributions"])
    assert configured("development", "mock").post("/predict", json=SHAH).json()["model"]["kind"] == "mock"



def test_unusable_approved_artifact_does_not_enable_mock(configured, tmp_path):
    artifact = model.load_artifact(model.MOCK_PATH)
    test_export = {k: artifact[k] for k in model.REQUIRED_KEYS}
    test_export["scale_sd"]["age"] = 0
    (tmp_path / "approved.json").write_text(json.dumps(test_export))
    client = configured("development", "approved")
    assert client.get("/health").json()["model_status"] == "pending"
    assert client.post("/predict", json=SHAH).json()["probability"] is None
