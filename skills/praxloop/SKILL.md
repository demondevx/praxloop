---
name: praxloop
description: Run and manage Praxloop engineering loops over the hosted MCP server at https://praxloop.pro/mcp. Use when starting a Praxloop project, resuming from .praxloop.json, auditing an existing codebase, running a 1-by-1 setup interview, submitting blueprints or milestones, running live verification or visual reviews, fixing tracked bugs, claiming multi-CLI worker tasks, or running continuous Infinite Loop improvement cycles.
---

# Praxloop Workflow Skill

Praxloop (`https://praxloop.pro/mcp`, server `1.9.0`, CLI `0.7.0`) is a free, keyless remote MCP server that drives coding agents from discovery and planning through builds, live runtime verification, visual review, bug-fix loops, final audit, and optional continuous improvement cycles.

## Core Principles & Hygiene

1. **Workspace anchor (`.praxloop.json`) discipline:**
   - Before calling `start_project`, always check the workspace root for `.praxloop.json`.
   - If `.praxloop.json` exists with a valid `project_token`, call `get_next_step` to resume (or `control_project` with `action: "new_cycle"` or `report_bug` for follow-up work on the same tracker). Never overwrite `.praxloop.json` silently.
   - Only when the user explicitly asks to start a brand-new project in an already-tracked directory, archive `.praxloop.json` into `.praxloop/confighistory/<timestamp>.json` (never leave `.praxloop-old.json` or `.praxloop-*.json` clutter in the workspace root) before calling `start_project`.
   - Save only the exact 5-field JSON object from `state_snapshot.praxloop_anchor_file` (`project_token`, `view_id`, `live_dashboard_url`, `endpoint`, `domain_pack`) into `.praxloop.json`.
   - Add `.praxloop.json`, `.praxloop-old*.json`, and `.praxloop/` to `.gitignore`.
   - Never expose raw `project_token` values in commits, logs, UI code, or public summaries.
2. **Always share `live_dashboard_url` in chat:**
   - Immediately after `start_project` returns, print the clickable `live_dashboard_url` (`https://praxloop.pro/p/<view_id>`) to the user.
   - Print `live_dashboard_url` again as soon as the setup interview completes and the project enters `PHASE_0_DISCOVERY`.
3. **Follow `mandatory_directive` and `get_next_step`:**
   - Never stop, summarize early, or ask for confirmation while `loop_status === "MUST_CONTINUE"`.
   - Read `get_next_step` on fresh sessions or after context resets. Its compact `resume_brief` gives you the active milestone, last accepted git commit SHA, remaining `REQ-*` IDs, open bug counts by severity, last verification failure, active rules/packs, blockers, and last action without flooding context.
   - If a tool call fails validation or phase checks, inspect `recovery.expected_payload_skeleton` in the response and retry with the exact required keys and types.

---

## 1-by-1 Setup Interview (`AWAITING_USER_SETUP`)

On a brand-new project (`start_project`), read `~/.praxloop-prefs.json` locally ONLY if that file exists on disk and pass it verbatim as `saved_preferences` (never invent preferences). If `start_project` returns `loop_status === "AWAITING_USER_SETUP"`:

- End your turn immediately and ask the user **only** the single active question in `mandatory_directive.setup_question`.
- Never batch, guess, or answer setup questions on the user's behalf.
- **Question formats (`input_mode`):**
  - Choice questions (`input_mode: "choice"`): present 4 choices: `Deny` (`deny`), `Allow` (`allow`), `Always allow` (`always_allow`), `Always deny` (`always_deny`).
  - Free-text follow-ups (`input_mode: "free_text"` for `user_rules_input` and `cli_role_assignment`): ask in plain text without a 4-button Allow/Deny prompt. When submitting `submit_setup`, `decision` is optional (defaults to `"allow"`).
