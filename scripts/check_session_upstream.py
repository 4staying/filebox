"""Check the Session Manager port against the pinned local cc-switch Git objects.

Run from the repository root with python3 scripts/check_session_upstream.py.
Unmarked code lines in mapped files must occur in upstream order. Deletions,
inline replacements and behaviour still need human review during a sync.
"""
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
TREES = ("crates/session_manager", "frontend/src/components/session_manager")
MARKER = re.compile(r"<(/?)FILEBOX_SPECIFIC_CODE>")


def upstream(commit, path):
    return subprocess.check_output(
        ["git", "-C", ROOT / "_reference", "show", f"{commit}:{path}"],
        text=True,
    )


def check(path, commit, version):
    lines = path.read_text(encoding="utf-8").splitlines()
    if not lines or commit not in lines[0] or f"v{version}" not in lines[0]:
        yield 1, "missing or stale source baseline"
        return
    if path.suffix not in (".ts", ".tsx", ".rs"):
        return
    mapping = re.search(r", path: ([\w./-]+)", lines[0])
    original = upstream(commit, mapping[1]) if mapping else ""
    source = [line.strip() for line in original.splitlines()]
    cursor = 0
    depth = 0
    for number, line in enumerate(lines, 1):
        before = depth
        for marker in MARKER.finditer(line):
            depth += -1 if marker[1] else 1
            if depth < 0:
                yield number, "unexpected closing marker"
                return
        code = line.strip()
        if before or depth or MARKER.search(line) or not code or code.startswith("//"):
            continue
        try:
            cursor = source.index(code, cursor) + 1
        except ValueError:
            yield number, "unmarked change or missing upstream mapping"
    if depth:
        yield len(lines), "unclosed Filebox marker"


def main():
    match = re.search(r"commit = \*\*([a-f0-9]{40})\*\*, version = \*\*([\d.]+)\*\*",
                      (ROOT / "CLAUDE.md").read_text(encoding="utf-8"))
    if not match:
        sys.exit("Cannot find the source commit and version in CLAUDE.md")
    commit, version = match.groups()
    if not (ROOT / "_reference" / ".git").exists():
        sys.exit("Provide a local cc-switch checkout at _reference containing " + commit)
    count = errors = 0
    for tree in TREES:
        for path in sorted((ROOT / tree).rglob("*")):
            if path.suffix not in (".md", ".ts", ".tsx", ".rs", ".toml"):
                continue
            count += 1
            for line, problem in check(path, commit, version):
                print(f"{path.relative_to(ROOT)}:{line}: {problem}")
                errors += 1
    notice = (ROOT / "frontend/public/NOTICE-adapted.txt").read_text(encoding="utf-8")
    if commit not in notice or f"v{version}" not in notice or upstream(commit, "LICENSE") not in notice:
        print("Update the cc-switch baseline and license in NOTICE-adapted.txt")
        errors += 1
    print(f"cc-switch v{version} ({commit}): {count} files checked, {errors} errors")
    return int(errors != 0)


if __name__ == "__main__":
    sys.exit(main())
