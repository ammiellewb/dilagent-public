"""MCP server for chart history. Read-only: it exposes FHIR read and search, nothing that writes.

The backend starts it as a subprocess over stdio (see backend/chart.py). To run it by hand:

    .venv/bin/python -m chart.server
"""

from __future__ import annotations

from mcp.server import MCPServer

from chart import store

server = MCPServer(
    name="better-chart-history",
    instructions="Read-only access to a patient's past chart records as FHIR R4 resources. Demo data is invented.",
    log_level="WARNING",
)


def _safely(fn, *args) -> dict:
    """Errors go back as a FHIR OperationOutcome, the way a FHIR server reports them."""
    try:
        return fn(*args)
    except (ValueError, LookupError) as exc:
        return {"resourceType": "OperationOutcome",
                "issue": [{"severity": "error", "code": "not-found" if isinstance(exc, LookupError) else "invalid",
                           "diagnostics": str(exc)}]}


@server.tool(description="FHIR read: return one resource by type and id. "
                         "resource_type is one of Patient, Condition, Encounter, DiagnosticReport, Observation.")
def read(resource_type: str, resource_id: str) -> dict:
    return _safely(store.read, resource_type, resource_id)


@server.tool(description="FHIR search by patient: return a searchset Bundle of every resource of one type for a patient id. "
                         "resource_type is one of Patient, Condition, Encounter, DiagnosticReport, Observation.")
def search(resource_type: str, patient: str) -> dict:
    return _safely(store.search, resource_type, patient)


if __name__ == "__main__":
    server.run("stdio")
