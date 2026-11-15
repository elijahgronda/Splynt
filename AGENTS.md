# Splynt desktop and terminal

The desktop app is in `SplyntDesktop/`. It uses React, TypeScript, Vite and
Tauri 2. Read `docs/desktop/DESKTOP-UX-SPEC.md` before changing desktop behavior.

## Tauri skills

The 52 skills from `full-stack-skills/tauri-skills` live in `.agents/skills/`.
Read the relevant `SKILL.md` before Tauri work. Start with these:

| Work | Skill |
| --- | --- |
| Development workflow and debugging | `tauri-app-develop` |
| Cargo builds, packaging and signing | `tauri-build` |
| Frontend calls into Rust | `tauri-ipc` |
| Windows, title bars and lifecycle | `tauri-window` |
| Capabilities and permissions | `tauri-security` |
| Updates | `tauri-app-updater` |

Use the other skills when their subject applies. Check current official docs
when an API or configuration detail is uncertain. Installing a skill does not
require installing its example plugins or changing Splynt's architecture.

`docs/agents/tauri-skills.md` records the source, revision and update procedure.
Edit vendored skills only through a deliberate upstream update. Validate them
with `python3 Tools/check-agent-skills.py` and check discovery links with
`./Tools/sync-agent-skills.sh --check`.

## Validation

From `SplyntDesktop/`, run `npm test` and `npm run build` for frontend changes.
For native changes, run `cargo check --locked` and the relevant `cargo test`
from `SplyntDesktop/src-tauri/`. Keep one Cargo build running per checkout.
Check `git status` before editing and stage only your own changes.
