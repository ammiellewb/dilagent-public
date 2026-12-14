"""Cohere key and client setup for the extraction module.

The key comes from CO_API_KEY, or COHERE_API_KEY if that is unset. If neither
is in the environment, the repo's .env file (git-ignored) is read with a small
stdlib parser, so no new dependency is needed. The key is never printed.
"""

from __future__ import annotations

import os
from pathlib import Path

MODEL = "command-a-plus-05-2026"
KEY_VARS = ("CO_API_KEY", "COHERE_API_KEY")
REPO_ROOT = Path(__file__).resolve().parent.parent


def _read_dotenv(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.is_file():
        return values
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        name, _, val = line.removeprefix("export ").partition("=")
        values[name.strip()] = val.strip().strip("'\"")
    return values


def load_api_key() -> str:
    for var in KEY_VARS:
        if os.environ.get(var):
            return os.environ[var]
    dotenv = _read_dotenv(Path(os.environ.get("CLINICAL_ENV_FILE", REPO_ROOT / ".env")))
    for var in KEY_VARS:
        if dotenv.get(var):
            return dotenv[var]
    raise RuntimeError(
        f"No Cohere key found. Set one of {', '.join(KEY_VARS)} in your shell "
        f"or in {REPO_ROOT / '.env'}."
    )


def get_client():
    import cohere  # imported here so offline tests run without the package

    return cohere.ClientV2(api_key=load_api_key())


def has_live_access() -> bool:
    """True when the cohere package is importable and a key is configured."""
    try:
        import cohere  # noqa: F401

        load_api_key()
        return True
    except (ImportError, RuntimeError):
        return False


def response_text(resp) -> str:
    """Join the text items of a chat response, skipping 'thinking' items that
    reasoning-capable models such as command-a-plus put first."""
    parts = [c.text for c in (resp.message.content or []) if getattr(c, "type", "text") == "text"]
    if not parts:
        raise RuntimeError(f"no text in response (finish_reason={getattr(resp, 'finish_reason', None)})")
    return "".join(parts)
