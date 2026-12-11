#!/usr/bin/env python3
"""20-line Python 3 stdlib exec provider implementing harness-discovery@1."""
import json
import os
import sys

req = json.loads(sys.stdin.read().strip() or "{}")
req_id = req.get("id", "req")
op = req.get("op", "")
home = os.path.expanduser("~")
provider_id = "example-python-discovery"

harnesses = {
    "claude": {"configDir": os.path.join(home, ".claude"), "adapter": "claude"},
    "codex": {"configDir": os.path.join(home, ".codex"), "adapter": "codex"},
    "antigravity": {"configDir": os.path.join(home, ".gemini", "config"), "adapter": "antigravity"},
}

if op == "detect":
    res = {"detectedIds": ["claude", "codex"], "harnesses": harnesses}
    print(json.dumps({"spi": "0.1", "id": req_id, "ok": True, "provider": provider_id, "result": res}))
elif op == "resolve-homes":
    homes = {k: v["configDir"] for k, v in harnesses.items()}
    print(json.dumps({"spi": "0.1", "id": req_id, "ok": True, "provider": provider_id, "result": {"homes": homes}}))
elif op == "get-harness":
    hid = (req.get("params") or {}).get("id")
    print(json.dumps({"spi": "0.1", "id": req_id, "ok": True, "provider": provider_id, "result": {"harness": harnesses.get(hid)}}))
else:
    print(json.dumps({
        "spi": "0.1", "id": req_id, "ok": False, "provider": provider_id,
        "error": {"code": "UNSUPPORTED_OP", "message": f"Unsupported op: {op}", "retryable": False},
    }))
