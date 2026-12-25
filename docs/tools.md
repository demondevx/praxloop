# MCP Reference

Praxloop exposes **22 tools**, **4 prompts**, **5 read-only resource templates**, and **1 interactive MCP App resource** (`ui://praxloop/tracker.html`) at `https://praxloop.pro/mcp` (MCP server `v1.9.0`).

The endpoint uses stateless remote HTTP over `POST /mcp` (`Content-Type: application/json`, max 1 MB request body, max 10 JSON-RPC requests per batch). `GET`, `DELETE`, and `HEAD` requests to `/mcp` return `405` with `Allow: POST`. Every tool declares a `title`, MCP `annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`), parameter descriptions, and an `outputSchema`.

---

## How Responses Work

Every tool call returns a structured JSON status object with your current phase, completion percentage, the exact next tool to call, and clear next-step instructions:

```json
{
  "project_token": "pxl_...",
  "live_dashboard_url": "https://praxloop.pro/p/...",
  "phase": "LIVE_ACTION_VERIFICATION",
  "loop_status": "MUST_CONTINUE",
  "completion_percent": 42,
  "next_required_tool": "submit_live_verification",
  "state_snapshot": {
    "project_name": "...",
    "domain_pack": "web_saas",
    "current_milestone": "M1",
    "milestones_passed": 0,
    "milestones_total": 3,
    "open_bugs": 0,
    "verified_reqs": "0/8",
    "praxloop_anchor_file": {
      "project_token": "pxl_...",
      "view_id": "...",
      "live_dashboard_url": "https://praxloop.pro/p/...",
      "endpoint": "https://praxloop.pro/mcp",
      "domain_pack": "web_saas"
    }
  }
}
```

### Status Values (`loop_status`)

| Value | Meaning |
| :--- | :--- |
| `MUST_CONTINUE` | Work is in progress. Follow the next-step instructions and keep going. |
| `AWAITING_USER_SETUP` | Paused during the 1-by-1 initial setup interview on a new project. Call `submit_setup` to answer. |
| `AWAITING_BLUEPRINT_APPROVAL` | Paused for your review of the plan (when `mode` is `"approve_blueprint"` or `checkpoints_mode` is `"blueprint_and_uat"`). |
| `AWAITING_CREDENTIALS` | Paused because the remaining milestone needs environment variables or API keys from you. |
| `AWAITING_USER_ACCEPTANCE` | Paused after `submit_final_audit` passes so you can confirm final sign-off or request changes via `approve_final_delivery`. |
| `PRODUCTION_COMPLETE` | Every milestone passed, every requirement was verified at runtime, and zero open bugs remain. |

### Automatic Recovery & `expected_payload_skeleton`

If your client calls a tool out of order or leaves out a required or invalid field, Praxloop does not crash the session. It returns a recovery envelope with `expected_payload_skeleton` (the exact minimal JSON keys and valid placeholder types for that tool and phase) so the agent fixes the payload on the very next call.

### Token-Efficient Resume (`resume_brief`) & MCP App Card (`ui://praxloop/tracker.html`)

`get_next_step` includes a compact `resume_brief` object (`phase`, `improvement_cycle`, `next_required_tool`, `active_milestone`, `last_accepted_git_commit_sha`, `remaining_req_ids`, `open_bugs_by_severity`, `last_verification_failure`, `active_rules_and_packs`, `blockers`, `last_action`) so fresh sessions recover full working context in a few hundred tokens.

Four tools (`start_project`, `get_next_step`, `get_project_report`, and `submit_milestone_build`) also attach `_meta.ui.resourceUri` and `_meta["ui/resourceUri"]` pointing to `ui://praxloop/tracker.html` (`mimeType: "text/html;profile=mcp-app"`) and return `structuredContent.tracker` alongside identical `content` text. Compatible MCP App hosts render a read-only dark matte progress card (hydrating from either `structuredContent` or JSON `content[0].text` fallback across all 16 phases) linking safely to `/p/:viewId` without ever exposing `project_token`.

### Compact Envelopes & Live Runner State (`v1.4.0 - v1.5.0`)

During long or Infinite Loop runs, mutating tool responses compact unchanged `delegation_plan`, `active_rules`, `visual_benchmark_brief`, and `acceptance_rubric` boilerplate (reporting `mandatory_directive.compact_envelope` and `mandatory_directive.compact_rules`), while always sending `objective`, `required_actions`, `stop_forbidden_reason`, `owner_instructions`, `stuck_recovery`, and `setup_question` in full. `start_project`, `get_next_step`, `get_project_report`, any call where rules/routing/phase changed, and any call passing `verbose_directive: true` always return full directive blocks. Both `get_next_step` and `get_project_report` expose live `state_snapshot` fields (`paused`, `enabled_clis`, `cli_role_mapping`, `cli_auto_approve`, `visual_review_enabled`, `checkpoints_mode`, `active_rule_packs`, `infinite_loop`, `runner_cooldown`) for `npx praxloop status --live`, `npx praxloop run`, and local hooks while keeping `state_snapshot.praxloop_anchor_file` strictly to the 5-field `.praxloop.json` shape.

### MCP Tool Annotations

All 22 tools set `destructiveHint: false` and `openWorldHint: false`, and declare a compact `outputSchema` matching the 17 top-level fields of `LoopEnvelope` (`project_token`, `live_dashboard_url`, `phase`, `loop_status`, `completion_percent`, `next_required_tool`, `stop_forbidden_reason`, `mandatory_directive`, `state_snapshot`, `accepted`, `resume_brief`, `tracker`, `recovery`, `gate_violations`, `pending_credentials`, `community_note`, `data`):

| Group | `readOnlyHint` | `idempotentHint` | Tools |
| :--- | :--- | :--- | :--- |
| Read-only (2) | `true` | `true` | `get_next_step`, `get_project_report` |
| Idempotent write (6) | `false` | `true` | `submit_setup`, `control_project`, `approve_blueprint`, `approve_final_delivery`, `request_credentials`, `confirm_credentials_ready` |
| Non-idempotent write (14) | `false` | `false` | `start_project`, `submit_discovery`, `submit_blueprint`, `submit_prep`, `submit_milestone_build`, `submit_live_verification`, `report_bug`, `submit_bug_fix`, `submit_visual_review`, `submit_loop_improvement`, `submit_final_audit`, `assign_tasks`, `claim_next_task`, `submit_task_result` |

---

## Tools (22)

Fields marked with `*` are required.

### 1. `start_project`
Creates a new project and returns a private `project_token` plus a read-only browser progress URL.

