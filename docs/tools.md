# MCP Reference

Praxloop exposes **20 tools**, **4 prompts**, and **5 read-only resource templates** at `https://praxloop.pro/mcp` (MCP server `v1.1.0`).

The endpoint uses stateless Streamable HTTP over `POST /mcp` (`Content-Type: application/json`, max 1 MB request body, max 10 JSON-RPC requests per batch). `GET`, `DELETE`, and `HEAD` requests to `/mcp` return `405` with `Allow: POST`. Every tool declares a `title`, MCP `annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`), parameter descriptions, and an `outputSchema`.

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

### Automatic Recovery

If your client calls a tool out of order or leaves out a required field, Praxloop does not crash the session. It returns a clear recovery hint with the exact next tool and fields needed to get back on track.

### MCP Tool Annotations

All 20 tools set `destructiveHint: false` and `openWorldHint: false`, and declare a compact `outputSchema` matching the 14 top-level fields of `LoopEnvelope` (`project_token`, `live_dashboard_url`, `phase`, `loop_status`, `completion_percent`, `next_required_tool`, `stop_forbidden_reason`, `mandatory_directive`, `state_snapshot`, `accepted`, `recovery`, `gate_violations`, `pending_credentials`, `data`):

| Group | `readOnlyHint` | `idempotentHint` | Tools |
| :--- | :--- | :--- | :--- |
| Read-only (2) | `true` | `true` | `get_next_step`, `get_project_report` |
| Idempotent write (6) | `false` | `true` | `submit_setup`, `control_project`, `approve_blueprint`, `approve_final_delivery`, `request_credentials`, `confirm_credentials_ready` |
| Non-idempotent write (12) | `false` | `false` | `start_project`, `submit_discovery`, `submit_blueprint`, `submit_prep`, `submit_milestone_build`, `submit_live_verification`, `report_bug`, `submit_bug_fix`, `submit_final_audit`, `assign_tasks`, `claim_next_task`, `submit_task_result` |

---

## Tools (20)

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
  - `client_name` (optional): `claude_code` | `claude_desktop` | `cursor` | `antigravity` | `chatgpt` | `other`
  - `skip_setup_questions` (optional): Set `true` to skip `AWAITING_USER_SETUP` and start in `PHASE_0_DISCOVERY` (stays on legacy `v1` workflow unless `setup.plan_review` is `true`)
  - `saved_preferences` (optional): Contents loaded locally from `~/.praxloop-prefs.json` (only `always_allow` / `always_deny` decisions are pre-applied)
  - `setup` (optional): Inline setup overrides (answers, modes, `detected_clis`, `enabled_clis`, `cli_role_mapping`, `cli_auto_approve`, `plan_review`, `rules`)
  - `user_rules` (optional): Inline custom project rules (max 30 rules, 200 chars each)
  - `model_routing` (optional): Preferred model identifier per agent role

### 2. `submit_setup`
Records an answer to the active 1-by-1 setup question (or a batch `answers` array) during `AWAITING_USER_SETUP`, returning `prefs_write_instruction` for `~/.praxloop-prefs.json` whenever `always_allow` or `always_deny` is chosen.

- **Inputs:** `project_token`*, `question_id` (`github_skills` | `deep_research` | `multi_cli` | `require_reasoning` | `user_rules` | `checkpoints` | `cli_role_mapping` | `plan_review`), `decision` (`allow` | `always_allow` | `deny` | `always_deny`), `skills_mode` (`none` | `installed_only` | `github_and_installed`), `research_depth` (`none` | `standard` | `deep`), `checkpoints_mode` (`none` | `uat` | `blueprint_and_uat`), `rules`, `load_repo_rules`, `detected_clis`, `enabled_clis`, `cli_role_mapping`, `role_mapping`, `model_routing`, `cli_auto_approve`, `answers`

### 3. `control_project`
Updates an active project mid-loop. Core verification steps (live verification, bug-fix loops, and final audit) cannot be skipped.

- **Inputs:** `project_token`*, `action`* (`continue` | `pause` | `skip` | `use` | `update_rules` | `update_routing` | `set_checkpoints` | `reset_task_lease`), `features`, `reason`, `detected_clis`, `enabled_clis`, `cli_role_mapping`, `cli_auto_approve`, `user_rules`, `rules`, `replace_rules`, `model_routing`, `checkpoints_mode` (`none` | `uat` | `blueprint_and_uat`), `task_code`