- **The 11 setup steps in order:**
  1. `github_skills` (modes: `none`, `installed_only`, `github_and_installed`)
  2. `deep_research` (depths: `none`, `standard`, `deep`)
  3. `multi_cli` (local multi-CLI orchestration)
  4. `require_reasoning` (require structured `reasoning` on build, bug-fix, task, and audit calls)
  5. `user_rules` (inline rules or `.praxloop-rules.md` / `.praxloop-rules.json`)
  6. `user_rules_input` *(free-text when `user_rules` allowed)*: add rules, remove by 1-based `remove_rule_indices`, choose starter `rule_packs` (`game-open-world`, `game-tactical-coop`, `game-polish`, `clean-ui`, `app-ui-2026`, `security-hardened`, `bot-safety`), `keep as is`, or `none`
  7. `checkpoints` (`none`, `uat`, `blueprint_and_uat`)
  8. `cli_role_mapping` *(when `multi_cli` allowed)*: detect local binaries from the 6-CLI allowlist (`claude`, `codex`, `cursor-agent`, `agy`, `gemini`, `opencode`), pass `detected_clis` / `enabled_clis`
  9. `cli_role_assignment` *(free-text when 2+ CLIs detected)*: confirm role mapping (`coding` = writable Programmer for assigned `owned_files`; `research`, `docs`, `architecture`, `ui_design`, `qa_audit` = read-only) and explicit `cli_auto_approve` opt-in (defaults to `false`)
  10. `plan_review` *(when 2+ CLIs enabled)*: read-only cross-CLI blueprint review (up to 3 rounds)
  11. `infinite_loop` *(always asked last, defaults to `false`)*: display `mandatory_directive.setup_question.disclaimer` verbatim when asking.
- Whenever `submit_setup` returns `prefs_write_instruction`, merge that patch locally into `~/.praxloop-prefs.json` (choice decisions only, never `free_text` steps).

---

## Local References (`.praxloop/references/`)

- Create `.praxloop/references/` (if missing) during `init`, `start_project`, or `submit_discovery`, without overwriting user files.
- Users may place up to **25 local files** in `.praxloop/references/`:
  - **Images:** `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.svg`, `.avif` (up to 25 MB each)
  - **Videos:** `.mp4`, `.webm`, `.mov`, `.mkv` (up to 250 MB each)
  - **Documents:** `.txt`, `.md`, `.pdf`, `.json` (up to 25 MB each)
- Scan and inspect `.praxloop/references/` locally across **discovery** (`PHASE_0_DISCOVERY`), **blueprint** (`PHASE_1_BLUEPRINT`), **visual review** (`PHASE_2B_VISUAL_REVIEW`), and **Infinite Loop** (`PHASE_4_LOOP_IMPROVEMENT`).
- **Strict zero-upload security rule:** Never upload reference file bytes or base64 payloads to Praxloop servers. Reference files stay strictly on disk. Only safe relative paths and optional SHA-256 / byte metadata (`npx praxloop hash`) are passed in `reference_files`. Never reference `..`, absolute paths, `.env*`, `.git/`, keys/certificates, or executable/script files (`.sh`, `.bat`, `.ps1`, `.exe`, `.js`, `.ts`, `.py`, etc.).

---

## Phase Flow & Cycle-1 Documentation Standards

Standard phase progression:

`AWAITING_USER_SETUP` -> `PHASE_0_DISCOVERY` -> [`PHASE_0B_PREP`] -> `PHASE_1_BLUEPRINT` -> [`PHASE_1B_PLAN_REVIEW`] -> [`AWAITING_BLUEPRINT_APPROVAL`] -> `PHASE_2_MILESTONE_BUILD` -> `LIVE_ACTION_VERIFICATION` -> [`BUG_FIX_LOOP` -> `BUG_LIVE_REVERIFY`] -> [`AWAITING_CREDENTIALS`] -> [`PHASE_2B_VISUAL_REVIEW`] -> `PHASE_3_FINAL_AUDIT` -> [`AWAITING_USER_ACCEPTANCE` -> `PRODUCTION_COMPLETE` | `PHASE_4_LOOP_IMPROVEMENT`]