- **Inputs:**
  - `name` (required): Project name
  - `goal` (required): What you are building
  - `domain_pack` (optional): `web_saas` | `backend_api` | `bot_automation` | `game_3d` | `game_2d` | `mobile_desktop` | `cli_library` | `general` (auto-detected if omitted)
  - `client_environment` (optional): `local_coding_agent` | `cloud_sandbox` | `chat_only`
  - `mode` (optional): `full_autopilot` (default) | `approve_blueprint`
  - `tech_stack` (optional): List of frameworks or languages
  - `repo_files` (optional): Initial file list to help detect the project type
  - `client_name` (optional): `claude_code` | `claude_desktop` | `cursor` | `antigravity` | `chatgpt` | `opencode` | `windsurf` | `codex` | `gemini_cli` | `other`
  - `saved_preferences` (optional): Contents read verbatim from an existing local `~/.praxloop-prefs.json` file (only `always_allow` / `always_deny` decisions are pre-applied; omit when the file does not exist)
  - `user_rules` (optional): Inline custom project rules (max 30 rules, 200 chars each)
  - `model_routing` (optional): Preferred model identifier per agent role

### 2. `submit_setup`
Records the user's reply to the single active 1-by-1 setup question in order while the project is in `AWAITING_USER_SETUP` (clients must pause and wait for the user's reply before submitting), returning `prefs_write_instruction` for `~/.praxloop-prefs.json` whenever `always_allow` or `always_deny` is chosen on a choice question. Plain-text follow-up confirmations (`user_rules_input` and `cli_role_assignment`, `input_mode: "free_text"`) omit the 4-button widget, default `decision` to `"allow"` if omitted, and are never written as separate decision keys in `~/.praxloop-prefs.json`.

- **Inputs:** `project_token`*, `question_id`* (`github_skills` | `deep_research` | `multi_cli` | `require_reasoning` | `user_rules` | `user_rules_input` | `checkpoints` | `cli_role_mapping` | `cli_role_assignment` | `plan_review` | `infinite_loop`), `decision` (`allow` | `always_allow` | `deny` | `always_deny`; required for choice questions, optional for `user_rules_input` and `cli_role_assignment`), `skills_mode` (`none` | `installed_only` | `github_and_installed`), `research_depth` (`none` | `standard` | `deep`), `checkpoints_mode` (`none` | `uat` | `blueprint_and_uat`), `rules`, `rule_packs` (optional array from `game-open-world`, `game-tactical-coop`, `game-polish`, `clean-ui`, `app-ui-2026`, `security-hardened`, `bot-safety`, on top-level or `answers[]` items), `load_repo_rules`, `remove_rule_indices` (1-based integers `1..30`), `replace_rules`, `detected_clis`, `enabled_clis`, `cli_role_mapping`, `role_mapping`, `model_routing`, `cli_auto_approve`

### 3. `control_project`
Updates an active project mid-loop, re-runs the 1-by-1 setup interview on the same `project_token` and `view_id` via `action: "reset_setup"`, starts a follow-up improvement cycle on the same `project_token` and `view_id` via `action: "new_cycle"`, or updates live runner cooldown state via `action: "report_cooldown"` and `action: "clear_cooldown"`. During `AWAITING_USER_SETUP`, only `pause`, `continue`, `report_cooldown`, and `clear_cooldown` are accepted so setup completes 1-by-1 via `submit_setup`. Core verification steps (live verification, bug-fix loops, and final audit) cannot be skipped. Calling `reset_setup` over MCP (or calling `pause` / `skip` with `"infinite_loop"` over MCP while Infinite Loop is active) requires `user_explicitly_requested: true` and a verbatim `user_message_quote` (2 to 500 characters); unauthorized agent-initiated attempts are rejected with `GATE_REJECTED` (`SELF_RESET_SETUP_FORBIDDEN` or `SELF_PAUSE_FORBIDDEN`), while the signed-in owner's `Pause` and `Stop Infinite Loop` dashboard buttons work directly. Updating `enabled_clis` via `action: "use"` automatically prunes or remaps stale `cli_role_mapping` entries.

- **Inputs:** `project_token`*, `action`* (`continue` | `pause` | `skip` | `use` | `update_rules` | `update_routing` | `set_checkpoints` | `reset_task_lease` | `reset_setup` | `new_cycle` | `report_cooldown` | `clear_cooldown`), `features` (`skills`, `research`, `prep`, `plan_review`, `visual_review`, `infinite_loop`, `uat`, `multi_cli`, `reasoning` for `skip`; `plan_review`, `visual_review`, `infinite_loop`, `reasoning`, `skills`, `research`, `prep` for `use`), `reason`, `user_explicitly_requested` (boolean, required when calling `reset_setup`, or when pausing or skipping `infinite_loop` via MCP while Infinite Loop is active), `user_message_quote` (2 to 500 chars, verbatim user request required alongside `user_explicitly_requested: true`), `rerun_prep` (boolean for `reset_setup`, runs `PHASE_0B_PREP` once before returning to `setup_return_phase`), `verbose_directive` (boolean, forces full directive blocks), `client_name` (optional `claude_code` | `claude_desktop` | `cursor` | `antigravity` | `chatgpt` | `opencode` | `windsurf` | `codex` | `gemini_cli` | `other` for `use`), `client_environment` (optional `local_coding_agent` | `cloud_sandbox` | `chat_only` for `use`), `goal_update` (for `new_cycle`), `rescan` (boolean for `new_cycle`, starts at `PHASE_0_DISCOVERY` when `true` instead of `PHASE_1_BLUEPRINT`), `rollback_to_sha` (optional 7-40 hex SHA for `new_cycle`), `rollback_to_tag` (optional safe tag for `new_cycle`), `detected_clis`, `enabled_clis`, `cli_role_mapping`, `cli_auto_approve`, `user_rules`, `rules`, `rule_packs`, `superseded_rule_ids` (optional rule IDs to replace in-place on `update_rules`), `replace_rules`, `model_routing`, `checkpoints_mode` (`none` | `uat` | `blueprint_and_uat`), `task_code`, `cooldown_agent` (`claude` | `codex` | `cursor-agent` | `agy` | `gemini` | `opencode` | `all`), `cooldown_reset_at` (ISO-8601 UTC string or `null`), `cooldown_reason` (max 240 chars, sanitized), `failover_agent` (`claude` | `codex` | `cursor-agent` | `agy` | `gemini` | `opencode` | `all` | `null`)

### 4. `submit_discovery`
Records what already exists in your workspace. If complete specs already exist, Praxloop jumps straight into building; otherwise it moves to preparation (if enabled) or planning.

- **Inputs:** `project_token`*, `workspace_scanned`*, `existing_docs`, `proposed_requirements`, `proposed_milestones`, `notes`, `repo_rules_content` (raw text of `.praxloop-rules.md` or `.praxloop-rules.json`, max 32 KB)

### 5. `submit_prep`
Runs the 2-step local skills selection and host-browser deep research step during `PHASE_0B_PREP`, saving `SKILLS_PLAN` and `RESEARCH_BRIEF` (size-capped per document) and logging unavailable steps under `Skipped Steps`. When `github_skills` is allowed (`github_and_installed` mode), `complete_prep` enforces adopting **15 to 20** skills (combining local `.md` files and installed GitHub skills), unless `tiny_project_exception: true` with a documented `tiny_project_reason` (>= 20 chars) or `skills_unavailable: true` is passed.

