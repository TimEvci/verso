import hashlib
import json
import os
import sys
from pathlib import Path

SKIP = {".DS_Store", "__pycache__"}
LOCK = Path(".agents") / "skills.lock"
SKILLS = Path(".agents") / "skills"


def files(root):
    root = Path(root)
    out = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP)
        for name in filenames:
            if name in SKIP or name.endswith(".pyc"):
                continue
            path = Path(dirpath) / name
            out.append((path.relative_to(root).as_posix(), path))
    return sorted(out)


def tree_hash(root, skip=()):
    h = hashlib.sha256()
    for rel, path in files(root):
        if rel in skip or any(s.endswith("/") and rel.startswith(s) for s in skip):
            continue
        data = os.readlink(path).encode() if path.is_symlink() else path.read_bytes()
        h.update(rel.encode() + b"\0" + hashlib.sha256(data).digest() + b"\n")
    return h.hexdigest()[:16]


def read_lock(repo):
    path = Path(repo) / LOCK
    if not path.is_file():
        return {"source": "", "skills": {}}
    return json.loads(path.read_text())


def problems(repo):
    repo = Path(repo)
    out = []
    for name, want in sorted(read_lock(repo)["skills"].items()):
        skill = repo / SKILLS / name
        if not skill.is_dir():
            out.append(f"{name}: synced skill is missing from {SKILLS}")
        elif tree_hash(skill) != want:
            out.append(f"{name}: edited here, but it is a synced skill. Move the edit to TimEvci/skills with the baseline skill (skills.py adopt {name}).")
    return out


def main(argv):
    repo = Path(argv[0]) if argv else Path.cwd()
    found = problems(repo)
    for line in found:
        print(line)
    if not found:
        print(f"{len(read_lock(repo)['skills'])} synced skills match {LOCK}.")
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
