"""Build a self-contained, network-disabled evaluation report."""

import base64
import hashlib
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent


def render(run):
    data = json.dumps(run, ensure_ascii=True, allow_nan=False)
    for character, escape in (("<", "\\u003c"), (">", "\\u003e"), ("&", "\\u0026")):
        data = data.replace(character, escape)
    code = (HERE / "report.js").read_text(encoding="utf-8")
    policy = base64.b64encode(hashlib.sha256(code.encode()).digest()).decode()
    return """<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-__HASH__'; style-src 'unsafe-inline'; connect-src 'none'; base-uri 'none'; form-action 'none'">
<title>Voice evaluation</title><style>
:root {color-scheme:light;font:16px system-ui;color:#19322d;background:#f6f8f4}
body {max-width:1300px;padding:24px;margin:auto} header,section,aside {background:white;border:1px solid #d9e4dc;border-radius:10px;padding:18px;margin-bottom:16px}
h1,h2,h3 {margin:0 0 10px} p {margin:7px 0} button,select,textarea,input {font:inherit}
button,select {background:#fff;color:#163e34;border:1px solid #a4bfb3;border-radius:5px;padding:6px 10px}
button:disabled {opacity:.45} button[aria-pressed=true] {color:white;background:#1d5c48}
.grid {display:grid;grid-template-columns:260px minmax(0,1fr);gap:16px}
#scenarios {display:grid;gap:6px} #scenarios button {text-align:left;overflow-wrap:anywhere}
.pass {color:#155d40}.fail {color:#9e3525}.muted {color:#526860}
details, li {margin:6px 0} summary {cursor:pointer} pre {background:#f0f5f1;padding:12px;white-space:pre-wrap;overflow-wrap:anywhere;max-height:36em;overflow:auto}
.table {overflow:auto} table {border-collapse:collapse;width:100%;font-size:.92rem} th,td {text-align:left;padding:8px;border-bottom:1px solid #d9e4dc;vertical-align:top}
.bar {display:flex;align-items:center;gap:8px;flex-wrap:wrap}.bar input {min-width:160px}
textarea {display:block;width:100%;box-sizing:border-box;margin:8px 0} [hidden] {display:none!important}
@media(max-width:780px){.grid {grid-template-columns:1fr} #scenarios {display:flex;flex-wrap:wrap}}
</style></head><body>
<header><h1>Voice evaluation</h1><p id="metadata"></p><p class="muted">Frozen fictional cases. API and JavaScript timings only. Clinical interpretation defaults to not clinically reviewed.</p></header>
<section><h2>Model comparison</h2><div id="comparison" class="table"></div><div id="configuration"></div></section>
<div class="grid"><aside><h2>Scenarios</h2><div id="scenarios"></div></aside>
<main id="detail"></main></div>
<script type="application/json" id="evaluation-data">__DATA__</script><script>__CODE__</script>
</body></html>""".replace("__HASH__", policy).replace("__CODE__", code).replace("__DATA__", data)