- **Inputs:** `project_token`*, `action`* (`propose_skills` | `complete_prep`), `skill_candidates` (max 60), `installed_skills` (15-20 in `github_and_installed` mode; max 20), `skipped_skills`, `tiny_project_exception`, `tiny_project_reason`, `skills_unavailable`, `skills_unavailable_reason`, `web_access_status` (`full` | `no_reddit` | `none`), `sources`, `key_takeaways`, `pitfalls`, `design_impact`

### 6. `submit_blueprint`
Saves the project's planning documents, numbered requirements (`REQ-001`, ...), and milestone plan. On **Cycle 1**, enforces structural depth checks on every major document (`>= 3` `##` subsections, at least 1 Markdown list or table, substantial non-whitespace length, doc-type-specific substance, zero `TBD` or filler); Cycle 2+ allows concise delta updates. (`submit_discovery` passes greenfield projects when `existing_docs` is omitted/`[]`, and runs Cycle-1 depth checks when `existing_docs` are supplied.) When `plan_review` is enabled with 2 or more CLIs, transitions into `PHASE_1B_PLAN_REVIEW`.

- **Inputs:** `project_token`*, `documents`*, `requirements`*, `milestones`*

### 7. `approve_blueprint`
Approves the saved plan when running with `mode: "approve_blueprint"` or `checkpoints_mode: "blueprint_and_uat"`. Passing `approved: false` returns the project to `PHASE_1_BLUEPRINT` with optional revision `notes`.

- **Inputs:** `project_token`*, `approved`* (`true` or `false`), `notes`

### 8. `get_next_step`
Read-only resume call. Returns the current phase, active milestone, open bugs, `resume_brief`, next action, and MCP App `structuredContent.tracker` summary (always returns full directive blocks without mutating compact cache). Automatically reconciles stale project state (such as open bugs remaining in `LIVE_ACTION_VERIFICATION` / `PHASE_2_MILESTONE_BUILD` / `PHASE_3_FINAL_AUDIT`, contradictory checkpoint modes when `infinite_loop` is active, and cycle-aligned visual review / loop evidence paths).

- **Inputs:** `project_token`*, `verbose_directive` (optional boolean), `summary_only` (optional boolean for lightweight CLI/hook polling)

### 9. `submit_milestone_build`
Verifies that the active milestone covers all of its requirements, compiles, passes type checks and tests, and has no unfinished stubs or skipped tests. On `v2` `local_coding_agent` and `cloud_sandbox` builds, `build_output` and `tests_output` are required (at least 5 characters each). Accepts optional `git_commit_sha` and `git_tag` to save a Git checkpoint on pass, plus `strategy_reset` when recovering from a detected stuck loop.

- **Inputs:** `project_token`*, `milestone_code`*, `summary`*, `touched_files`*, `implemented_reqs`*, `build_passed`*, `typecheck_passed`*, `tests_passed`*, `build_output`, `tests_output`, `code_snippets`, `ui_copy`, `doc_texts`, `reasoning`, `rule_compliance`, `git_commit_sha`, `git_tag`, `strategy_reset`

### 10. `submit_live_verification`
Records real runtime test proof for the active milestone (or re-tests a bug fix). Failures automatically open a tracked bug; passes advance to the next milestone, `PHASE_2B_VISUAL_REVIEW` (on enabled `v2` visual and bot packs), or `PHASE_3_FINAL_AUDIT`. In Cycle 1, accepts up to 2 optional compressed screenshots (`screenshots`, each `{ label, data_url }` in PNG, JPEG, or WebP format, max 120 KB, 12 max per project) or `local_evidence_paths` under `.praxloop/visual-review/` or `.praxloop/loop-evidences/`. On `v2` projects, validates per-requirement `req_checks`, and requires at least 1 screenshot, `local_evidence_paths`, or `screenshot_unavailable_reason` (at least 10 characters) on non-`chat_only` visual packs until the 12-screenshot cap is reached. During Infinite Loop Cycle 2+, base64 `screenshots` are rejected and `local_evidence_paths` under `.praxloop/loop-evidences/` are required on visual packs. On `game_2d` and `game_3d`, accepts optional `target_fps`, `p95_frame_ms`, and `max_frame_ms` (top-level or inside `domain_proof`) and automatically opens a `P1` regression bug into `BUG_FIX_LOOP` if `p95_frame_ms > 1000 / target_fps`. Accepts optional `git_commit_sha`, `git_tag`, and `strategy_reset`.

- **Inputs:** `project_token`*, `milestone_code`*, `bug_code`, `screenshots`, `local_evidence_paths`, `screenshot_unavailable_reason`, `commands_run`, `boot_logs`, `actions_executed`, `runtime_errors_count`, `console_errors_count`, `unhandled_rejections_count`, `unexpected_http_errors_count`, `domain_proof`, `target_fps`, `p95_frame_ms`, `max_frame_ms`, `chat_verification`, `milestone_regression_verified`, `req_checks`, `git_commit_sha`, `git_tag`, `strategy_reset`

### 11. `report_bug`
Logs a new bug during building, testing, or final audit, or reopens a finished (`PRODUCTION_COMPLETE`) project on the same progress URL for UI, graphics, or behavior changes. In Cycle 1, accepts up to 2 optional compressed screenshots (PNG, JPEG, or WebP, max 120 KB, 4 max per bug, 12 max per project) and optional `local_evidence_paths`. During Infinite Loop Cycle 2+, use `local_evidence_paths` under `.praxloop/loop-evidences/` instead of base64 `screenshots`.

- **Inputs:** `project_token`*, `milestone_code`*, `severity`* (`P0` to `P3`), `title`*, `repro_steps`*, `expected_behavior`*, `actual_behavior`*, `screenshots`, `local_evidence_paths`

### 12. `submit_bug_fix`
Records a fix for an open bug and moves it to live re-verification (bugs only close after re-verification passes). For **`P0` and `P1`** bugs, `regression_test_output` is required and must prove a passing test covers the bug; fixes that delete, `.skip`, or comment out the broken path are rejected (`P2` and `P3` remain backward-compatible without mandatory `regression_test_output`, while still rejecting deletion/comment-out workarounds). Repeated failed fixes require a concrete `root_cause_proof` explanation (at least 30 characters), and stuck-loop triggers require a `strategy_reset` explanation (>= 40 characters comparing two different root causes). Accepts optional `screenshots` in Cycle 1 (PNG, JPEG, or WebP, max 120 KB, 4 max per bug, 12 max per project) and optional `local_evidence_paths` (required instead of base64 `screenshots` during Infinite Loop Cycle 2+).

- **Inputs:** `project_token`*, `bug_code`*, `fix_summary`*, `changed_files`*, `root_cause_proof`, `strategy_reset`, `regression_test_output`, `code_snippets`, `screenshots`, `local_evidence_paths`, `reasoning`, `rule_compliance`

### 13. `request_credentials`
Parks a milestone that needs external environment variables (such as API keys or bot tokens). Praxloop finishes all other milestones first before pausing for your keys.

- **Inputs:** `project_token`*, `milestone_code`*, `credentials`* (list of `{ env_var, description, setup_instructions }`)

### 14. `confirm_credentials_ready`
Resumes a parked milestone once you have configured the requested environment variables locally.