### 4. `submit_discovery`
Records what already exists in your workspace. If complete specs already exist, Praxloop jumps straight into building; otherwise it moves to preparation (if enabled) or planning.

- **Inputs:** `project_token`*, `workspace_scanned`*, `existing_docs`, `proposed_requirements`, `proposed_milestones`, `notes`, `repo_rules_content` (raw text of `.praxloop-rules.md` or `.praxloop-rules.json`, max 32 KB)

### 5. `submit_prep`
Runs the 2-step local skills selection and host-browser deep research step during `PHASE_0B_PREP`, saving `SKILLS_PLAN` and `RESEARCH_BRIEF` (each capped at 16 KB) and logging unavailable steps under `Skipped Steps`.

- **Inputs:** `project_token`*, `action`* (`propose_skills` | `complete_prep`), `skill_candidates`, `installed_skills`, `skipped_skills`, `skills_unavailable`, `skills_unavailable_reason`, `web_access_status` (`full` | `no_reddit` | `none`), `sources`, `key_takeaways`, `pitfalls`, `design_impact`

### 6. `submit_blueprint`
Saves the project's planning documents, numbered requirements (`REQ-001`, ...), and milestone plan. When `plan_review` is enabled with 2 or more CLIs, transitions into `PHASE_1B_PLAN_REVIEW`.

- **Inputs:** `project_token`*, `documents`*, `requirements`*, `milestones`*

### 7. `approve_blueprint`
Approves the saved plan when running with `mode: "approve_blueprint"` or `checkpoints_mode: "blueprint_and_uat"`. Passing `approved: false` returns the project to `PHASE_1_BLUEPRINT` with optional revision `notes`.

- **Inputs:** `project_token`*, `approved`* (`true` or `false`), `notes`

### 8. `get_next_step`
Read-only resume call. Returns the current phase, active milestone, open bugs, and next action.

- **Inputs:** `project_token`*

### 9. `submit_milestone_build`
Verifies that the active milestone covers all of its requirements, compiles, passes type checks and tests, and has no unfinished stubs or skipped tests. On `v2` `local_coding_agent` and `cloud_sandbox` builds, `build_output` and `tests_output` are required (at least 5 characters each).

- **Inputs:** `project_token`*, `milestone_code`*, `summary`*, `touched_files`*, `implemented_reqs`*, `build_passed`*, `typecheck_passed`*, `tests_passed`*, `build_output`, `tests_output`, `code_snippets`, `ui_copy`, `doc_texts`, `reasoning`, `rule_compliance`

### 10. `submit_live_verification`
Records real runtime test proof for the active milestone (or re-tests a bug fix). Failures automatically open a tracked bug; passes advance to the next milestone. Accepts up to 2 optional compressed screenshots (`screenshots`, each `{ label, data_url }` in PNG, JPEG, or WebP format, max 120 KB, 12 max per project) displayed on the live progress page. On `v2` projects, validates per-requirement `req_checks`, and requires at least 1 screenshot or `screenshot_unavailable_reason` (at least 10 characters) on non-`chat_only` visual packs until the 12-screenshot cap is reached.

- **Inputs:** `project_token`*, `milestone_code`*, `bug_code`, `screenshots`, `screenshot_unavailable_reason`, `commands_run`, `boot_logs`, `actions_executed`, `runtime_errors_count`, `console_errors_count`, `unhandled_rejections_count`, `unexpected_http_errors_count`, `domain_proof`, `chat_verification`, `milestone_regression_verified`, `req_checks`

### 11. `report_bug`
Logs a new bug during building, testing, or final audit, or reopens a finished (`PRODUCTION_COMPLETE`) project on the same progress URL for UI, graphics, or behavior changes. Accepts up to 2 optional compressed screenshots (PNG, JPEG, or WebP, max 120 KB, 4 max per bug, 12 max per project).

- **Inputs:** `project_token`*, `milestone_code`*, `severity`* (`P0` to `P3`), `title`*, `repro_steps`*, `expected_behavior`*, `actual_behavior`*, `screenshots`

### 12. `submit_bug_fix`
Records a fix for an open bug and moves it to live re-verification (bugs only close after re-verification passes). Repeated failed fixes require a concrete `root_cause_proof` explanation (at least 30 characters). Accepts up to 2 optional compressed screenshots (PNG, JPEG, or WebP, max 120 KB, 4 max per bug, 12 max per project).

