"""Smoke the packaged Hermes route against an isolated seamdeck daemon (FastAPI + httpx)."""

import asyncio
import importlib.util
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
from unittest.mock import patch

from fastapi import FastAPI
import httpx

ROOT = Path(__file__).resolve().parents[1]
API = ROOT / "ui/dist/hermes/seamdeck/dashboard/plugin_api.py"


async def smoke(binary):
    spec = importlib.util.spec_from_file_location("seamdeck_test_api", API)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    app = FastAPI()
    app.include_router(module.router, prefix="/api/plugins/seamdeck")
    with TemporaryDirectory(prefix="sd-p2-") as directory:
        root = Path(directory)
        env = {
            "HOME": directory,
            "XDG_CONFIG_HOME": str(root / "config"),
            "XDG_STATE_HOME": str(root / "state"),
            "XDG_RUNTIME_DIR": directory,
        }
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            # Point the shim at the isolated socket, not the running user daemon.
            with patch.dict(os.environ, env):
                await verify(client, module, binary, env)
    print("Hermes router → isolated seamdeck serve: ping, read-only Work, Compound records, Ship prompt, missing daemon PASS")


async def verify(client, module, binary, env):
    async def rpc(method, params=None):
        response = await client.post("/api/plugins/seamdeck/rpc", json={
            "jsonrpc": "2.0", "id": 1, "method": method, "params": params or {},
        })
        response.raise_for_status()
        return response.json()

    assert (await rpc("ping"))["error"]["data"]["kind"] == "Bridge"
    with subprocess.Popen([binary, "serve"], env=env, stdout=subprocess.DEVNULL) as child:
        try:
            deadline = time.monotonic() + 5
            while not module.socket_path().is_socket():
                if child.poll() is not None or time.monotonic() >= deadline:
                    raise RuntimeError("Isolated seamdeck serve did not start")
                await asyncio.sleep(0.02)
            pong = (await rpc("ping"))["result"]
            assert (pong["host"], pong["transport"], pong["capabilities"]["write"]) == ("hermes", "serve", False)
            denied = await rpc("work.cli", {"tool": "gh", "args": ["api", "-X", "POST", "repos/demo/test/issues"]})
            assert denied["error"]["data"]["kind"] == "PermissionError", denied
            repo = Path(env["HOME"]) / "app"
            repo.mkdir()
            subprocess.run(["git", "init", "-q", str(repo)], check=True)
            project = str(repo)
            records = await rpc("compound.list", {"project": project})
            assert records["result"] == {"entries": [], "legacy_found": False}, records
            ship = await rpc("compound.shipPrompt", {"project": project, "ref": "demo#12"})
            assert "demo#12" in ship["result"]["text"], ship
            gone = await rpc("insight.read", {"project": project})
            assert gone["error"]["code"] == -32601, gone
        finally:
            child.terminate()

if __name__ == "__main__":
    asyncio.run(smoke(str(Path(sys.argv[1]).resolve())))
