# Tauri skills

All 52 skills are vendored without edits from
[`full-stack-skills/tauri-skills`](https://github.com/full-stack-skills/tauri-skills),
revision `77b57c4913873a0f8cab7db45116038dc18a27f0`.
They are agent instructions, not app dependencies. They are not bundled into
the desktop app.

`skills-lock.json` records a SHA-256 hash for every installed file. This is a
repository verification manifest. `python3 Tools/check-agent-skills.py` detects
changed, missing and extra skill files. The upstream license and third-party
notices are retained in `.agents/upstream/tauri-skills/`.

Codex reads `.agents/skills/`. Claude Code and OpenCode use links to that same
directory. Run `./Tools/sync-agent-skills.sh` to create the links and add
`--check` to verify them. New sessions discover the collection automatically;
an existing session can read the appropriate `SKILL.md` directly.

## Updating

Choose a specific upstream commit and inspect its changes. Install the skill
directories from that revision with the Codex skill-installer helper's
`--repo full-stack-skills/tauri-skills --ref <commit> --dest <staging-directory>`
options and the `skills/<name>` paths. Compare the staged copy before replacing
the vendored files. Refresh the hashes and revision in `skills-lock.json`,
retain upstream notices, then run both verification commands. Commit the skill
files, lock file and notices together.

## Development build choices

The root VS Code settings give rust-analyzer its own Cargo target directory.
This avoids competition with `tauri dev` for build output but duplicates cached
artifacts. The setting does not affect terminal builds or other editors.

Cargo's development profile omits dependency debug symbols and keeps Splynt's
own default debug information. Dependency optimization stays at its default
level. Raising it is a runtime tradeoff to measure, not a guaranteed compile
speed improvement. Release settings are unchanged.

The installer workflow lets Tauri's `beforeBuildCommand` build the frontend
once. It no longer runs an identical frontend build before the Tauri action.
For local validation, use `npm test`, `npm run build` and `cargo check --locked`.
Use `cargo check --locked --timings` to inspect native compilation time.
