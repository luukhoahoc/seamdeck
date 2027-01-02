#!/usr/bin/env python3
"""Check the Zed example against the installed Seamdeck CLI using a disposable repo."""

import json
import os
import pathlib
import select
import shutil
import subprocess
import tempfile
import time


CONFIG = pathlib.Path(__file__).with_name("context_servers.json")


def receive(process, request_id, deadline):
    while time.monotonic() < deadline:
        ready, _, _ = select.select([process.stdout], [], [], deadline - time.monotonic())
        if not ready:
            break
        line = process.stdout.readline()
        if not line:
            raise RuntimeError(f"seamdeck exited before replying to request {request_id}")
        message = json.loads(line)
        if message.get("id") == request_id:
            if "error" in message:
                raise RuntimeError(message["error"])
            return message["result"]
    raise RuntimeError(f"timed out waiting for request {request_id}")


def main():
    config = json.loads(CONFIG.read_text())
    server = config["context_servers"]["seamdeck"]

    executable = shutil.which(server["command"])
    if not executable:
        raise SystemExit("Install Seamdeck and put seamdeck on PATH first")
    version = subprocess.run(
        [executable, "--version"], check=True, capture_output=True, text=True
    ).stdout.strip()

    with tempfile.TemporaryDirectory(prefix="seamdeck-zed-") as directory:
        project = pathlib.Path(directory)
        subprocess.run(["git", "init", "-q", str(project)], check=True)
        (project / "README.md").write_text(f"# {project.name}\n")
        (project / "entry.ts").write_text("export const testValue = 1;\n")
        args = [str(project) if arg == "/absolute/path/to/your/repository" else arg
                for arg in server["args"]]
        process = subprocess.Popen(
            [executable, *args], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            text=True, env={**os.environ, **server.get("env", {})},
        )
        deadline = time.monotonic() + 10
        try:
            process.stdin.write(json.dumps({
                "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
                    "protocolVersion": "2025-06-18", "clientInfo": {"name": "zed-smoke", "version": "1"},
                    "capabilities": {},
                },
            }) + "\n")
            process.stdin.flush()
            initialized = receive(process, 1, deadline)
            assert initialized["serverInfo"]["name"] == "seamdeck"
            process.stdin.write(json.dumps({
                "jsonrpc": "2.0", "method": "notifications/initialized",
            }) + "\n")
            process.stdin.write(json.dumps({"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}}) + "\n")
            process.stdin.flush()
            tools = receive(process, 2, deadline)["tools"]
            names = {tool["name"] for tool in tools}
            assert "seamdeck_why" in names and "seamdeck_context" not in names
            process.stdin.write(json.dumps({
                "jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {
                    "name": "seamdeck_why", "arguments": {"selectors": ["entry.ts"]},
                },
            }) + "\n")
            process.stdin.flush()
            context = receive(process, 3, deadline)
            assert context.get("isError") is not True
            assert context["content"][0]["type"] == "text"
            process.stdin.write(json.dumps({
                "jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {
                    "name": "seamdeck_map", "arguments": {},
                },
            }) + "\n")
            process.stdin.flush()
            project_map = receive(process, 4, deadline)
            assert not project_map.get("isError")
            assert project.name in project_map["content"][0]["text"]
        finally:
            process.stdin.close()
            try:
                process.wait(timeout=max(0.1, deadline - time.monotonic()))
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()

    print(f"PASS: example JSON parsed; {version} initialized, listed tools, and read explicit project context")


if __name__ == "__main__":
    main()