- **Cycle 1 documentation depth (`submit_discovery` & `submit_blueprint`):**
  - On greenfield projects (`existing_docs` omitted or `[]`), `submit_discovery` passes without doc-depth rejection. If `existing_docs` ARE provided in Cycle 1, they must pass Cycle-1 depth checks.
  - On Cycle 1 `submit_blueprint`, every major document (`PRD`, `TRD`, `ARCHITECTURE`, `MILESTONE_PLAN`, `LIVE_TEST_PLAN`, plus `GDD` for games and `EXISTING_AUDIT` when included) must contain:
    - At least **3 `##` subsections** (`## Heading`)
    - At least **1 concrete Markdown list or pipe table**
    - Substantial non-whitespace length (no one-line summaries)
    - Zero filler or stub markers (`TBD`, `TODO`, `FIXME`, `lorem ipsum`, `[insert ...]`, `coming soon`, `to be determined`, `placeholder`, `basic setup`)
    - Doc-type-specific substance (for example, scope and `REQ-*` criteria in `PRD`; interfaces/schemas/errors in `TRD`; modules/data flow in `ARCHITECTURE`; mechanics/controls/FPS in `GDD`; milestone breakdown/verification gates in `MILESTONE_PLAN`; runnable commands/edge cases in `LIVE_TEST_PLAN`).
  - On **Cycle 2+** (`improvement_cycle >= 2`), concise incremental delta updates pass smoothly without blocking loop speed.

---

## All 22 MCP Tools (Reference)

### Start, Setup & Control (5)
1. **`start_project`** (kickoff): Starts a project and detects `domain_pack` (`game_3d`, `game_2d`, `web_saas`, `bot_automation`, `backend_api`, `mobile_desktop`, `cli_library`, `general` for General Projects & Custom Workflows including video creation/editing, automation, data/ML, and custom pipelines).
   - *Key fields:* `name`*, `goal`*, `domain_pack`, `client_environment` (`local_coding_agent`, `cloud_sandbox`, `chat_only`), `mode` (`full_autopilot`, `approve_blueprint`), `tech_stack`, `repo_files`, `client_name` (`claude_code`, `claude_desktop`, `cursor`, `antigravity`, `chatgpt`, `opencode`, `windsurf`, `codex`, `gemini_cli`, `other`), `saved_preferences`, `user_rules`, `model_routing`.
2. **`submit_setup`** (`AWAITING_USER_SETUP`): Records one user reply per turn to `mandatory_directive.setup_question`.
   - *Key fields:* `project_token`*, `question_id`*, `decision` (required for choice questions; optional for `free_text`), `skills_mode`, `research_depth`, `checkpoints_mode`, `rules`, `rule_packs`, `load_repo_rules`, `remove_rule_indices`, `replace_rules`, `detected_clis`, `enabled_clis`, `cli_role_mapping`, `model_routing`, `cli_auto_approve`.
3. **`control_project`** (any phase): Mid-loop control (`continue`, `pause`, `skip`, `use`, `update_rules`, `update_routing`, `set_checkpoints`, `reset_task_lease`, `reset_setup`, `new_cycle`, `report_cooldown`, `clear_cooldown`).
   - *Key fields:* `project_token`*, `action`*, `features`, `reason`, `goal_update`, `rescan`, `rollback_to_sha`, `rollback_to_tag`, `rerun_prep`, `verbose_directive`, `client_name`, `client_environment`, `detected_clis`, `enabled_clis`, `cli_role_mapping`, `cli_auto_approve`, `rules`, `rule_packs`, `superseded_rule_ids`, `replace_rules`, `model_routing`, `checkpoints_mode`, `task_code`, `user_explicitly_requested`, `user_message_quote`, `cooldown_agent`, `cooldown_reset_at`, `cooldown_reason`, `failover_agent`.
   - *Guard:* `reset_setup`, or `pause`/`skip` of `infinite_loop` while Infinite Loop is active, requires `user_explicitly_requested: true` and a verbatim `user_message_quote` (2 to 500 chars). Core verification cannot be skipped. Updating `update_rules` supports `superseded_rule_ids` to replace older rules in-place and surfaces `PACK-*` conflict guidance. When resuming a GUI-created or `chat_only` project from `npx praxloop run` or a local coding CLI, `action: "use"` promotes `client_name` and `client_environment: "local_coding_agent"` while still blocking genuine GUI-only/chat-only callers from enabling `cli_auto_approve`.
