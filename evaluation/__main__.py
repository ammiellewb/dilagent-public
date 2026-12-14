"""Run frozen fictional scenarios or render a saved evaluation without provider calls."""

import argparse
import hashlib
import json
import os
import platform
import queue
import subprocess
import threading
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

from backend import assessment, evidence, voice, voice_provider
from backend.app import current_model
from backend.voice_guideline import COLLECTION_VERSION, guideline_collection
from backend.voice_prediction import _fingerprint
from evaluation.scoring import counts, latency, score
from evaluation.service import Services, sanitize
from extraction.config import MODEL, load_api_key

ROOT = Path(__file__).resolve().parents[1]
HERE = Path(__file__).resolve().parent
OUTPUT = ROOT / ".evaluation"
ROUTERS = {"command": MODEL, "north": "north-internal-experimental"}


def json_text(value):
    return json.dumps(value, ensure_ascii=True, allow_nan=False)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def command(*args):
    return subprocess.check_output(args, cwd=ROOT, text=True, encoding="utf-8", timeout=15).strip()


def code_identity():
    relevant = ["backend", "extraction", "frontend", "evaluation", "requirements.txt"]
    status = command("git", "status", "--porcelain", "--untracked-files=all", "--", *relevant)
    paths = command("git", "ls-files", "--cached", "--others", "--exclude-standard", "--", *relevant)
    fingerprints = {name: digest((ROOT / name).read_bytes()) for name in paths.splitlines()
                    if (ROOT / name).is_file() and (ROOT / name).suffix.lower() not in {".wav", ".joblib"}}
    return {"commit": command("git", "rev-parse", "HEAD"), "relevant_dirty": bool(status),
            "relevant_files_sha256": digest(json_text(fingerprints).encode()),
            "modified_paths": status.splitlines(), "python": platform.python_version(),
            "node": command("node", "--version")}


class Worker:
    def __enter__(self):
        env = {key: value for key, value in os.environ.items()
               if not any(term in key.upper() for term in ("COHERE", "EXA", "TOKEN", "PASSWORD", "SECRET", "HDN"))}
        self.process = subprocess.Popen(
            ["node", str(HERE / "worker.mjs")], cwd=ROOT, env=env, stdin=subprocess.PIPE,
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, encoding="utf-8",
        )
        self.messages = queue.Queue()

        def read_lines():
            for line in self.process.stdout:
                self.messages.put(line)
            self.messages.put(None)

        threading.Thread(target=read_lines, daemon=True).start()
        return self

    def __exit__(self, *_):
        self.process.stdin.close()
        try:
            self.process.wait(timeout=3)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait(timeout=3)
        self.process.stdout.close()

    def send(self, value):
        self.process.stdin.write(json_text(value) + "\n")
        self.process.stdin.flush()

    def receive(self):
        try:
            line = self.messages.get(timeout=25)
        except queue.Empty:
            raise RuntimeError("The Node worker did not respond within 25 seconds.") from None
        if line is None:
            raise RuntimeError("The Node worker exited before sending a result.")
        value = json.loads(line)
        if value["type"] == "worker_error":
            raise RuntimeError("The Node worker failed: " + value["code"])
        return value

    def scenario(self, scenario, seed, services, router, audio):
        self.send({"type": "scenario", "scenario": scenario, "seed": seed})
        while (message := self.receive())["type"] == "call":
            result = services.perform(message, router, scenario, audio)
            self.send({"type": "result", "id": message["id"], **result})
        return message["result"]


def configuration():
    try:
        artifact, source = current_model()
        prediction = prediction_configuration(artifact, source)
    except (OSError, TypeError, KeyError, ValueError):
        prediction = {"status": "unavailable", "reason": "artifact_load_error"}
    return {
        "transcription": evidence._setting("COHERE_TRANSCRIBE_MODEL", voice.TRANSCRIBE_MODEL),
        "assessment": assessment.MODEL, "downstream_chat": MODEL, "reranker": evidence.rerank_model(),
        "exa": evidence.exa_configured(), "prediction": prediction, "timeout_seconds": voice_provider.TIMEOUT,
        "fallback": "disabled for comparisons", "provider_sdk_retries": 0, "concurrency": 1,
        "cache": "No runner cache. Provider cache unspecified. Production scorer cache applies if available.",
        "collection_version": COLLECTION_VERSION,
        "collection_sha256": digest(json_text({key: ref.model_dump()
                                               for key, ref in guideline_collection().items()}).encode()),
    }


