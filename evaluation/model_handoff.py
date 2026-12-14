"""Build the judging slide from the approved scoring API and the ML team's evaluation receipt."""
import argparse
import base64
import hashlib
from html import escape
import json
import math
from pathlib import Path
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]


def slide(health, score, manifest, png):
    version = manifest["artifact_sha256"]
    model = score.get("model") or {}
    if not (health.get("model_selection") == "approved" and health.get("model_status") == "ready"
            and model.get("kind") == "approved" and score.get("model_status") == "ready"
            and len(version) == 64 and all(c in "0123456789abcdef" for c in version)
            and version == health.get("model_version") == model.get("version")):
        raise ValueError("The selected service must score Shah with the exact approved artifact in the receipt.")
    if not png.startswith(bytes.fromhex("89504e470d0a1a0a")) or hashlib.sha256(png).hexdigest() != manifest["png_sha256"]:
        raise ValueError("The PNG differs from the evaluation receipt.")
    provenance = manifest["official_evaluation_reference"].strip()
    if not provenance:
        raise ValueError("Supply the official held-out evaluation reference from the ML team.")
    probability = score.get("probability")
    if type(probability) not in (int, float) or not math.isfinite(probability) or not 0 <= probability <= 1:
        raise ValueError("The scoring service returned no probability.")
    encoded = base64.b64encode(png).decode("ascii")
    return f"""<!doctype html><html lang="en"><meta charset="utf-8"><title>Dil · Approved model</title>
<style>@page{{size:landscape;margin:10mm}}*{{box-sizing:border-box}}body{{font:17px system-ui;color:#182e29;margin:3vw}}
main{{display:grid;grid-template-columns:1fr 2fr;gap:3vw;align-items:center}}h1{{font:42px Georgia}}strong{{font-size:64px}}
img{{max-width:100%;max-height:64vh;object-fit:contain}}footer{{font:12px monospace;overflow-wrap:anywhere}}</style>
<h1>Dil · Approved MI model</h1><main><section><h2>Mr. Shah</h2><strong>{probability:.1%}</strong>
<p>Model estimate using the organizer’s admission chart and first six hours of results.</p></section>
<figure><img alt="Official held-out model evaluation graphic" src="data:image/png;base64,{encoded}">
<figcaption>Official held-out evaluation · {escape(provenance)}</figcaption></figure></main>
<footer>Artifact SHA-256 {version}<br>Official PNG SHA-256 {manifest["png_sha256"]}</footer></html>"""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("receipt", type=Path)
    parser.add_argument("png", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--url", default="http://127.0.0.1:8130")
    args = parser.parse_args()
    shah = json.loads((ROOT / "frontend/notes/shah-extraction.json").read_text(encoding="utf8"))
    with urlopen(args.url.rstrip("/") + "/health", timeout=15) as response:
        health = json.load(response)
    if health.get("model_selection") != "approved" or health.get("model_status") != "ready":
        parser.exit(1, "Prediction unavailable. An approved, ready service is required.\n")
    request = Request(args.url.rstrip("/") + "/predict", json.dumps(shah["model_input"]).encode(),
                      {"Content-Type": "application/json"})
    with urlopen(request, timeout=15) as response:
        score = json.load(response)
    html = slide(health, score, json.loads(args.receipt.read_text(encoding="utf8")), args.png.read_bytes())
    args.output.write_text(html, encoding="utf8")


if __name__ == "__main__":
    main()