4. **`get_next_step`** (read-only, any phase): Returns current phase, `mandatory_directive`, `resume_brief`, and tracker card summary (`structuredContent.tracker`).
   - *Key fields:* `project_token`*, `verbose_directive`, `summary_only`.
5. **`get_project_report`** (read-only, any phase): Returns full documents, milestones, requirements, bugs, visual review rounds, loop cycles, tasks, workers, and `live_dashboard_url`.
   - *Key fields:* `project_token`*, `summary_only`.

### Discovery, Prep & Blueprint (4)
6. **`submit_discovery`** (`PHASE_0_DISCOVERY`): Silently scans workspace files, `.praxloop/references/`, and `.praxloop-rules.md`/`.json`, without asking the user if docs exist.
   - *Key fields:* `project_token`*, `workspace_scanned`*, `existing_docs`, `proposed_requirements`, `proposed_milestones`, `notes`, `repo_rules_content`.
7. **`submit_prep`** (`PHASE_0B_PREP`): 2-step local skill ranking (`propose_skills`, selecting up to 20 from up to 60 candidates) and host-browser research (`complete_prep`), logging unavailable web/Reddit cleanly. When `github_skills` is allowed (`github_and_installed` mode), `complete_prep` requires **15 to 20** skills (combining local `.md` files and installed GitHub skills), unless `tiny_project_exception: true` with a documented `tiny_project_reason` (>= 20 chars) or `skills_unavailable: true` is passed.
   - *Key fields:* `project_token`*, `action`* (`propose_skills` | `complete_prep`), `skill_candidates` (max 60), `installed_skills` (15-20 in `github_and_installed` mode; max 20), `skipped_skills`, `tiny_project_exception`, `tiny_project_reason`, `skills_unavailable`, `skills_unavailable_reason`, `web_access_status` (`full` | `no_reddit` | `none`), `sources`, `key_takeaways`, `pitfalls`, `design_impact`.
8. **`submit_blueprint`** (`PHASE_1_BLUEPRINT`): Saves Cycle-1 deep docs (or Cycle-2+ updates), measurable `REQ-001+` (or `C{N}-REQ-001+`) items, and sequential milestones.
   - *Key fields:* `project_token`*, `documents`*, `requirements`*, `milestones`*.
9. **`approve_blueprint`** (`AWAITING_BLUEPRINT_APPROVAL`): Approves (`approved: true`) or sends revision `notes` (`approved: false`).
   - *Key fields:* `project_token`*, `approved`*, `notes`.

### Build, Live Verification, Bugs & Credentials (7)
10. **`submit_milestone_build`** (`PHASE_2_MILESTONE_BUILD`): Submits build, typecheck, test outputs, 100% milestone requirements, code snippets, and rule compliance.
    - *Key fields:* `project_token`*, `milestone_code`*, `summary`*, `touched_files`*, `implemented_reqs`*, `build_passed`*, `typecheck_passed`*, `tests_passed`*, `build_output`, `tests_output`, `code_snippets`, `ui_copy`, `doc_texts`, `reasoning`, `rule_compliance`, `git_commit_sha`, `git_tag`, `strategy_reset`.
11. **`submit_live_verification`** (`LIVE_ACTION_VERIFICATION` | `BUG_LIVE_REVERIFY`): Proves real runtime execution with commands, logs, `actions_executed`, zero runtime/console/HTTP errors, `req_checks`, `domain_proof` (or `chat_verification`), and optional FPS metrics on games.
    - *Key fields:* `project_token`*, `milestone_code`*, `bug_code`, `commands_run`, `boot_logs`, `actions_executed`, `runtime_errors_count`, `console_errors_count`, `unhandled_rejections_count`, `unexpected_http_errors_count`, `domain_proof`, `target_fps`, `p95_frame_ms`, `max_frame_ms`, `chat_verification`, `milestone_regression_verified`, `req_checks`, `screenshots` (Cycle 1 only, <= 120 KB PNG/JPEG/WebP), `local_evidence_paths`, `screenshot_unavailable_reason`, `git_commit_sha`, `git_tag`, `strategy_reset`.
