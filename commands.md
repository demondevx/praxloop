# Commands Reference

All terminal commands, child CLI prefixes, MCP slash commands, setup replies, and plain-English prompts for Praxloop (`v1.9.0`, CLI `0.7.0`).

For client setup files and config snippets (Cursor, VS Code, Antigravity, OpenCode, Windsurf, Codex, Gemini CLI, Claude Desktop, ChatGPT), see the [Quickstart in README.md](README.md#quickstart) or [praxloop.pro/docs](https://praxloop.pro/docs). For full tool schemas, see [docs/tools.md](docs/tools.md).

---

## 1. Terminal Commands

### Praxloop CLI (`npx praxloop`, `0.7.0`)

Requires Node.js 22 or newer (zero dependencies). See [cli/README.md](cli/README.md) for all flags (`--agent`, `--agents`, `--auto-approve`, `--visual-review`, `--infinite-loop`, `--checkpoints`, `--retry-minutes`, `--keep-awake`, `--no-keep-awake`, `--no-wait-on-limit`, `--max-failures`, `--dry-run`, `--plain`, `--live`, `--client`, `--dir`, `--global`, `--hook`, `--global-hook`, `--clean-config`, `--archive-active`, `--yes`, `--no-exec`, `--no-open`, `--once`, `--poll`, `--interval`, `--json`).

```bash
# Run quota-resilient local supervisor with live ANSI status box, multi-CLI failover, Morning / Exit Summary, and auto-resume
npx praxloop run
npx praxloop run --auto-approve
npx praxloop run --agents claude,codex,gemini,opencode --auto-approve
npx praxloop run --agent opencode --auto-approve
npx praxloop run --agent claude --infinite-loop=allow --visual-review=allow --checkpoints=none --auto-approve
npx praxloop run --retry-minutes 20 --max-failures 3 --no-wait-on-limit
npx praxloop run --plain
npx praxloop run --dry-run --json

# Detect installed clients, back up existing configs (.bak), clean stray configs, create .praxloop/references/, verify POST /mcp (22 tools), and add Praxloop
npx praxloop init

# Target specific clients (claude-code, claude-desktop, cursor, vscode, antigravity, codex, gemini, opencode, windsurf) without prompts
npx praxloop init --client claude-code,cursor,vscode,opencode,windsurf --hook --yes

# Install global Claude Code Stop hook (~/.claude/hooks/praxloop-stop.mjs)
npx praxloop init --client claude-code --global-hook --yes

# Clean stray .praxloop*.json variants and archive .praxloop-old*.json into .praxloop/confighistory/
npx praxloop clean
npx praxloop clean --archive-active

# Validate Node.js, .praxloop.json, confighistory, .gitignore, references, ~/.praxloop-prefs.json, Stop hook, and live /mcp
npx praxloop doctor
npx praxloop doctor --json

# Manage local ~/.praxloop-prefs.json defaults (never sent remotely)
npx praxloop prefs view
npx praxloop prefs path
npx praxloop prefs validate
npx praxloop prefs set infinite_loop false
npx praxloop prefs clear --yes

# Stream live project status and activity events (falls back to MCP polling on private projects)
npx praxloop tail
npx praxloop tail --once --json
npx praxloop tail --poll --interval 3000

# Compute { path, label, size_bytes, sha256 } JSON for visual review and reference files
npx praxloop hash .praxloop/visual-review/round-1/frame-1.png .praxloop/references/ref-1.png

# Open live_dashboard_url from .praxloop.json in your browser
npx praxloop open

# Print view_id, domain_pack, endpoint, and live_dashboard_url (masks project_token)
npx praxloop status

# Fetch live server settings (phase, cycle, infinite_loop, visual_review, rule packs, CLIs, cooldown) without printing project_token
npx praxloop status --live
npx praxloop status --live --json

# Check local CLI availability on PATH and verify https://praxloop.pro/healthz
npx praxloop check

# Print CLI version, upgrade to latest, or show usage help
npx --yes praxloop@latest --version
npm install -g praxloop@latest
npx praxloop help
```

### Claude Code

```bash
# Add globally (all projects)
claude mcp add --transport http --scope user praxloop https://praxloop.pro/mcp

# Add to the current project only
claude mcp add --transport http --scope project praxloop https://praxloop.pro/mcp

# List connected servers
claude mcp list

# Remove (re-run add above to refresh a cached tool list)
claude mcp remove praxloop
```

Inside Claude Code, you can also install via the native plugin marketplace:

```text
/plugin marketplace add demondevx/praxloop
/plugin install praxloop
```

### Antigravity & Codex CLI

```bash
# Install Praxloop directly in Antigravity from GitHub
agy plugin install https://github.com/demondevx/praxloop

# Add Praxloop in OpenAI Codex CLI
codex mcp add praxloop --url https://praxloop.pro/mcp
```

---

## 2. CLI Detection Commands

Check which of the 6 supported local CLIs (`claude`, `codex`, `cursor-agent`, `agy`, `gemini`, `opencode`) are installed on your machine.

**macOS / Linux / Git Bash:**
```bash
for c in claude codex cursor-agent agy gemini opencode; do command -v "$c" && echo "$c: installed" || echo "$c: missing"; done
```

**Windows PowerShell:**
```powershell
foreach ($c in 'claude','codex','cursor-agent','agy','gemini','opencode') { if (Get-Command $c -ErrorAction SilentlyContinue) { "$c`: installed" } else { "$c`: missing" } }
```

**Windows Command Prompt (CMD):**
```bat
for %c in (claude codex cursor-agent agy gemini opencode) do @where.exe %c >nul 2>&1 && echo %c: installed || echo %c: missing
```

---

## 3. Child CLI Prefixes & Flags

All flags go **before** any trailing `-p` flag so no CLI reads a flag as prompt text. The host agent builds and launches these commands automatically, or you can run them manually in a second terminal inside the same project folder.

- **Host CLI (lead agent):** Full permission.
- **Child CLI on `coding` (Programmer):** Only child-CLI role allowed to edit files, scoped to host-assigned `owned_files`.
- **Child CLI on `research`, `docs`, `architecture`, `ui_design`, `qa_audit`:** Read-only (`touched_files: []`, auto-approve suppressed).

| CLI | Label | Base Prefix | Model Flag | Opt-In `cli_auto_approve` (`coding` only) | Read-Only / Review Mode |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `claude` | Claude Code CLI | `claude -p` | `--model <name>` | `--dangerously-skip-permissions` | Auto-approve off |
| `codex` | OpenAI Codex CLI | `codex exec --sandbox workspace-write` | `--model <name>` | `--full-auto --sandbox workspace-write` | `--sandbox read-only` (except live visual review); auto-approve off |
| `cursor-agent` | Cursor Agent CLI | `cursor-agent -p` | `--model <name>` | `--force --approve-mcps --trust` | Auto-approve off |
| `agy` | Antigravity CLI | `agy -p` | *(none)* | `--dangerously-skip-permissions` | Auto-approve off |
| `gemini` | Gemini CLI | `gemini -p` | `--model <name>` | `--yolo` | Auto-approve off |
| `opencode` | OpenCode CLI | `opencode run` | `--model <name>` | *(none)* | Auto-approve off |

**Manual worker examples (safe default, auto-approve off):**
```bash
claude -p "Read .praxloop.json and execute praxloop_worker for task T1 (role=coding)."
codex exec --sandbox read-only "Read .praxloop.json and execute praxloop_worker for read-only plan review task PR-1 (role=qa_audit)."
cursor-agent -p "Read .praxloop.json and execute praxloop_worker for task T1 (role=coding)."
agy -p "Read .praxloop.json and execute praxloop_worker for task T1 (role=coding)."
gemini -p "Read .praxloop.json and execute praxloop_worker for task T1 (role=research)."
opencode run "Read .praxloop.json and execute praxloop_worker for task T1 (role=coding)."
```

**Local image hash and read-only `git status --short` check (for visual review and child review tasks):**
```bash
git status --short && npx praxloop hash .praxloop/visual-review/round-1/frame-1.png
```

---

## 4. MCP Slash Commands (4 Prompts)

- **Claude Desktop / newer Claude Code:** `/praxloop:<name>`
- **Older Claude Code CLI:** `/mcp__praxloop__<name>`
- **Cursor / Antigravity / ChatGPT:** pick `<name>` from the `/` or MCP Prompts menu

1. **`praxloop_build`** - Start and run a full build from setup through final verification.
   - `goal` *(required)*: What to build.
   - `domain_pack` *(optional)*: `game_3d`, `game_2d`, `web_saas`, `bot_automation`, `backend_api`, `mobile_desktop`, `cli_library`, `general`.
   - `client_environment` *(optional)*: `local_coding_agent`, `cloud_sandbox`, `chat_only`.
2. **`praxloop_resume`** - Resume an existing project or apply a mid-loop change on the same tracker link.
   - `project_token` *(optional)*: Project token (reads `.praxloop.json` if omitted).
   - `instructions` *(optional)*: Plain-English instruction mapped to `control_project`.
   - `use` *(optional)*: `claude`, `codex`, `cursor-agent`, `agy`, `gemini`, `opencode`, `plan_review`, `visual_review`, `infinite_loop`, `reasoning`, `skills`, `research`, `prep`.
   - `skip` *(optional)*: `skills`, `research`, `prep`, `plan_review`, `visual_review`, `infinite_loop`, `uat`, `multi_cli`, `reasoning`.
   - `rules` *(optional)*: New or updated custom rules.
   - `routing` *(optional)*: Model routing updates by role.
3. **`praxloop_audit`** - Audit an existing codebase, create tracked milestones and requirements, and fix defects through live checks.
   - `goal` *(required)*: Audit scope and target quality bar.
   - `repo_summary` *(optional)*: Short summary of files, stack, and known issues.
4. **`praxloop_worker`** - Run a child CLI worker on one assigned task (coding, read-only role, plan review, visual review, or loop improvement).
   - `task_code` *(optional)*: Specific task code to claim.
   - `worker_name` *(optional)*: Worker name for lease tracking.

---

## 5. Setup Interview Replies (11 Steps)

Asked 1-by-1 on a new project (never re-asked automatically on resume, bug fixes, or `new_cycle`; to re-answer on the same `project_token` and `view_id` later, use `control_project` with `action: "reset_setup"` and your explicit quote).

| Step | `question_id` | When Shown | Input | Valid Replies |
| :--- | :--- | :--- | :--- | :--- |
| 1 | `github_skills` | Always | 4-choice | `Deny`, `Allow`, `Always allow`, `Always deny` (modes: `none`, `installed_only`, `github_and_installed`) |
| 2 | `deep_research` | Always | 4-choice | `Deny`, `Allow`, `Always allow`, `Always deny` (depths: `none`, `standard`, `deep`) |
| 3 | `multi_cli` | Always | 4-choice | `Deny`, `Allow`, `Always allow`, `Always deny` |
| 4 | `require_reasoning` | Always | 4-choice | `Deny`, `Allow`, `Always allow`, `Always deny` |
| 5 | `user_rules` | Always | 4-choice | `Deny`, `Allow`, `Always allow`, `Always deny` |
| 5b | `user_rules_input` | After allowing step 5 | Plain text | Type rules to add, numbers to remove, starter rule pack IDs (`game-open-world`, `game-tactical-coop`, `game-polish`, `clean-ui`, `app-ui-2026`, `security-hardened`, `bot-safety`), `keep as is`, or `none` |
| 6 | `checkpoints` | Always | 4-choice | `Deny`, `Allow`, `Always allow`, `Always deny` (modes: `none`, `uat`, `blueprint_and_uat`) |
| 7 | `cli_role_mapping` | When `multi_cli` is allowed | 4-choice | `Deny`, `Allow`, `Always allow`, `Always deny` (runs local CLI detection) |
| 7b | `cli_role_assignment` | When 2+ CLIs are detected | Plain text | Assign each role (`coding` = programmer, other 5 = read-only), or `use default`; state auto-approve on or off (default off) |
| 8 | `plan_review` | When 2+ CLIs are enabled | 4-choice | `Deny`, `Allow`, `Always allow`, `Always deny` (up to 3 read-only rounds) |
| Last | `infinite_loop` | Always last | 4-choice | `Deny`, `Allow`, `Always allow`, `Always deny` (off by default) |

---

## 6. Mid-Loop Control Actions (`control_project`)

During the initial setup interview, only `pause` and `continue` are allowed. Core build, live verification, bug-fix, and final audit gates cannot be skipped.

| Action | Allowed Options / Values | Example Plain-English Prompt |
| :--- | :--- | :--- |
| `pause` | `reason` (optional); when `infinite_loop` is active over MCP, requires `user_explicitly_requested: true` and `user_message_quote` | `"Pause Infinite Loop right now so I can inspect cycle 3."` *(Signed-in owner dashboard `Pause` button works directly.)* |
| `continue` | *(none)* | `"Continue this Praxloop project from where it stopped."` |
| `skip` | `skills`, `research`, `prep`, `plan_review`, `visual_review`, `infinite_loop`, `uat`, `multi_cli`, `reasoning`; skipping `infinite_loop` over MCP while active requires `user_explicitly_requested: true` and `user_message_quote` | `"In Praxloop, skip visual_review and uat for this project."` / `"Stop Infinite Loop now so I can wrap up."` *(Signed-in owner dashboard `Stop Infinite Loop` button works directly.)* |
| `use` | `visual_review`, `infinite_loop`, `plan_review`, `reasoning`, `skills`, `research`, `prep` *(non-GUI/non-chat only)*; `detected_clis`, `enabled_clis`, `cli_role_mapping`, `cli_auto_approve`, `client_name`, `client_environment` | `"In Praxloop, use claude and codex, enable plan_review and reasoning, and map codex to qa_audit."` |
| `update_rules` | `rules` (up to 30; kinds: `forbidden_terms`, `required_files`, `no_em_dashes`, `subjective`), `rule_packs` (`game-open-world`, `game-tactical-coop`, `game-polish`, `clean-ui`, `app-ui-2026`, `security-hardened`, `bot-safety`), `superseded_rule_ids`, `replace_rules` (`true`/`false`) | `"Update Praxloop rules with the clean-ui and security-hardened starter packs, replacing RULE-001 with RULE-007."` |
| `update_routing` | `model_routing` (role to model name) | `"Update Praxloop model routing for the architecture and coding roles."` |
| `set_checkpoints` | `none`, `uat`, `blueprint_and_uat` | `"Set Praxloop checkpoints to uat so it pauses before marking done."` |
| `reset_task_lease` | `task_code` | `"Reset the Praxloop task lease for task T2 because that worker stalled."` |
| `reset_setup` | Requires `user_explicitly_requested: true` and `user_message_quote` (2 to 500 chars); optional `rerun_prep: true`; keeps the same `project_token`, `view_id`, and history, then returns to the saved phase | `"Re-run the Praxloop setup interview from scratch on this project using control_project reset_setup with rerun_prep true, keep the same token and view_id, ask each question one by one, and continue."` |
| `new_cycle` | `goal_update`, `reason`, `rescan` (`true`/`false`), `rollback_to_sha`, `rollback_to_tag` | `"Start a new Praxloop cycle on this finished project for RC2 to polish the HUD and lighting, keeping the same project tracker."` / `"Start a new Praxloop cycle and roll back safely to tag praxloop/M2-passed."` |
| `report_cooldown` | `cooldown_agent` (`claude`, `codex`, `cursor-agent`, `agy`, `gemini`, `opencode`, `all`), `cooldown_reset_at` (ISO-8601 UTC or `null`), `cooldown_reason`, `failover_agent` | `"Report a runner quota cooldown for claude failing over to opencode until the parsed reset timestamp."` |
| `clear_cooldown` | *(none)* | `"Clear the active runner cooldown banner on this Praxloop project."` |

---

## 7. Plain-English Prompts for All 22 Tools

Praxloop drives most of these automatically once a project starts. Use any prompt below to trigger a step directly.

### Start, Setup & Control
1. **`start_project`** - `"Use Praxloop to start building a playable 2D arcade game in this folder (domain_pack: game_2d)."` *(To start a brand-new project in an already-tracked folder: `"Archive .praxloop.json into .praxloop/confighistory/ and start a brand-new Praxloop project here."`)*
2. **`submit_setup`** - Reply `Allow`, `Deny`, `Always allow`, or `Always deny` (or plain text on steps 5b and 7b).
3. **`control_project`** *(supports optional `verbose_directive: true` to force full directive blocks)* - Use any of the 12 actions in Section 6 above (`continue`, `pause`, `skip`, `use`, `update_rules`, `update_routing`, `set_checkpoints`, `reset_task_lease`, `reset_setup`, `new_cycle`, `report_cooldown`, `clear_cooldown`).
4. **`get_next_step`** *(supports optional `verbose_directive: true`)* - `"Call Praxloop get_next_step and continue until the project is complete."`
5. **`get_project_report`** - `"Call Praxloop get_project_report and summarize milestones, open bugs, and current phase."`

### Discovery, Prep & Blueprint
6. **`submit_discovery`** - `"Scan this folder and submit Praxloop discovery with any existing documentation."`
7. **`submit_prep`** *(actions: `propose_skills`, `complete_prep`; `web_access_status`: `full`, `no_reddit`, `none`; adopts 15-20 skills in `github_and_installed` mode unless `tiny_project_exception: true` with `tiny_project_reason`)* - `"Run Praxloop prep: propose relevant skills, install 15-20 approved local and GitHub skills, finish web research, and complete prep."`
8. **`submit_blueprint`** - `"Write the specs, measurable requirements, and milestones, then call Praxloop submit_blueprint."`
9. **`approve_blueprint`** *(`approved`: `true`/`false`)* - `"Approve the Praxloop blueprint so building can begin."` / `"Reject the blueprint and split M2 into backend and UI."`

### Build, Live Check & Visual Review
10. **`submit_milestone_build`** *(optional `git_commit_sha`, `git_tag`, `strategy_reset`)* - `"Build the active milestone, record the git checkpoint SHA and tag if in a git repo, and call Praxloop submit_milestone_build."`
11. **`submit_live_verification`** *(optional `git_commit_sha`, `git_tag`, `strategy_reset`, plus `target_fps`, `p95_frame_ms`, `max_frame_ms` on games)* - `"Run the project for real, check every requirement on the active milestone, record target_fps/p95_frame_ms/max_frame_ms for games, and call Praxloop submit_live_verification."`
12. **`submit_visual_review`** *(optional `reference_files` up to 25 local files under `.praxloop/references/` including `.avif`, `previous_round_comparison` on Round 2+, `pixel_diff_percent` / `changed_pixels_count`, `target_fps` / `p95_frame_ms` / `max_frame_ms` on games, and `{ path, size_bytes, sha256 }` in `inspected_files`)* - `"Run the Praxloop visual review: capture burst frames, run npx praxloop hash on inspected_files and .praxloop/references/, compare against references and the previous round, and call submit_visual_review."`

### Bugs & Reopening
13. **`report_bug`** *(`severity`: `P0`, `P1`, `P2`, `P3`; also reopens finished projects on the same link)* - `"Report a P1 bug in Praxloop: the start button clips off-screen on mobile."`
14. **`submit_bug_fix`** *(requires passing `regression_test_output` proof on `P0`/`P1` bugs and rejects deleting or commenting out broken paths; optional `strategy_reset` when stuck-loop recovery is required)* - `"Fix BUG-001 at the root cause, verify the regression test passes with full regression_test_output, and call Praxloop submit_bug_fix."`

### Credentials Pause & Resume
15. **`request_credentials`** - `"When a milestone needs DISCORD_TOKEN, call Praxloop request_credentials and finish offline milestones first."`
16. **`confirm_credentials_ready`** - `"I added DISCORD_TOKEN locally. Call Praxloop confirm_credentials_ready and resume."` *(Never paste secret values in chat.)*

### Final Audit, Sign-Off & Loop Improvements
17. **`submit_final_audit`** *(optional `git_commit_sha`, `git_tag`, `strategy_reset`)* - `"Run the security, performance, error-handling, and end-to-end audit and call Praxloop submit_final_audit."`
18. **`approve_final_delivery`** *(`approved`: `true`/`false`)* - `"I tested the project and approve final delivery in Praxloop."` / `"Request changes to fix the mute button."`
19. **`submit_loop_improvement`** *(categories: `graphics`, `design`, `skins_assets`, `messages_ux`, `error_handling`, `functions_logic`, `performance`, `security`, `tests`; optional `git_commit_sha`, `git_tag`; never self-pause when Infinite Loop is active)* - `"Run the Loop Improvements pass within project scope, keep loop screenshots in .praxloop/loop-evidences/, and call submit_loop_improvement."`

### Multi-CLI Tasks & Workers
20. **`assign_tasks`** - `"Split the active milestone into separate tasks with owned_files and call Praxloop assign_tasks."`
21. **`claim_next_task`** *(actions: `list`, `claim`, `heartbeat`, `release`)* - `"List all Praxloop tasks and workers."` / `"Claim the next open task."` / `"Send a lease heartbeat."` / `"Release my claimed task."`
22. **`submit_task_result`** *(`status`: `DONE` or `BLOCKED`; read-only roles must pass `touched_files: []` plus `git_status_before`/`git_status_after` or `not_a_git_repo: true`)* - `"Submit my completed Praxloop task result with touched_files (or git status proof for read-only tasks) and a short summary."`

---

## 8. Read-Only Resource URIs (5 Templates + 1 UI Resource)

Ask your agent: *"Read the Praxloop state (or docs, bugs, traceability, tasks) resource for this project."*

- `praxloop://project/{token}/state` - Current phase, loop status, metrics, and setup state.
- `praxloop://project/{token}/docs` - Saved project documents (`PRD`, `TRD`, `ARCHITECTURE`, `GDD`, `MILESTONE_PLAN`, `LIVE_TEST_PLAN`, `EXISTING_AUDIT`, `SKILLS_PLAN`, `RESEARCH_BRIEF`).
- `praxloop://project/{token}/bugs` - Open and closed bugs with severity and fix status.
- `praxloop://project/{token}/traceability` - Requirements mapped to milestones and verification results.
- `praxloop://project/{token}/tasks` - Multi-CLI task board, registered workers, and active leases.
- `ui://praxloop/tracker.html` - Read-only MCP App mini progress card (`mimeType: "text/html;profile=mcp-app"`) attached to `start_project`, `get_next_step`, `get_project_report`, and `submit_milestone_build`.