- **Inputs:** `project_token`*, `configured_env_vars`*, `notes`

### 15. `submit_visual_review`
Submits real-time visual and runtime inspection results during `PHASE_2B_VISUAL_REVIEW` after all milestones pass. Requires real execution (`browser`, `native_executable`, or `bot`, or an explicit `unverified_no_display` reason of at least 20 characters when no display exists), vision-inspected local screenshot objects (`inspected_files` with `{ path, size_bytes > 0, sha256 }` under `.praxloop/visual-review/` or `.praxloop/loop-evidences/`, requiring at least 2 distinct `sha256` hashes when `frames_captured_count >= 3`), positive `pixel_diff_percent` or `changed_pixels_count` when `pixel_diff_verified: true`, per-file `what_was_seen` observations, automatic `.praxloop/references/` scan passed via `reference_files` (up to **25** local-only image, video, or document files; zero bytes uploaded), Round 2+ `previous_round_comparison` (`compared_against`, `improved_items`, `regressed_areas`, optional `reference_alignment_notes`), and 7 integer `game_graphics_scores` (`1..10`) for `game_2d` and `game_3d` (benchmarked against 2026 new-gen craft standards using original assets only, never low-poly or blocky baselines). On `game_2d` and `game_3d`, optional `target_fps`, `p95_frame_ms`, and `max_frame_ms` metrics in `telemetry` automatically block `approved` and file a `P1` regression bug into `BUG_FIX_LOOP` when `p95_frame_ms > 1000 / target_fps`. Dispatches read-only reviewer CLIs when multi-CLI is enabled, creates polish milestones on `changes_requested` (up to 3 rounds), or advances to `PHASE_3_FINAL_AUDIT`.

- **Inputs:** `project_token`*, `telemetry`* (`runtime_kind`, `rendered_real_output`, `frames_captured_count`, `timestamps_changed_count`, `pixel_diff_verified`, `pixel_diff_percent`, `changed_pixels_count`, `distinct_color_or_element_check`, `console_or_runtime_errors_count`, `crash_or_hang_detected`, plus pack-specific `layout_overflow_checked` / `overflow_detected` / `broken_assets_count`, `fps_or_frame_metric` / `target_fps` / `p95_frame_ms` / `max_frame_ms` / `game_graphics_scores` / `game_graphics_defects_checked`, or `bot_checks`), `inspected_files`*, `what_was_seen`*, `reference_files`, `previous_round_comparison`, `verdict`* (`approved` | `changes_requested`), `issues`*, `summary`*, `unverified_reason`, `screenshots` (Cycle 1 optional preview only; rejected in Loop Improvements), `reasoning`

### 16. `submit_loop_improvement`
Submits an in-scope Loop Improvements proposal during `PHASE_4_LOOP_IMPROVEMENT` when Infinite Loop is active. Deepens existing features first (visual craft, UI/UX, animations, performance, reliability, error handling, edge cases, tests), adds new features or mechanics only when genuinely needed to make the core product complete, rejects bloat and unrequested paid external APIs/keys, rejects base64 `screenshots`, validates workspace-relative `local_evidence_paths` under `.praxloop/loop-evidences/`, optionally dispatches read-only reviewer CLIs, records optional `git_commit_sha` and `git_tag` checkpoints, and appends Cycle `N` milestones (`C{N}-M1`, `C{N}-REQ-001+`) on the same tracker to re-enter `PHASE_2_MILESTONE_BUILD`.

- **Inputs:** `project_token`*, `summary`* (>= 20 chars), `items`* (1 to 10 items with `title`, `category`, `priority`, `target_files`, `description`, `acceptance_criteria`, optional `source_cli`), `in_scope_confirmation`* (`true`), `regression_check_summary`* (>= 15 chars), `out_of_scope_rejected_ideas`, `local_evidence_paths`, `screenshots` (rejected), `git_commit_sha`, `git_tag`

### 17. `submit_final_audit`
Runs end-to-end checks across security, performance, error handling, and full-app runtime testing before marking the project complete, entering `AWAITING_USER_ACCEPTANCE` when UAT checkpoints are enabled, or entering `PHASE_4_LOOP_IMPROVEMENT` when `infinite_loop` is enabled. On `v2` projects, requires written `security_evidence`, `performance_evidence`, and `error_handling_evidence` (at least 15 characters each), per-requirement `req_checks` in `e2e_live_verification` (scoped to current-cycle requirements on Cycle 2+ while verifying prior requirements remain `LIVE_VERIFIED`), and at least 1 screenshot, `local_evidence_paths`, or `screenshot_unavailable_reason` (at least 10 characters) on non-`chat_only` visual packs (using `.praxloop/loop-evidences/` `local_evidence_paths` only during Infinite Loop Cycle 2+). Accepts optional `git_commit_sha`, `git_tag`, and `strategy_reset`.

- **Inputs:** `project_token`*, `summary`*, `security_checked`*, `performance_checked`*, `error_handling_checked`*, `e2e_live_verification`*, `code_snippets`, `ui_copy`, `screenshots`, `local_evidence_paths`, `screenshot_unavailable_reason`, `security_evidence`, `performance_evidence`, `error_handling_evidence`, `reasoning`, `rule_compliance`, `git_commit_sha`, `git_tag`, `strategy_reset`

### 18. `approve_final_delivery`
Records final user acceptance sign-off during `AWAITING_USER_ACCEPTANCE`. `approved: true` moves the project to `PRODUCTION_COMPLETE`; `approved: false` requires non-empty `changes_requested` and reopens the bug-fix loop. When `infinite_loop` is enabled, returns a recovery hint pointing to `control_project` `action: "skip"` with `features: ["infinite_loop"]` if the user wants to stop and finalize.

- **Inputs:** `project_token`*, `approved`* (`true` or `false`), `notes`, `changes_requested`, `milestone_code`

### 19. `assign_tasks`
Creates or replaces disjoint milestone tasks on the multi-CLI task board (allowed during `PHASE_2_MILESTONE_BUILD`, `LIVE_ACTION_VERIFICATION`, `BUG_FIX_LOOP`, and `PHASE_3_FINAL_AUDIT`).

- **Inputs:** `project_token`*, `milestone_code`*, `tasks`*

### 20. `claim_next_task`
Registers a worker and performs `claim`, `heartbeat`, `release`, or `list` on the task board with atomic expiring leases (default 15 minutes; `lease_ttl_ms` clamped to 60,000-3,600,000 ms). During review phases (`PHASE_1B_PLAN_REVIEW`, `PHASE_2B_VISUAL_REVIEW`, `PHASE_4_LOOP_IMPROVEMENT`), requires an explicit enabled reviewer `cli_binary`, ignores `allow_any_cli`, and blocks the lead client from claiming its own review task.

- **Inputs:** `project_token`*, `action`* (`claim` | `heartbeat` | `release` | `list`), `worker_name`*, `client_name`, `cli_binary` (`claude` | `codex` | `cursor-agent` | `agy` | `gemini` | `opencode`), `model_name`, `roles`, `milestone_code`, `task_code`, `allow_any_cli`, `lease_ttl_ms`