12. **`report_bug`** (`PHASE_2_MILESTONE_BUILD` .. `PRODUCTION_COMPLETE`): Files an `OPEN` bug or reopens a `PRODUCTION_COMPLETE` project on the same tracker URL.
    - *Key fields:* `project_token`*, `milestone_code`*, `severity`* (`P0`..`P3`), `title`*, `repro_steps`*, `expected_behavior`*, `actual_behavior`*, `screenshots` (Cycle 1 only), `local_evidence_paths`.
13. **`submit_bug_fix`** (`BUG_FIX_LOOP`): Submits a real root-cause fix and moves to `BUG_LIVE_REVERIFY`.
    - *Key fields:* `project_token`*, `bug_code`*, `fix_summary`*, `changed_files`*, `root_cause_proof`, `regression_test_output`, `code_snippets`, `screenshots` (Cycle 1 only), `local_evidence_paths`, `reasoning`, `rule_compliance`, `git_commit_sha`, `git_tag`, `strategy_reset`.
    - **P0/P1 mandatory regression rule:** For `P0` and `P1` bugs, `regression_test_output` is REQUIRED and must show a real test file/suite/assertion and pass signal (`pass`, `passed`, `ok`, `0 failed`, exit `0`). Fixes that delete, disable, `.skip`, `xit`, or comment out the broken feature/route/assertion/check are rejected. (`P2` and `P3` remain backward-compatible without mandatory regression output, though deleting/commenting out the broken path is still rejected.)
14. **`request_credentials`** (`PHASE_2_MILESTONE_BUILD` | `LIVE_ACTION_VERIFICATION`): Parks a secret-dependent milestone so Praxloop finishes all offline milestones before pausing in `AWAITING_CREDENTIALS`.
    - *Key fields:* `project_token`*, `milestone_code`*, `credentials`* (`[{ env_var, description, setup_instructions }]`).
15. **`confirm_credentials_ready`** (`AWAITING_CREDENTIALS`): Resumes once the user confirms env vars are set locally (names only, never secret values).
    - *Key fields:* `project_token`*, `configured_env_vars`*, `notes`.
16. **`submit_visual_review`** (`PHASE_2B_VISUAL_REVIEW`): Runs live visual and runtime inspection on `web_saas`, `game_2d`, `game_3d`, `mobile_desktop`, and `bot_automation` (up to 3 rounds).
    - *Key fields:* `project_token`*, `telemetry`* (`runtime_kind`, `rendered_real_output`, `frames_captured_count`, `timestamps_changed_count`, `pixel_diff_verified`, `pixel_diff_percent` / `changed_pixels_count`, `distinct_color_or_element_check`, `console_or_runtime_errors_count`, `crash_or_hang_detected`, `layout_overflow_checked` / `overflow_detected` / `broken_assets_count`, `fps_or_frame_metric` / `target_fps` / `p95_frame_ms` / `max_frame_ms` / `game_graphics_scores` / `game_graphics_defects_checked`, `bot_checks`), `inspected_files`* (with `size_bytes > 0` and 64-char `sha256` from `npx praxloop hash`), `reference_files` (up to 25 local paths from `.praxloop/references/`), `previous_round_comparison` (required Round 2+), `what_was_seen`*, `verdict`* (`approved` | `changes_requested`), `issues`*, `summary`*, `unverified_reason` (for `unverified_no_display` on displayless hosts), `screenshots` (Cycle 1 preview only), `reasoning`, `strategy_reset`.