- **Inputs:** `project_token`*, `bug_code`*, `fix_summary`*, `changed_files`*, `root_cause_proof`, `regression_test_output`, `code_snippets`, `screenshots`, `reasoning`, `rule_compliance`

### 13. `request_credentials`
Parks a milestone that needs external environment variables (such as API keys or bot tokens). Praxloop finishes all other milestones first before pausing for your keys.

- **Inputs:** `project_token`*, `milestone_code`*, `credentials`* (list of `{ env_var, description, setup_instructions }`)

### 14. `confirm_credentials_ready`
Resumes a parked milestone once you have configured the requested environment variables locally.

- **Inputs:** `project_token`*, `configured_env_vars`*, `notes`

### 15. `submit_final_audit`
Runs end-to-end checks across security, performance, error handling, and full-app runtime testing before marking the project complete (or entering `AWAITING_USER_ACCEPTANCE` when UAT checkpoints are enabled). On `v2` projects, requires written `security_evidence`, `performance_evidence`, and `error_handling_evidence` (at least 15 characters each), per-requirement `req_checks` in `e2e_live_verification`, and at least 1 screenshot or `screenshot_unavailable_reason` (at least 10 characters) on non-`chat_only` visual packs until the 12-screenshot cap is reached.

- **Inputs:** `project_token`*, `summary`*, `security_checked`*, `performance_checked`*, `error_handling_checked`*, `e2e_live_verification`*, `code_snippets`, `ui_copy`, `screenshots`, `screenshot_unavailable_reason`, `security_evidence`, `performance_evidence`, `error_handling_evidence`, `reasoning`, `rule_compliance`

### 16. `approve_final_delivery`
Records final user acceptance sign-off during `AWAITING_USER_ACCEPTANCE`. `approved: true` moves the project to `PRODUCTION_COMPLETE`; `approved: false` requires non-empty `changes_requested` and reopens the bug-fix loop.

- **Inputs:** `project_token`*, `approved`* (`true` or `false`), `notes`, `changes_requested`, `milestone_code`

### 17. `assign_tasks`
Creates or replaces disjoint milestone tasks on the multi-CLI task board (allowed during `PHASE_2_MILESTONE_BUILD`, `LIVE_ACTION_VERIFICATION`, `BUG_FIX_LOOP`, and `PHASE_3_FINAL_AUDIT`).

- **Inputs:** `project_token`*, `milestone_code`*, `tasks`*

### 18. `claim_next_task`
Registers a worker and performs `claim`, `heartbeat`, `release`, or `list` on the task board with atomic expiring leases (default 15 minutes; `lease_ttl_ms` clamped to 60,000-3,600,000 ms).

- **Inputs:** `project_token`*, `action`* (`claim` | `heartbeat` | `release` | `list`), `worker_name`*, `client_name`, `cli_binary` (`claude` | `codex` | `cursor-agent` | `agy` | `gemini`), `model_name`, `roles`, `milestone_code`, `task_code`, `allow_any_cli`, `lease_ttl_ms`

### 19. `submit_task_result`
Completes (`DONE`) or marks blocked (`BLOCKED`) a claimed task. Milestone tasks validate `touched_files` against `owned_files` (unless `allow_out_of_scope: true`) and optionally fall back to the lead (`fallback_to_lead: true`). Read-only `PHASE_1B_PLAN_REVIEW` tasks require `touched_files: []`, `review_verdict` (`approved` | `changes_requested`), and at least 1 non-empty `review_issues` entry when requesting changes.

- **Inputs:** `project_token`*, `task_code`*, `worker_name`*, `status`* (`DONE` | `BLOCKED`), `result_summary`*, `touched_files`*, `reasoning`, `allow_out_of_scope`, `fallback_to_lead`, `review_verdict`, `review_issues`

### 20. `get_project_report`
Read-only summary of all milestones, requirements, bugs, and your live progress page URL.

- **Inputs:** `project_token`*

---

## Prompts (4)

| Prompt | Arguments | Purpose |
| :--- | :--- | :--- |
| `praxloop_build` | `goal`*, `domain_pack`, `client_environment` | Start a new end-to-end build from setup and plan to working software. |
| `praxloop_resume` | `project_token`, `instructions`, `use`, `skip`, `rules`, `routing` | Read `.praxloop.json` (or use a token), apply optional natural-language or structured adjustments via `control_project`, and resume where you left off. |
| `praxloop_audit` | `goal`*, `repo_summary` | Review an existing repository for missing requirements, bugs, and runtime checks. |
| `praxloop_worker` | `task_code`, `worker_name` | Claim and run one disjoint milestone task (or read-only `__PLAN_REVIEW__` task) as a child CLI worker, then report via `submit_task_result`. |