### 21. `submit_task_result`
Completes (`DONE`) or marks blocked (`BLOCKED`) a claimed task. Role-based permissions apply across all phases: the host CLI keeps full permission, child CLIs assigned to `coding` (Programmer) may edit files inside `owned_files` (unless `allow_out_of_scope: true`), and all other child-CLI roles (`research`, `docs`, `architecture`, `ui_design`, `qa_audit`) plus all read-only review tasks (`__PLAN_REVIEW__`, `__VISUAL_REVIEW__`, `__LOOP_IMPROVEMENT__`) enforce `touched_files: []`, reject `allow_out_of_scope: true`, and verify zero unauthorized workspace edits via `git_status_before` and `git_status_after` (allowing only `.praxloop/visual-review/` and `.praxloop/loop-evidences/`, or `not_a_git_repo: true`). Plan review tasks require `review_verdict` and `review_issues`; visual review tasks accept `visual_issues`, `local_evidence_paths`, `vision_unavailable`, and `live_run_unavailable_reason`; loop improvement review tasks accept `additional_improvements` and `local_evidence_paths`.

- **Inputs:** `project_token`*, `task_code`*, `worker_name`*, `status`* (`DONE` | `BLOCKED`), `result_summary`*, `touched_files`*, `git_status_before`, `git_status_after`, `not_a_git_repo`, `reasoning`, `allow_out_of_scope`, `fallback_to_lead`, `review_verdict`, `review_issues`, `visual_issues`, `additional_improvements`, `local_evidence_paths`, `vision_unavailable`, `live_run_unavailable_reason`

### 22. `get_project_report`
Read-only summary of all milestones, requirements, bugs, visual review rounds, loop improvement cycles, local bug evidences, workers, tasks, and your live progress page URL.

- **Inputs:** `project_token`*, `summary_only` (optional boolean for lightweight status polling)

---

## Prompts (4)

| Prompt | Arguments | Purpose |
| :--- | :--- | :--- |
| `praxloop_build` | `goal`*, `domain_pack`, `client_environment` | Start a new end-to-end build from setup and discovery through blueprint, milestone builds, live verification, visual review, final audit, and optional Infinite Loop improvements. |
| `praxloop_resume` | `project_token`, `instructions`, `use`, `skip`, `rules`, `routing` | Read `.praxloop.json` (or use a token), apply optional natural-language or structured adjustments (including `new_cycle`) via `control_project`, and resume where you left off. |
| `praxloop_audit` | `goal`*, `repo_summary` | Review an existing repository for missing requirements, bugs, runtime checks, and visual review. |
| `praxloop_worker` | `task_code`, `worker_name` | Claim and run one disjoint `coding` milestone task or read-only specialist/review task (`__PLAN_REVIEW__`, `__VISUAL_REVIEW__`, `__LOOP_IMPROVEMENT__`) as a child CLI worker, then report via `submit_task_result`. |

---

## Resource Templates (5) & Static MCP App Resource (1)

| URI Template | Contents |
| :--- | :--- |
| `praxloop://project/{token}/state` | Current phase, active milestone, setup status, `improvement_cycle`, `infinite_loop`, `visual_review_status`, `is_private`, `active_rule_packs`, `stuck_detected`, `pending_owner_notes`, `latest_git_checkpoint`, worker/task counts, review states, and project snapshot (never exposes webhook config) |
| `praxloop://project/{token}/docs` | Saved planning and prep documents (`PRD`, `TRD`, `ARCHITECTURE`, `GDD`, `MILESTONE_PLAN`, `LIVE_TEST_PLAN`, `EXISTING_AUDIT`, `SKILLS_PLAN`, `RESEARCH_BRIEF`) |
| `praxloop://project/{token}/bugs` | Open and resolved bug records |
| `praxloop://project/{token}/traceability` | Milestones, requirements, and verification status |
| `praxloop://project/{token}/tasks` | Registered workers, task board entries, owned file scopes, lease expiry timestamps, and `plan_review` / `visual_review` / `loop_improvement` states |
| `ui://praxloop/tracker.html` | Self-contained dark matte MCP App progress card (`mimeType: "text/html;profile=mcp-app"`), attached via `_meta.ui.resourceUri` and `_meta["ui/resourceUri"]` to `start_project`, `get_next_step`, `get_project_report`, and `submit_milestone_build`. Renders read-only progress from `structuredContent.tracker` without ever exposing `project_token`. |

---

## Setup Interview and Local Preferences (`AWAITING_USER_SETUP`)

On a new project's initial `start_project` call (never on resume, bug fixes, or reopen), Praxloop asks 7 core questions one at a time, plus up to 4 conditional follow-up steps:

1. `github_skills` (`none`, `installed_only`, `github_and_installed`)
2. `deep_research` (`none`, `standard`, `deep`)
3. `multi_cli` (enable or disable local multi-CLI orchestration)
4. `require_reasoning` (require structured `reasoning` on key submissions)
5. `user_rules` (load `.praxloop-rules.md` / `.praxloop-rules.json` or inline rules)
6. *(Conditional `input_mode: "free_text"`)* `user_rules_input`: asked in plain text whenever `user_rules` is answered `allow` or `always_allow` interactively. Displays existing rules numbered to add, remove by 1-based index (`remove_rule_indices`), select from the 7 starter rule packs (`rule_packs`: `game-open-world`, `game-tactical-coop`, `game-polish`, `clean-ui`, `app-ui-2026`, `security-hardened`, `bot-safety`), `keep as is`, or enter `none`.
7. `checkpoints` (`none`, `uat`, `blueprint_and_uat`)
8. *(Conditional when `multi_cli` is enabled)* `cli_role_mapping`: detect installed CLIs, submit `detected_clis` / `enabled_clis`, map roles, and confirm `cli_auto_approve` (defaults to `false`). If 0 CLIs are detected, setup falls back cleanly to single-agent mode.
9. *(Conditional `input_mode: "free_text"` when `multi_cli` is allowed with 2 or more enabled CLIs)* `cli_role_assignment`: asked in plain text listing detected CLIs and all 6 roles labeled with permissions (`coding` as Programmer/write-enabled vs read-only roles) plus `cli_auto_approve` confirmation.
10. *(Conditional when `multi_cli` is enabled, `cli_role_mapping` was not denied, and 2 or more CLIs are enabled)* `plan_review`: cross-CLI blueprint review (max 3 rounds).
11. *(Always last)* `infinite_loop`: defaults strictly to `false` and includes the disclaimer: *Enabling Infinite Loop allows the agent to continuously improve and iterate on the project without automatically stopping. The process will continue until manually interrupted by the user and may consume a significant number of tokens and resources. Note: Praxloop will never stop the loop on its own, but your host app (such as Claude, Cursor, or Codex) may still pause if you hit your plan's rate limit or a chat's context limit; resuming or saying "continue" will pick up right where it left off.*