### Final Audit, Sign-Off & Loop Improvements (3)
17. **`submit_final_audit`** (`PHASE_3_FINAL_AUDIT`): Verifies full-app security, performance, error handling, and end-to-end live proof before entering `PHASE_4_LOOP_IMPROVEMENT` (if `infinite_loop` is true), `AWAITING_USER_ACCEPTANCE` (if UAT enabled), or `PRODUCTION_COMPLETE`.
    - *Key fields:* `project_token`*, `summary`*, `security_checked`*, `performance_checked`*, `error_handling_checked`*, `e2e_live_verification`*, `security_evidence`, `performance_evidence`, `error_handling_evidence`, `code_snippets`, `ui_copy`, `screenshots` (Cycle 1), `local_evidence_paths`, `screenshot_unavailable_reason`, `reasoning`, `rule_compliance`, `git_commit_sha`, `git_tag`, `strategy_reset`.
18. **`approve_final_delivery`** (`AWAITING_USER_ACCEPTANCE`): Accepts (`approved: true`) or reopens `BUG_FIX_LOOP` (`approved: false`, `changes_requested`).
    - *Key fields:* `project_token`*, `approved`*, `notes`, `changes_requested`, `milestone_code`.
19. **`submit_loop_improvement`** (`PHASE_4_LOOP_IMPROVEMENT`): Submits Cycle `N` improvements (`C{N}-M1`, `C{N}-REQ-001+`) when Infinite Loop is active.
    - *Key fields:* `project_token`*, `summary`*, `items`* (1 to 10 items across `graphics`, `design`, `skins_assets`, `messages_ux`, `error_handling`, `functions_logic`, `performance`, `security`, `tests`), `in_scope_confirmation`* (`true`), `regression_check_summary`*, `out_of_scope_rejected_ideas`, `local_evidence_paths` (under `.praxloop/loop-evidences/`), `screenshots` (rejected), `git_commit_sha`, `git_tag`, `strategy_reset`.

### Multi-CLI Task Board & High-Fanout Subagents (3)
20. **`assign_tasks`** (`PHASE_2_MILESTONE_BUILD`, `LIVE_ACTION_VERIFICATION`, `BUG_FIX_LOOP`, `PHASE_3_FINAL_AUDIT`): Splits a milestone into 1 to 50 disjoint tasks (`owned_files` must not overlap) and returns `data.cli_handoff`. On complex or multi-milestone projects for subagent-capable clients, `mandatory_directive.delegation_plan` scales automatically to **10 to 20 parallel subagents** with strictly disjoint `owned_files` across parallel waves. When multi-CLI (`2+` CLIs) is enabled, Praxloop always includes the host CLI in `enabled_clis`, auto-generates role-scoped tasks for secondary CLIs, and verifies secondary CLI completion (`DONE`) or explicit fallback/unavailability handling before cycle sign-off (`submit_final_audit`).
    - *Key fields:* `project_token`*, `milestone_code`*, `tasks`* (`task_code`, `title`, `description`, `role`, `preferred_cli`, `preferred_model`, `owned_files`).
21. **`claim_next_task`** (any phase): Registers a worker and runs `claim`, `heartbeat`, `release`, or `list` with atomic expiring leases (default 15 minutes). Review phases require an explicit enabled reviewer `cli_binary` (`claude`, `codex`, `cursor-agent`, `agy`, `gemini`, `opencode`) distinct from the lead CLI.
    - *Key fields:* `project_token`*, `action`*, `worker_name`*, `client_name`, `cli_binary`, `model_name`, `roles`, `milestone_code`, `task_code`, `allow_any_cli`, `lease_ttl_ms`.
22. **`submit_task_result`** (active lease holder): Marks a task `DONE` or `BLOCKED`. Only `coding` (Programmer) child CLIs may edit `owned_files`; all other child roles (`research`, `docs`, `architecture`, `ui_design`, `qa_audit`) and all review tasks (`__PLAN_REVIEW__`, `__VISUAL_REVIEW__`, `__LOOP_IMPROVEMENT__`) must pass `touched_files: []` plus `git_status_before` / `git_status_after` (or `not_a_git_repo: true`).
    - *Key fields:* `project_token`*, `task_code`*, `worker_name`*, `status`*, `result_summary`*, `touched_files`*, `reasoning`, `allow_out_of_scope`, `fallback_to_lead`, `review_verdict`, `review_issues`, `visual_issues`, `additional_improvements`, `local_evidence_paths`, `vision_unavailable`, `live_run_unavailable_reason`, `git_status_before`, `git_status_after`, `not_a_git_repo`.

