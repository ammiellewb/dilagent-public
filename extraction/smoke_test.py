"""One tiny Cohere chat call. Run from the repo root:  python -m extraction.smoke_test

If the call fails, prints the chat models this key can use and exits non-zero.
"""

from __future__ import annotations

import sys

from extraction.config import MODEL, get_client, response_text


def list_chat_models(client) -> list[str]:
    names: list[str] = []
    page_token = None
    while True:
        kwargs = {"endpoint": "chat", "page_size": 100}
        if page_token:
            kwargs["page_token"] = page_token
        resp = client.models.list(**kwargs)
        names.extend(m.name for m in (resp.models or []))
        page_token = getattr(resp, "next_page_token", None)
        if not page_token:
            return names


def main() -> int:
    client = get_client()
    try:
        resp = client.chat(
            model=MODEL,
            messages=[{"role": "user", "content": "Reply with the single word: ok"}],
            max_tokens=200,
        )
        print(f"OK  model={MODEL}  reply={response_text(resp).strip()!r}")
        return 0
    except Exception as exc:  # any API error: show what the key can use instead
        print(f"Chat call to {MODEL!r} failed: {type(exc).__name__}: {exc}")
        try:
            models = list_chat_models(client)
            print("Chat models available to this key:")
            for name in sorted(models):
                print(f"  {name}")
        except Exception as list_exc:
            print(f"Could not list models either: {type(list_exc).__name__}: {list_exc}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