Choice questions offer 4 options: `Deny` (`deny`), `Allow` (`allow`), `Always allow` (`always_allow`), and `Always deny` (`always_deny`). Choosing `Always allow` or `Always deny` returns a local `prefs_write_instruction` (`merge_patch`) saved in `~/.praxloop-prefs.json` (including saved `detected_clis`, `enabled_clis`, role mappings, and model routing when persisted). Plain-text follow-up confirmations (`user_rules_input`, `cli_role_assignment`) omit the 4-button widget and never write separate decision keys to `~/.praxloop-prefs.json`. No login is required, and zero preference files are stored remotely.

---

## Mid-Loop Controls (`control_project`)

| Action | Behavior |
| :--- | :--- |
| `pause` / `continue` | Pause or resume the project (optional `reason` on `pause`). When `infinite_loop` is active, MCP `pause` requires `user_explicitly_requested: true` and `user_message_quote` (`2..500` chars); signed-in owner dashboard `Pause` works directly. |
| `skip` | Skip one or more of the 9 optional features only: `skills`, `research`, `prep`, `plan_review`, `visual_review`, `infinite_loop`, `uat`, `multi_cli`, `reasoning`. Skipping `infinite_loop` over MCP while active requires `user_explicitly_requested: true` and `user_message_quote`; signed-in owner dashboard `Stop Infinite Loop` works directly. Requests to skip live verification, bug-fix loops, or final audit are rejected with `GATE_REJECTED`. |
| `use` | Configure allowlisted CLIs (`detected_clis`, `enabled_clis`, `cli_role_mapping`, optional explicit `cli_auto_approve`) and enable `plan_review`, `visual_review`, `infinite_loop`, `reasoning`, `skills`, `research`, or `prep` via `features` (when not `chat_only` or GUI-only). Adding or swapping a CLI resets `cli_auto_approve` to `false` unless `cli_auto_approve: true` is passed in the same call. |
| `new_cycle` | Start Cycle `N+1` on a completed, UAT-waiting, or paused project with zero open bugs while keeping the exact same `project_token`, `view_id`, and `.praxloop.json`. Supports optional `goal_update`, `reason`, `rescan` (`true` enters `PHASE_0_DISCOVERY`; default enters `PHASE_1_BLUEPRINT`), and optional `rollback_to_sha` / `rollback_to_tag` to queue a safe stash-first rollback checklist, while preserving prior `PASSED` milestones and `LIVE_VERIFIED` requirements. |
| `update_rules` | Merge `user_rules` / `rules` and optional `rule_packs` (or replace existing rules when `replace_rules: true`). |
| `update_routing` | Update `model_routing` by agent role (`research`, `docs`, `architecture`, `coding`, `ui_design`, `qa_audit`). |
| `set_checkpoints` | Set `checkpoints_mode` to `none`, `uat`, or `blueprint_and_uat`. |
| `reset_task_lease` | Release a `CLAIMED` task by `task_code` (clears `preferred_cli` for fallback on milestone tasks, or marks the reviewer skipped during `PHASE_1B_PLAN_REVIEW`, `PHASE_2B_VISUAL_REVIEW`, or `PHASE_4_LOOP_IMPROVEMENT`). |
| `reset_setup` | Re-open the 1-by-1 `AWAITING_USER_SETUP` interview on an existing project while keeping the exact same `project_token`, `view_id`, `.praxloop.json`, milestones, requirements, bugs, docs, and tasks (with existing rules kept visible in step 5b). Requires `user_explicitly_requested: true` and `user_message_quote` (`2..500` chars) over MCP so agents never trigger it on their own (signed-in owner `Reset Setup` dashboard button acts directly). Pass optional `rerun_prep: true` to run `PHASE_0B_PREP` once before returning to your saved phase. |
| `report_cooldown` | Record an active runner quota cooldown or multi-CLI failover (`cooldown_agent`, `cooldown_reset_at`, `cooldown_reason`, `failover_agent`) without mutating `phase`, `mode`, or `paused`. Allowed in any phase (including `AWAITING_USER_SETUP`), updates `/p/:viewId` live, dispatches a silent Discord/Slack card, and persists across passive `get_project_report` / `claim_next_task(action="list")` polling. |
| `clear_cooldown` | Clear `runner_cooldown` idempotently. Normal non-polling MCP tool calls (`get_next_step`, `submit_*`, `approve_*`, `report_bug`, `request_credentials`, `confirm_credentials_ready`, `assign_tasks`, `claim_next_task` claim/heartbeat/release, and other `control_project` actions) also auto-clear active cooldown state automatically on resume. |

---

## User Rules and Structured Reasoning

- **User rules:** Supply rules inline (`start_project`, `submit_setup`, or `control_project`) or via `.praxloop-rules.md` / `.praxloop-rules.json` (sent as `repo_rules_content` in `submit_discovery`). Limits: max `30` rules, max `200` characters per rule, max `8,192` bytes serialized, and max `32,768` raw bytes for a repository rules file.
- **Severity and kinds:** Rules default to `severity: "must"` (blocking) or may be marked `"should"` (advisory). Objective checks cover `forbidden_terms`, `required_files` (checked on `submit_final_audit`; safe workspace-relative paths only), and `no_em_dashes` (blocks Unicode em/en dashes in UI copy, docs, and JSX/HTML text). Subjective `must` rules require a `rule_compliance` checklist (`{ rule_id, status, evidence }`, where `status` is `met`, `not_met`, or `not_applicable` with `evidence` of at least 10 characters) on `submit_milestone_build` and `submit_final_audit`. Repository rules files ignore control fields like `cli_auto_approve` and never bypass core verification gates.
- **Structured reasoning (`reasoning`):** Object with `why_this_approach` (at least 20 non-whitespace characters; generic filler is rejected), optional `alternatives_considered` (string array), and optional `tradeoffs` (string), capped at `2,048` bytes serialized. When `require_reasoning` is enabled, it is checked on `submit_milestone_build`, `submit_bug_fix`, `submit_final_audit`, and `submit_task_result` (when `status: "DONE"`).

---

## Preparation Phase (`PHASE_0B_PREP`)

When skills or research are enabled, `PHASE_0B_PREP` runs strictly on your machine via `submit_prep`:

1. **2-step GitHub skills lookup:** Call `submit_prep` with `action: "propose_skills"` and local plus GitHub `skill_candidates` (up to 60). Praxloop scores candidates and selects up to **20**. Plain Markdown skills (and already-installed local skills) install locally without extra prompts; when `infinite_loop` is off, remote skills with executable install scripts set `requires_user_confirmation: true` and pause for confirmation, whereas when `infinite_loop` is active all selected skills auto-install cleanly with zero confirmation pauses. When `github_skills` is allowed (`github_and_installed` mode), `action: "complete_prep"` requires **15 to 20** skills (local `.md` + installed GitHub skills), unless `tiny_project_exception: true` with `tiny_project_reason` (>= 20 chars) or `skills_unavailable: true` with `skills_unavailable_reason` is supplied.
2. **Host-browser deep research:** Gather public `https://` sources (`article`, `docs`, `reddit`), `key_takeaways`, `pitfalls`, and `design_impact` (at least 10 characters) using your agent's local web tool:
   - `web_access_status: "full"`: at least 3 unique sources (`standard`) or 5 (`deep`), including at least 1 `reddit` source on `reddit.com`.
   - `web_access_status: "no_reddit"`: at least 2 unique sources (`standard`) or 4 (`deep`); `research_reddit` is silently logged under `Skipped Steps`.
   - `web_access_status: "none"`: deep research is silently skipped and logged under `Skipped Steps`.