---

## Resource Templates (5)

| URI Template | Contents |
| :--- | :--- |
| `praxloop://project/{token}/state` | Current phase, active milestone, setup status, worker/task counts, plan review state, and project snapshot |
| `praxloop://project/{token}/docs` | Saved planning and prep documents (`PRD`, `TRD`, `ARCHITECTURE`, `GDD`, `MILESTONE_PLAN`, `LIVE_TEST_PLAN`, `EXISTING_AUDIT`, `SKILLS_PLAN`, `RESEARCH_BRIEF`) |
| `praxloop://project/{token}/bugs` | Open and resolved bug records |
| `praxloop://project/{token}/traceability` | Milestones, requirements, and verification status |
| `praxloop://project/{token}/tasks` | Registered workers, task board entries, owned file scopes, lease expiry timestamps, and plan review state |

---

## Setup Interview and Local Preferences (`AWAITING_USER_SETUP`)

On a new project's initial `start_project` call (never on resume, bug fixes, or reopen), Praxloop asks 6 core optional questions one at a time:

1. `github_skills` (`none`, `installed_only`, `github_and_installed`)
2. `deep_research` (`none`, `standard`, `deep`)
3. `multi_cli` (enable or disable local multi-CLI orchestration)
4. `require_reasoning` (require structured `reasoning` on key submissions)
5. `user_rules` (load `.praxloop-rules.md` / `.praxloop-rules.json` or inline rules)
6. `checkpoints` (`none`, `uat`, `blueprint_and_uat`)

Two conditional steps appear when `multi_cli` is enabled:

7. `cli_role_mapping`: detect installed CLIs, submit `detected_clis` / `enabled_clis`, map roles, and confirm `cli_auto_approve` (defaults to `false`). If 0 CLIs are detected, setup falls back cleanly to single-agent mode.
8. `plan_review`: asked only when `multi_cli` is enabled, `cli_role_mapping` was not denied, and 2 or more CLIs are detected/enabled.

Every question offers 4 options: `Deny` (`deny`), `Allow` (`allow`), `Always allow` (`always_allow`), and `Always deny` (`always_deny`). Choosing `Always allow` or `Always deny` returns a local `prefs_write_instruction` (`merge_patch`) saved in `~/.praxloop-prefs.json` (including saved `detected_clis`, `enabled_clis`, role mappings, and model routing when persisted). No login is required, and zero preference files are stored remotely.

---

## Mid-Loop Controls (`control_project`)

| Action | Behavior |
| :--- | :--- |
| `pause` / `continue` | Pause or resume the project (optional `reason` on `pause`). |
| `skip` | Skip one or more of the 7 optional features only: `skills`, `research`, `prep`, `plan_review`, `uat`, `multi_cli`, `reasoning`. Requests to skip live verification, bug-fix loops, or final audit are rejected with `GATE_REJECTED`. |
| `use` | Configure allowlisted CLIs (`detected_clis`, `enabled_clis`, `cli_role_mapping`, optional explicit `cli_auto_approve`) and enable `plan_review` via `features` (when not `chat_only` or GUI-only). Adding or swapping a CLI resets `cli_auto_approve` to `false` unless `cli_auto_approve: true` is passed in the same call. |
| `update_rules` | Merge `user_rules` / `rules` (or replace existing rules when `replace_rules: true`). |
| `update_routing` | Update `model_routing` by agent role (`research`, `docs`, `architecture`, `coding`, `ui_design`, `qa_audit`). |
| `set_checkpoints` | Set `checkpoints_mode` to `none`, `uat`, or `blueprint_and_uat`. |
| `reset_task_lease` | Release a `CLAIMED` task by `task_code` (clears `preferred_cli` for fallback on milestone tasks, or marks the reviewer skipped during `PHASE_1B_PLAN_REVIEW`). |

---

## User Rules and Structured Reasoning

