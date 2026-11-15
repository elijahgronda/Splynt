#!/usr/bin/env python3
"""Verify the vendored Tauri skill files against skills-lock.json."""

import hashlib
import json
from pathlib import Path

root = Path(__file__).resolve().parents[1]
lock = json.loads((root / "skills-lock.json").read_text())
skills_root = root / ".agents/skills"
errors = []
actual_skills = {p.name for p in skills_root.iterdir() if (p / "SKILL.md").is_file()}
if actual_skills != set(lock["skills"]):
    errors.append("Skill names differ from the lock file")
for name, expected in lock["skills"].items():
    directory = skills_root / name
    actual = {
        path.relative_to(directory).as_posix(): hashlib.sha256(path.read_bytes()).hexdigest()
        for path in directory.rglob("*") if path.is_file()
    }
    for path in sorted(set(expected) | set(actual)):
        if expected.get(path) != actual.get(path):
            errors.append(f"Changed, missing or extra file: {name}/{path}")
if errors:
    raise SystemExit("\n".join(errors))
print(f"Verified {len(actual_skills)} skills at {lock['revision']}")