---

## Cross-CLI Plan Review (`PHASE_1B_PLAN_REVIEW`)

When `plan_review` is enabled and 2 or more allowlisted CLIs are enabled (and the client is not GUI-only or `chat_only`), validated blueprints enter `PHASE_1B_PLAN_REVIEW` for up to **3 rounds** across up to **2** other CLIs distinct from the lead CLI (`CLI 1 -> CLI 2 -> CLI 3 if available -> back to CLI 1`).

- Reviewers run strictly read-only against `praxloop://project/{token}/docs` and submit `touched_files: []` with `review_verdict` (`approved` or `changes_requested`) and `review_issues`.
- If all responding reviewers approve, plan review exits early and advances.
- If any reviewer requests changes before round 3 finishes, the project returns to `PHASE_1_BLUEPRINT` for revision and resubmission.
- At round 3, plan review performs a hard stop and advances with any remaining notes preserved.
- If a reviewer reports `BLOCKED`, its lease expires, or `control_project` runs `reset_task_lease`, that reviewer is skipped automatically and the flow continues.
- When fewer than 2 CLIs are enabled, plan review is skipped silently.

---

## Subagent Plans and Multi-CLI Task Board

Every supported phase includes `mandatory_directive.delegation_plan` with `execution_mode` (`parallel_subagents`, `sequential_roles`, or `multi_cli_workers`) and disjoint `owned_files_guidance` across roles (`research`, `docs`, `architecture`, `coding`, `ui_design`, `qa_audit`). On complex or multi-milestone projects for subagent-capable clients, `delegation_plan` scales to **10 to 20 parallel subagents** with strictly disjoint `owned_files` across parallel waves. When multi-CLI (`2+` CLIs) is enabled, Praxloop always includes the host CLI in `enabled_clis`, auto-generates role-scoped milestone tasks for every configured secondary CLI, and verifies secondary CLI completion (`DONE`) or explicit fallback/unavailability handling before cycle sign-off (`submit_final_audit`).

### Allowlisted CLIs (6) & Role-Based Permissions

GUI-only clients (`claude_desktop`, `chatgpt`) are skipped silently for multi-CLI execution; `windsurf` pairs with any of the 6 allowlisted local CLIs (`claude`, `codex`, `cursor-agent`, `agy`, `gemini`, `opencode`) for worker and supervisor failover runs. Flags are always placed before `-p` so no CLI parses a flag as the prompt argument.

Permissions follow the **role** assigned to the task:
- **Host CLI (lead agent):** Always keeps full permission.
- **Child CLI on `coding` (Programmer):** The only child-CLI role allowed to edit files, scoped to host-assigned `owned_files` (`cli_auto_approve` flags apply only when explicitly opted in).
- **Child CLI on any other role (`research`, `docs`, `architecture`, `ui_design`, `qa_audit`) or any review mode (`plan_review`, `visual_review`, `loop_improvement`):** Strictly read-only (`touched_files: []` enforced server-side, `allow_out_of_scope: true` rejected, `cli_auto_approve` suppressed). Codex uses `--sandbox read-only` on all non-`coding` tasks except during live `PHASE_2B_VISUAL_REVIEW` execution so it can launch a local browser or executable without modifying code files.

| CLI | Detection (POSIX / PowerShell / CMD) | Command Prefix | Opt-In `cli_auto_approve` Flags (`coding` only) | Model Flag | Read-Only Roles & Reviews |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `claude` | `command -v claude` / `Get-Command claude -ErrorAction SilentlyContinue` / `where.exe claude` | `claude -p` | `--dangerously-skip-permissions` | `--model` | Auto-approve suppressed |
| `codex` | `command -v codex` / `Get-Command codex -ErrorAction SilentlyContinue` / `where.exe codex` | `codex exec --sandbox workspace-write` | `--full-auto --sandbox workspace-write` | `--model` | `--sandbox read-only` (except live `visual_review`; auto-approve suppressed) |
| `cursor-agent` | `command -v cursor-agent` / `Get-Command cursor-agent -ErrorAction SilentlyContinue` / `where.exe cursor-agent` | `cursor-agent -p` | `--force --approve-mcps --trust` | `--model` | Auto-approve suppressed |
| `agy` | `command -v agy` / `Get-Command agy -ErrorAction SilentlyContinue` / `where.exe agy` | `agy -p` | `--dangerously-skip-permissions` | Not emitted | Auto-approve suppressed |
| `gemini` | `command -v gemini` / `Get-Command gemini -ErrorAction SilentlyContinue` / `where.exe gemini` | `gemini -p` | `--yolo` | `--model` | Auto-approve suppressed |
| `opencode` | `command -v opencode` / `Get-Command opencode -ErrorAction SilentlyContinue` / `where.exe opencode` | `opencode run` | Not emitted | `--model` | Auto-approve suppressed |

### Safety and Lease Behavior

- **Explicit `cli_auto_approve`:** Off (`false`) by default. Can only be enabled during `cli_role_mapping`, `cli_role_assignment`, or `control_project` (`action: "use"`). Resets to `false` if a new CLI is added inline or via `control_project` without passing `cli_auto_approve: true`. Never emitted during read-only roles or review phases.
- **Atomic expiring leases:** Default lease TTL is **15 minutes** (`900,000` ms), configurable via `lease_ttl_ms` between 1 and 60 minutes (`60,000` to `3,600,000` ms). Workers extend leases with `claim_next_task` (`action: "heartbeat"`), release early with `action: "release"`, or report `status: "BLOCKED"` (`fallback_to_lead: true` on milestone tasks). Expired leases are reaped automatically, and leads can call `control_project` (`action: "reset_task_lease"`).
- **Project caps & pruning:** Up to `50` registered workers, `300` tasks, and `200` bugs per project. During Infinite Loop or Cycle 2+, Praxloop automatically prunes oldest `DONE` and `BLOCKED` tasks (keeping headroom below the `300`-task ceiling) and oldest `CLOSED` bugs (keeping up to `160`), scopes Cycle 2+ `submit_final_audit` `req_checks` cleanly, and keeps internal histories bounded so continuous loops run past `1,000+` cycles without stalling.

---

## Visual Review (`PHASE_2B_VISUAL_REVIEW`) & Loop Improvements (`PHASE_4_LOOP_IMPROVEMENT`)