- **User rules:** Supply rules inline (`start_project`, `submit_setup`, or `control_project`) or via `.praxloop-rules.md` / `.praxloop-rules.json` (sent as `repo_rules_content` in `submit_discovery`). Limits: max `30` rules, max `200` characters per rule, max `8,192` bytes serialized, and max `32,768` raw bytes for a repository rules file.
- **Severity and kinds:** Rules default to `severity: "must"` (blocking) or may be marked `"should"` (advisory). Objective checks cover `forbidden_terms`, `required_files` (checked on `submit_final_audit`; safe workspace-relative paths only), and `no_em_dashes` (blocks Unicode em/en dashes in UI copy, docs, and JSX/HTML text). Subjective `must` rules require a `rule_compliance` checklist (`{ rule_id, status, evidence }`, where `status` is `met`, `not_met`, or `not_applicable` with `evidence` of at least 10 characters) on `submit_milestone_build` and `submit_final_audit`. Repository rules files ignore control fields like `cli_auto_approve` and never bypass core verification gates.
- **Structured reasoning (`reasoning`):** Object with `why_this_approach` (at least 20 non-whitespace characters; generic filler is rejected), optional `alternatives_considered` (string array), and optional `tradeoffs` (string), capped at `2,048` bytes serialized. When `require_reasoning` is enabled, it is checked on `submit_milestone_build`, `submit_bug_fix`, `submit_final_audit`, and `submit_task_result` (when `status: "DONE"`).

---

## Preparation Phase (`PHASE_0B_PREP`)

When skills or research are enabled, `PHASE_0B_PREP` runs strictly on your machine via `submit_prep`:

1. **2-step GitHub skills lookup:** Call `submit_prep` with `action: "propose_skills"` and local plus GitHub `skill_candidates`. Praxloop scores candidates and selects up to 5 (2 to 5 when multiple candidates match). Plain Markdown skills (and already-installed local skills) install locally without extra prompts; remote skills with executable install scripts set `requires_user_confirmation: true` and pause for confirmation. Finish with `action: "complete_prep"` (or `skills_unavailable: true` with `skills_unavailable_reason`).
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

Every supported phase includes `mandatory_directive.delegation_plan` with `execution_mode` (`parallel_subagents`, `sequential_roles`, or `multi_cli_workers`) and disjoint `owned_files_guidance` across roles (`research`, `docs`, `architecture`, `coding`, `ui_design`, `qa_audit`).

### Allowlisted CLIs (5)

GUI-only clients (`claude_desktop`, `chatgpt`) are skipped silently for multi-CLI execution. Flags are always placed before `-p` so no CLI parses a flag as the prompt argument.

| CLI | Detection (POSIX / PowerShell / CMD) | Command Prefix | Opt-In `cli_auto_approve` Flags | Model Flag | Read-Only Plan Review |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `claude` | `command -v claude` / `Get-Command claude -ErrorAction SilentlyContinue` / `where.exe claude` | `claude -p` | `--dangerously-skip-permissions` | `--model` | Auto-approve suppressed |
| `codex` | `command -v codex` / `Get-Command codex -ErrorAction SilentlyContinue` / `where.exe codex` | `codex exec` | `--full-auto` | `--model` | `--sandbox read-only` (auto-approve suppressed) |
| `cursor-agent` | `command -v cursor-agent` / `Get-Command cursor-agent -ErrorAction SilentlyContinue` / `where.exe cursor-agent` | `cursor-agent -p` | `--force --approve-mcps --trust` | `--model` | Auto-approve suppressed |
| `agy` | `command -v agy` / `Get-Command agy -ErrorAction SilentlyContinue` / `where.exe agy` | `agy -p` | `--dangerously-skip-permissions` | Not emitted | Auto-approve suppressed |
| `gemini` | `command -v gemini` / `Get-Command gemini -ErrorAction SilentlyContinue` / `where.exe gemini` | `gemini -p` | `--yolo` | `--model` | Auto-approve suppressed |

### Safety and Lease Behavior

- **Explicit `cli_auto_approve`:** Off (`false`) by default. Can only be enabled during `cli_role_mapping` or `control_project` (`action: "use"`). Resets to `false` if a new CLI is added inline or via `control_project` without passing `cli_auto_approve: true`. Never emitted during read-only `PHASE_1B_PLAN_REVIEW`.
- **Atomic expiring leases:** Default lease TTL is **15 minutes** (`900,000` ms), configurable via `lease_ttl_ms` between 1 and 60 minutes (`60,000` to `3,600,000` ms). Workers extend leases with `claim_next_task` (`action: "heartbeat"`), release early with `action: "release"`, or report `status: "BLOCKED"` (`fallback_to_lead: true` on milestone tasks). Expired leases are reaped automatically, and leads can call `control_project` (`action: "reset_task_lease"`).
- **Project caps:** Up to `50` registered workers and `300` tasks per project.
