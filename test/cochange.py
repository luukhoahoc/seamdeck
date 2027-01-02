"""AC-13: replay a repository's newest history units through the built `seamdeck why`.

    python3 test/cochange.py target/release/seamdeck /path/to/repo

Each unit is asked about from the state just before it, in a throwaway clone without remotes.
"""
import collections
import os
import posixpath
import subprocess
import sys
import tempfile

CODE = (".ts", ".tsx", ".rs", ".go", ".py")
TOP = 10


def runtime(file):
    name = posixpath.basename(file)
    return (
        file.endswith(CODE)
        and not {"test", "tests", "__tests__", "__mocks__", "fixtures"}.intersection(file.split("/"))
        and ".test." not in name and ".spec." not in name
        and not name.endswith("_test.go") and not name.startswith("test_")
    )


def git(repo, *args):
    return subprocess.run(["git", "-C", repo, *args], capture_output=True, text=True, errors="replace", check=True).stdout


binary, source = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2])
try:
    tip = git(source, "rev-parse", "--verify", "refs/remotes/origin/HEAD").strip()
except subprocess.CalledProcessError:
    tip = git(source, "rev-parse", "HEAD").strip()
units = git(source, "log", "--first-parent", "--reverse", "--format=%H", tip).split()
count = min(150, len(units) // 2)

with tempfile.TemporaryDirectory() as tmp:
    repo = os.path.join(tmp, "repo")
    subprocess.run(["git", "clone", "-q", "--shared", "--no-checkout", source, repo], check=True)
    git(repo, "remote", "remove", "origin")
    env = dict(os.environ, XDG_CACHE_HOME=os.path.join(tmp, "cache"))
    frequency = collections.Counter()
    for line in git(source, "log", "--first-parent", "--diff-merges=first-parent", "--no-renames", "--name-only",
                    "--format=", units[-count - 1]).splitlines():
        frequency[line] += 1
    scores = {"why": [], "same folder": []}
    size = 0
    for parent, unit in zip(units[-count - 1:-1], units[-count:]):
        changed = [f for f in git(source, "diff", "--no-renames", "--name-only", parent, unit).splitlines()]
        tree = set(git(source, "ls-tree", "-r", "--name-only", parent).splitlines())
        known = [f for f in changed if runtime(f) and f in tree]
        if 2 <= len(known) <= 30:
            git(repo, "checkout", "-q", "-f", "--detach", parent)
            for seed in known:
                others = set(known) - {seed}
                answer = subprocess.run([binary, "why", seed], cwd=repo, env=env, capture_output=True, text=True,
                                        check=True).stdout
                size = max(size, len(answer.encode()))
                assert len(answer.encode()) <= 2048, f"answer exceeds limit: {seed}"
                hints = answer.split("Tests (separate):", 1)[0]
                named = {row.strip().split("  ", 1)[0] for row in hints.splitlines() if row.startswith("  ")}
                assert len(named & tree) <= TOP, f"too many runtime suggestions: {seed}"
                folder = posixpath.dirname(seed)
                near = sorted((f for f in tree if f != seed and runtime(f) and posixpath.dirname(f) == folder),
                              key=lambda f: (-frequency[f], f))[:TOP]
                for name, got in (("why", named), ("same folder", set(near))):
                    scores[name].append((len(others & got) / len(others), bool(others & got)))
        for f in changed:
            frequency[f] += 1

print(f"units {len(units)} | replayed {count} | queries {len(scores['why'])} | largest answer {size} bytes")
for name, rows in scores.items():
    if rows:
        print(f"{name:12} recall@{TOP} {sum(r for r, _ in rows) / len(rows):.2%}  "
              f"at least one right {sum(h for _, h in rows) / len(rows):.2%}")