- **Real-Time Visual Review:** Runs right before `PHASE_3_FINAL_AUDIT` on `v2` visual and bot packs (`game_2d`, `game_3d`, `web_saas`, `mobile_desktop`, `bot_automation`). Local burst screenshots stay in `.praxloop/visual-review/round-N/` (or `.praxloop/loop-evidences/cycle-N/visual-round-R/` in Cycle 2+), optional user reference files live locally under `.praxloop/references/` (up to 25 image, video, or document files passed via `reference_files`, never uploaded), and up to 3 rounds run with optional read-only reviewer CLIs (`__VISUAL_REVIEW__`). Non-displayless reviews require `{ path, size_bytes, sha256 }` objects in `inspected_files` (`>= 2` distinct `sha256` hashes for `>= 3` frames), positive `pixel_diff_percent` or `changed_pixels_count` when `pixel_diff_verified` is `true`, and `previous_round_comparison` on Round 2+. Displayless cloud sandboxes submit `runtime_kind: "unverified_no_display"` with an explicit `unverified_reason` (>= 20 chars) and advance with a warning instead of falsifying approval.
- **Loop Improvements (Infinite Loop):** When `infinite_loop` is enabled, passing `PHASE_3_FINAL_AUDIT` enters `PHASE_4_LOOP_IMPROVEMENT` instead of user acceptance or completion. `submit_loop_improvement` validates 1 to 10 in-scope items (deepening existing visual craft, UI/UX, animations, performance, reliability, edge cases, and tests first; adding new mechanics only when genuinely needed; rejecting bloat and unrequested paid APIs), dispatches optional read-only reviewer CLIs (`__LOOP_IMPROVEMENT__`), appends Cycle `N` milestones (`C{N}-M1`, `C{N}-REQ-001+`), and rejects base64 `screenshots` in favor of safe workspace-relative `local_evidence_paths` under `.praxloop/loop-evidences/`. When `infinite_loop` is active, agents must never self-pause, skip `infinite_loop`, post a build recap, or tell the user to "say continue for cycle N"; `control_project` enforces `user_explicitly_requested: true` + `user_message_quote` over MCP (`SELF_PAUSE_FORBIDDEN`), while the owner dashboard's `Pause` and `Stop Infinite Loop` buttons act directly.

---

## v1.3.0 - v1.9.0 Reliability, Cooldown Supervision, Owner Controls & Security

- **Quota-Resilient Local Supervisor (`npx praxloop run`), Live Handshake, GUI-to-CLI Resume & Morning / Exit Summary (`cli/` `0.7.0`):** `npx praxloop init` supports `vscode` alongside `claude-code`, `claude-desktop`, `cursor`, `antigravity`, `codex`, `gemini`, `opencode`, and `windsurf`, verifies a live `POST https://praxloop.pro/mcp` handshake (`22` tools ready), and prints a 1-line starter prompt. `npx praxloop run` sends `User-Agent: praxloop-cli/0.7.0`, includes the host/primary CLI alongside `--agents` in `enabled_clis`, promotes GUI-only / `chat_only` projects cleanly to `local_coding_agent` on resume, requires explicit local opt-in (`--auto-approve`, `PRAXLOOP_AUTO_APPROVE=1`, or TTY confirmation) for skip-permission flags, injects temporary `PATH` wrapper shims blocking unattended `git push`, `gh`, `npm publish`, and `cargo publish` across all 6 CLIs (`claude`, `codex`, `cursor-agent`, `agy`, `gemini`, `opencode`), prefers MCP-configured failover targets, parses 4 reset timestamp formats (+ 60-second safety buffer), sleeps with OS wake-lock (`--keep-awake`) and 60-second server polling, recovers from context-window/turn-cap exits, guards against 3 consecutive crashes, and prints a clean Morning / Exit Summary across every exit path (never printing `project_token`). Cooldown and failover state updates live on `/p/:viewId` via `control_project` (`report_cooldown` / `clear_cooldown`) or token-authenticated `POST /api/runner/status`, dispatches silent Discord/Slack cards without `@user` pings, and clears automatically when normal MCP activity resumes or on supervisor exit. Inspect live server settings anytime with `npx praxloop status --live`.
- **Security & Trust Center (`v1.5.0 - v1.7.0`):** Factual disclosures on zero remote filesystem access, keyless `AWAITING_CREDENTIALS` handling, SHA-256 token hashing, private-by-default claimed links, token rotation, cascade delete, SSL Labs and SecurityHeaders.com verification links, Researcher Safe Harbor, and responsible disclosure (`support@praxloop.pro`) are published at `https://praxloop.pro/security` (`/.well-known/security.txt`).

- **Git Checkpoints & Safe Rollback:** Pass `git_commit_sha` and `git_tag` on accepted `submit_milestone_build`, `submit_live_verification`, `submit_final_audit`, and `submit_loop_improvement` calls (up to 50 checkpoints stored). Pass `rollback_to_sha` or `rollback_to_tag` to `control_project` (`action: "new_cycle"`) to emit a safe, stash-first rollback checklist before planning the next cycle.
- **Stuck-Loop Detection (`strategy_reset`):** Triggers automatically on 3 consecutive identical error signatures, 3 repeated failures on the same `touched_files`, or 4-run `A -> B -> A -> B` oscillation, emits `STUCK_LOOP_DETECTED`, optionally dispatches a read-only diagnosis task, and blocks the next build or bug fix until a concrete `strategy_reset` (>= 40 characters comparing two different root causes) is provided.
- **Owner Controls, Current Project Settings, Token Rotation & Export:** Claimed projects default to `is_private: true` (non-owners receive a generic `404` on `/p/:viewId`, `POST /p`, live update streams, media, and exports). Signed-in owners see a **Current Project Settings** panel and expanded **Owner Controls** on `/p/:viewId` (`Start/Stop Infinite Loop`, `Pause`, `Resume`, `Approve`, `Start New Cycle`, direct `Reset Setup`, `Visual Review` toggle, `Checkpoints Mode` selector, interactive toggles for the 7 starter rule packs, `Private link` toggle, one-click `Rotate Project Token` generating a fresh `pxl_...` token while keeping the exact same `view_id` and full project history, `Queue note for agent` with per-note `Cancel`, and `Export .md`), or permanently delete projects with typed confirmation on `/dashboard`.
- **Single-File `.praxloop.json` Hygiene & `.praxloop/references/`:** Project setup, discovery, and `npx praxloop init` keep `.praxloop.json` as the sole active config in the root directory, delete unrelated `.praxloop*.json` variants, archive `.praxloop-old*.json` files into `.praxloop/confighistory/` (preserving `.praxloop-rules.md`/`.json`), and create `.praxloop/references/` automatically if absent.
- **Optional Discord & Slack Webhooks:** Configure an encrypted Discord or Slack webhook per project on `/dashboard` with an optional single `mention_user_id`. Only waiting or stuck events (`AWAITING_CREDENTIALS`, `AWAITING_BLUEPRINT_APPROVAL`, `AWAITING_USER_ACCEPTANCE`, `STUCK_LOOP_DETECTED`) ping that single user; all other status updates send silent embed cards.
- **24-Hour Empty Step-1 Cleanup:** Unclaimed anonymous projects left in `AWAITING_USER_SETUP` with `0` milestones are purged after 24 hours of inactivity, while active anonymous projects with milestones retain the 30-day inactivity window.