---

## Prompts (4), Resource Templates (5) & MCP App UI (1)

- **Prompts:**
  - `praxloop_build` (`goal`*, `domain_pack`, `client_environment`)
  - `praxloop_resume` (`project_token`, `instructions`, `use`, `skip`, `rules`, `routing`)
  - `praxloop_audit` (`goal`*, `repo_summary`)
  - `praxloop_worker` (`task_code`, `worker_name`)
- **Read-only Resource Templates:**
  - `praxloop://project/{token}/state`
  - `praxloop://project/{token}/docs`
  - `praxloop://project/{token}/bugs`
  - `praxloop://project/{token}/traceability`
  - `praxloop://project/{token}/tasks`
- **Interactive MCP App Resource:**
  - `ui://praxloop/tracker.html` (`mimeType: "text/html;profile=mcp-app"`), attached via `_meta.ui.resourceUri` and `_meta["ui/resourceUri"]` to `start_project`, `get_next_step`, `get_project_report`, and `submit_milestone_build`. Renders a read-only progress card from `structuredContent.tracker` with 5-stage progress, milestones, verified `REQ-*` counts, open bugs, cycle/cooldown state, and safe `/p/:viewId` link (zero `project_token` exposure).

---

## Infinite Loop & Smart Improvement Directives

When `infinite_loop` is active (`PHASE_4_LOOP_IMPROVEMENT` or Cycle 2+):
- **Never self-pause:** Never call `control_project` (`action: "pause"` or `action: "skip"` with `"infinite_loop"`), never ask for user confirmation/UAT/blueprint approval, never emit build recaps, and never tell the user "say continue for cycle N". Only `AWAITING_CREDENTIALS` for genuine missing env vars or an explicit user instruction pauses the loop.
- **Keep evidence local:** Never pass base64 `screenshots` in `PHASE_4_LOOP_IMPROVEMENT` or Cycle 2+; save captures and logs under `.praxloop/loop-evidences/` and submit `local_evidence_paths`.
- **Smart improvement & anti-bloat discipline:**
  1. Deepen existing features first: visual craft, UI/UX polish, animations, performance, reliability, error handling, edge cases, and test depth.
  2. Add a new feature or mechanic ONLY when genuinely needed to make the core product complete and cohesive.
  3. Reject filler, bloat, and unrequested paid external APIs or API keys.

## CLI Quota Failover (`npx praxloop run`)

For unattended runs and Infinite Loop endurance across rate limits, run `npx praxloop run --auto-approve` in the workspace:
- Configures and rotates across all 6 allowlisted CLI binaries: `claude`, `codex`, `cursor-agent`, `agy`, `gemini`, `opencode`.
- Supports client setup via `npx praxloop init` for `claude-code`, `claude-desktop`, `cursor`, `vscode`, `antigravity`, `codex`, `gemini`, `opencode`, and `windsurf`, verifying the live `POST https://praxloop.pro/mcp` handshake (`22` tools) and printing a 1-line starter prompt.
- Supports GUI-to-CLI resume: `npx praxloop run` sends `User-Agent: praxloop-cli/0.7.0`, includes the host/primary CLI alongside `--agents` in `enabled_clis`, requires explicit local opt-in (`--auto-approve`, `PRAXLOOP_AUTO_APPROVE=1`, or TTY confirmation) for skip-permission flags, and promotes GUI-only / `chat_only` projects (`claude_desktop`, `chatgpt`) to `local_coding_agent` cleanly so multi-CLI orchestration works without `override_error`.
- On quota exhaustion, immediately fails over to the next configured CLI, sleeps with an OS wake-lock until the parsed reset timestamp (+ 60s buffer) if all CLIs are on cooldown, resumes automatically via `get_next_step`, and prints a clean Morning / Exit Summary on exit (without ever exposing `project_token`).
