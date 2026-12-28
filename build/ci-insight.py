#!/usr/bin/env python3
"""Record this run's test reports on every Insight topic, as CI.

    build/ci-insight.py SEAMDECK COMMIT RUN_URL REPORT:ROOT...

ROOT is the folder the report's file paths start from. Exits 1 when a check failed, or when a
check names a test of these suites that no report has (a renamed or deleted test).
Writes to the checkout only; CI does not push it back.
"""

import json
import os
import subprocess
import sys
from pathlib import Path


def run(*args):
    return subprocess.run(args, capture_output=True, text=True)


def main():
    seamdeck, commit, url, *reports = sys.argv[1:]
    reports = [r.rsplit(":", 1) for r in reports]
    # A check naming one of these must be in a report: a Rust test file or suite, or a test
    # under a report's own root (`ui/test/...`).
    test_dirs = tuple(f"{root}/test/" for _, root in reports if root != ".")

    lines = ["## Insight checks recorded by CI", "", "| Topic | Check | Result |", "|---|---|---|"]
    problems = []
    total = 0
    for file in sorted(Path("docs/insights").glob("*/insight.json")):
        topic = file.parent.name
        automated = {
            c["id"]: c["automated"].removeprefix("./")
            for c in json.loads(file.read_text())["checks"]
            if c.get("automated") and not c.get("retired")
        }
        if not automated:
            continue
        seen = {}
        for report, root in reports:
            p = run(seamdeck, "verify", "--topic", topic, "--junit", report,
                    "--root", root, "--commit", commit, "--evidence", url)
            if p.returncode in (0, 1):
                for c in json.loads(p.stdout)["checks"]:
                    seen[c["id"]] = c["result"] + ("" if c["recorded"] else f" (kept: {c['held']})")
                    if p.returncode == 1 and c["result"] == "fail":
                        problems.append(f"{topic} {c['id']}: fail")
                if p.returncode == 1 and not any(x.startswith(topic) for x in problems):
                    problems.append(f"{topic}: {report} passed, but a `fail` on file stays")
            # A report with none of this topic's tests is normal; anything else is not.
            elif "no check got a result" not in p.stderr:
                problems.append(f"{topic}: {p.stderr.strip()}")
        total += len(seen)
        for check, test in automated.items():
            named = test.endswith(".rs") or "::" in test or test.startswith(test_dirs)
            if check not in seen and named:
                problems.append(f"{topic} {check}: `{test}` is in no report")
            lines.append(f"| {topic} | {check} | {seen.get(check, 'no test report')} |")
        gate = run(seamdeck, "gate", "--topic", topic, "--json")
        try:
            proof = json.loads(gate.stdout)["checks"]["proof"]
            lines.append(f"| {topic} | pass proven by | "
                         + ", ".join(f"{k} {v}" for k, v in proof.items()) + " |")
        except (ValueError, KeyError):
            problems.append(f"{topic}: gate: {gate.stderr.strip()}")

    if not total:
        problems.append("no check got a result from any report")
    lines += ["", *[f"- {p}" for p in problems]]
    text = "\n".join(lines) + "\n"
    print(text)
    if summary := os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(summary, "a") as out:
            out.write(text)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
