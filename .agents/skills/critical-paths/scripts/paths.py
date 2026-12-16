import re
from pathlib import Path

HEADING = re.compile(r"^##\s+Critical paths\s*$", re.I)
ENTRY = re.compile(r"^\s*-\s+`([^`]+)`(?:\s*:\s*(.*))?$")


def glob_regex(glob):
    out, i = "", 0
    while i < len(glob):
        if glob.startswith("**/", i):
            out, i = out + "(?:.*/)?", i + 3
        elif glob.startswith("**", i):
            out, i = out + ".*", i + 2
        elif glob[i] == "*":
            out, i = out + "[^/]*", i + 1
        elif glob[i] == "?":
            out, i = out + "[^/]", i + 1
        else:
            out, i = out + re.escape(glob[i]), i + 1
    return re.compile(out + r"\Z")


def declared(agents_md):
    path = Path(agents_md)
    if not path.is_file():
        return None
    entries, inside, found = [], False, False
    for line in path.read_text().splitlines():
        if HEADING.match(line):
            inside = found = True
            continue
        if inside and line.startswith("#"):
            break
        m = ENTRY.match(line) if inside else None
        if m:
            entries.append((m.group(1), (m.group(2) or "").strip()))
    return entries if found else None


def touched(entries, files):
    rules = [(glob, kind, glob_regex(glob)) for glob, kind in entries]
    return [(f, glob, kind) for f in files for glob, kind, rx in rules if rx.match(f)]