def prediction_configuration(artifact, source):
    if not artifact:
        return {"status": "unavailable", "name": None, "version": None}
    marker = " ".join((str(artifact.get("_note", "")), str((artifact.get("training") or {}).get("status", ""))))
    if source == "mi_model_rounded.json" or "placeholder" in marker.casefold():
        return {"status": "unavailable", "name": source, "reason": "placeholder_excluded", "version": None}
    return {"status": "ready", "name": source, "version": _fingerprint(artifact)}


def comparison(records):
    groups = defaultdict(list)
    paired = defaultdict(dict)
    for record in records:
        groups[record["requested_model"]].append(record)
        paired[record["scenario_id"]][record["requested_model"]] = record
    models = {}
    for model, group in groups.items():
        handling = [r for r in group if (r.get("turn") or {}).get("model") == model]
        router_samples = [a["duration_ms"] for r in handling for s in r["services"] if s["stage"] == "interpret"
                          for a in s.get("provider_attempts", []) if a["model"] == model and a["status"] == "ok"]
        models[model] = {**counts(group), "actual_model_intents_correct": sum(r["scores"]["checks"]["intent"]
                                                                              for r in handling),
                         "actual_model_handled": len(handling),
                         "deterministic_handled": sum(bool((r.get("turn") or {}).get("plan"))
                                                      and not (r.get("turn") or {}).get("model") for r in group),
                         "router_latency": latency(router_samples),
                         "audio_to_proposal": latency([r["input_to_proposal_ms"] for r in group
                                                       if r["input_kind"] == "audio" and
                                                       r.get("input_to_proposal_ms") is not None]),
                         "text_to_proposal": latency([r["input_to_proposal_ms"] for r in group
                                                      if r["input_kind"] == "text" and
                                                      r.get("input_to_proposal_ms") is not None]),
                         "apply_to_assessment": latency([r["apply_to_assessment_ms"] for r in group
                                                         if r.get("apply_to_assessment_ms") is not None and
                                                         (r["final"].get("assessment") or {}).get("status") == "draft"])}
    return {"models": models, "paired_cases": sum(len(entries) == 2 for entries in paired.values()),
            "paired_provider_cases": sum(len(entries) == 2 and all(
                (r.get("turn") or {}).get("model") == model for model, r in entries.items()
            ) for entries in paired.values())}


def write_results(folder, run):
    from evaluation.report import render

    folder.mkdir(parents=True, exist_ok=True)
    run["comparison"] = comparison(run["results"])
    for name, content in (("run.json", json_text(run)), ("index.html", render(run))):
        target = folder / name
        temp = target.with_suffix(".tmp")
        temp.write_text(content, encoding="utf-8")
        temp.replace(target)


def run_live(args):
    prior = json.loads(args.like.read_text(encoding="utf-8")) if args.like else None
    raw = (HERE / "scenarios.json").read_bytes()
    suite = json.loads(raw)
    if prior and prior["suite_sha256"] != digest(raw):
        raise RuntimeError("Frozen suite hash differs from the saved run.")
    split = prior["split"] if prior else args.split
    chosen = prior["scenario_ids"] if prior else args.scenarios
    scenarios = [scenario for scenario in suite[split] if not chosen or scenario["id"] in chosen]
    if not scenarios or (chosen and {s["id"] for s in scenarios} != set(chosen)):
        raise RuntimeError("Use scenario IDs from the selected split.")
    if args.budget < 0:
        raise RuntimeError("Provider budget must be non-negative.")
    config = configuration()
    if prior and args.live:
        original = prior["config"]
        for key in ("transcription", "reranker", "assessment", "exa"):
            config[key] = original[key]
        for key in ("downstream_chat", "collection_sha256", "prediction"):
            if config[key] != original[key]:
                raise RuntimeError("The current " + key + " differs from the saved configuration.")
    selected_models = (prior["requested_models"] if prior else list(ROUTERS.values())
                       if args.router == "paired" else [ROUTERS[args.router]])
    secrets = [evidence._setting("EXA_API_KEY", "")]
    try:
        secrets.append(load_api_key())
    except RuntimeError:
        pass
    audio_provenance = None
    if split == "audio":
        manifest = args.audio_dir / "manifest.json"
        audio_provenance = sanitize(json.loads(manifest.read_text(encoding="utf-8-sig")), secrets) if manifest.is_file() else {
            "source": "Operator-supplied authorized fictional recording", "engine": "unspecified",
        }
    run = {"schema_version": 1, "run_id": uuid4().hex, "started_utc": datetime.now(timezone.utc).isoformat(),
           "mode": "Live run" if args.live else "Offline run", "label": sanitize(args.label, secrets), "split": split,
           "scenario_ids": [s["id"] for s in scenarios], "requested_models": selected_models,
           "suite_sha256": digest(raw), "code": code_identity(), "config": config,
           "provider_budget": args.budget, "provider_calls": 0, "results": [],
           "reruns_run_id": prior.get("run_id") if prior else None, "audio_provenance": audio_provenance}
    folder = OUTPUT / run["run_id"]
    print(f"{run['mode']} {run['run_id']} | {split} | receipt: {folder / 'run.json'}", flush=True)
    write_results(folder, run)
    services = Services(args.live, args.budget, config)
    with Worker() as worker:
        for index, scenario in enumerate(scenarios):
            audio = None
            if audio_name := scenario.get("audio"):
                path = args.audio_dir / audio_name
                if path.is_file():
                    with path.open("rb") as source:
                        audio = source.read(2 * 1024 * 1024 + 1)
            input_hash = digest(audio) if audio is not None else (None if scenario.get("audio") else
                                                                  digest(scenario["text"].encode()))
            if prior:
                expected_hash = next(r["input_sha256"] for r in prior["results"]
                                     if r["scenario_id"] == scenario["id"])
                if expected_hash != input_hash:
                    raise RuntimeError("Input hash differs from the saved run for " + scenario["id"])
            models = selected_models if index % 2 == 0 else selected_models[::-1]
            for order, router in enumerate(models, start=1):
                services.begin_case()
                started = datetime.now(timezone.utc).isoformat()
                result = worker.scenario(scenario, suite["cases"][scenario["case"]], services, router, audio)
                result.update(started_utc=started, requested_model=router, pair_position=order,
                              scenario_id=scenario["id"], scenario=scenario, input_sha256=input_hash,
                              input_kind="audio" if scenario.get("audio") else "text", services=services.records,
                              scores=score(scenario, result))
                run["results"].append(sanitize(result, secrets))
                run["provider_calls"] = services.used
                write_results(folder, run)
                problems = [key for key, passed in result["scores"]["checks"].items() if not passed]
                print(f"{scenario['id']} | {router} | " + (", ".join(problems) if problems else "pass"), flush=True)
    run["finished_utc"] = datetime.now(timezone.utc).isoformat()
    write_results(folder, run)
    print(f"Provider calls {services.used}/{args.budget} | report: {folder / 'index.html'}", flush=True)


def replay(args):
    from evaluation.report import render

    run = json.loads(args.input.read_text(encoding="utf-8"))
    with Worker() as worker:
        for result in run["results"]:
            worker.send({"type": "replay", "replay": result.get("replay"), "committed": result.get("committed")})
            result["reducer_verification"] = worker.receive()["replay"]["status"]
    run["replay_code"] = code_identity()
    run["report_mode"] = "Recorded replay"
    path = OUTPUT / f"replay-{uuid4().hex}.html"
    OUTPUT.mkdir(exist_ok=True)
    path.write_text(render(run), encoding="utf-8")
    verified = sum(r["reducer_verification"] == "verified" for r in run["results"])
    mismatch = sum(r["reducer_verification"] == "mismatch" for r in run["results"])
    print(f"Recorded replay | reducer verified {verified} commits, {mismatch} mismatches | {path}")
    return bool(mismatch)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    run = commands.add_parser("run")
    run.add_argument("--live", action="store_true", help="Permit scoped provider calls using the existing configuration.")
    run.add_argument("--split", choices=("development", "holdout", "audio"), default="development")
    run.add_argument("--scenarios", nargs="+")
    run.add_argument("--router", choices=("paired", *ROUTERS), default="paired")
    run.add_argument("--budget", type=int, default=36)
    run.add_argument("--label", default="")
    run.add_argument("--audio-dir", type=Path, default=OUTPUT / "audio",
                     help="Folder containing only authorized fictional WAV fixtures with the frozen names.")
    run.add_argument("--like", type=Path, help="Use the frozen selection and configuration of a saved run.")
    recorded = commands.add_parser("replay")
    recorded.add_argument("input", type=Path)
    args = parser.parse_args()
    try:
        return (run_live if args.action == "run" else replay)(args)
    except (OSError, ValueError, RuntimeError) as error:
        parser.exit(1, f"Evaluation failed ({type(error).__name__}). Check the run receipt and invocation.\n")


if __name__ == "__main__":
    raise SystemExit(main())
