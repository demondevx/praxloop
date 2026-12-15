# MCP Reference

Praxloop exposes **13 tools**, **3 prompts**, and **4 read-only resources** at `https://praxloop.pro/mcp`.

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
| `AWAITING_BLUEPRINT_APPROVAL` | Paused for your review of the plan (only when `mode` is `"approve_blueprint"`). |
| `AWAITING_CREDENTIALS` | Paused because the remaining milestone needs environment variables or API keys from you. |
| `PRODUCTION_COMPLETE` | Every milestone passed, every requirement was verified at runtime, and zero open bugs remain. |

### Automatic Recovery

If your client calls a tool out of order or leaves out a required field, Praxloop does not crash the session. It returns a clear recovery hint with the exact next tool and fields needed to get back on track.

---

## Tools (13)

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

### 2. `submit_discovery`
Records what already exists in your workspace. If complete specs already exist, Praxloop jumps straight into building; otherwise it moves to planning.

- **Inputs:** `project_token`*, `workspace_scanned`*, `existing_docs`, `proposed_requirements`, `proposed_milestones`, `notes`

### 3. `submit_blueprint`
Saves the project's planning documents, numbered requirements (`REQ-001`, ...), and milestone plan.

- **Inputs:** `project_token`*, `documents`*, `requirements`*, `milestones`*

### 4. `approve_blueprint`
Approves the saved plan when running with `mode: "approve_blueprint"`.

- **Inputs:** `project_token`*, `approved`* (`true`), `notes`

### 5. `get_next_step`
Read-only resume call. Returns the current phase, active milestone, open bugs, and next action.

- **Inputs:** `project_token`*

### 6. `submit_milestone_build`
Verifies that the active milestone covers all of its requirements, compiles, passes type checks and tests, and has no unfinished stubs or skipped tests.

- **Inputs:** `project_token`*, `milestone_code`*, `summary`*, `touched_files`*, `implemented_reqs`*, `build_passed`*, `typecheck_passed`*, `tests_passed`*, `build_output`, `tests_output`, `code_snippets`, `ui_copy`, `doc_texts`

### 7. `submit_live_verification`
Records real runtime test proof for the active milestone (or re-tests a bug fix). Failures automatically open a tracked bug; passes advance to the next milestone. Accepts up to 2 optional compressed screenshots (`screenshots`, each `{ label, data_url }` in PNG, JPEG, or WebP format, max 120 KB) displayed on the live progress page.

- **Inputs:** `project_token`*, `milestone_code`*, `bug_code`, `commands_run`, `boot_logs`, `actions_executed`, `runtime_errors_count`, `console_errors_count`, `unhandled_rejections_count`, `unexpected_http_errors_count`, `domain_proof`, `chat_verification`, `milestone_regression_verified`, `screenshots`

### 8. `report_bug`
Logs a new bug during building, testing, or final audit, or reopens a finished (`PRODUCTION_COMPLETE`) project on the same progress URL for UI, graphics, or behavior changes. Accepts up to 2 optional compressed screenshots (PNG, JPEG, or WebP, max 120 KB).

- **Inputs:** `project_token`*, `milestone_code`*, `severity`* (`P0` to `P3`), `title`*, `repro_steps`*, `expected_behavior`*, `actual_behavior`*, `screenshots`

### 9. `submit_bug_fix`
Records a fix for an open bug and moves it to live re-verification (bugs only close after re-verification passes). Repeated failed fixes require a concrete `root_cause_proof` explanation. Accepts up to 2 optional compressed screenshots (PNG, JPEG, or WebP, max 120 KB).

- **Inputs:** `project_token`*, `bug_code`*, `fix_summary`*, `changed_files`*, `root_cause_proof`, `regression_test_output`, `code_snippets`, `screenshots`

### 10. `request_credentials`
Parks a milestone that needs external environment variables (such as API keys or bot tokens). Praxloop finishes all other milestones first before pausing for your keys.

- **Inputs:** `project_token`*, `milestone_code`*, `credentials`* (list of `{ env_var, description, setup_instructions }`)

### 11. `confirm_credentials_ready`
Resumes a parked milestone once you have configured the requested environment variables locally.

- **Inputs:** `project_token`*, `configured_env_vars`*, `notes`

### 12. `submit_final_audit`
Runs end-to-end checks across security, performance, error handling, and full-app runtime testing before marking the project complete.

- **Inputs:** `project_token`*, `summary`*, `security_checked`*, `performance_checked`*, `error_handling_checked`*, `e2e_live_verification`*, `code_snippets`, `ui_copy`

### 13. `get_project_report`
Read-only summary of all milestones, requirements, bugs, and your live progress page URL.

- **Inputs:** `project_token`*

---

## Prompts (3)

| Prompt | Arguments | Purpose |
| :--- | :--- | :--- |
| `praxloop_build` | `goal`*, `domain_pack`, `client_environment` | Start a new end-to-end build from plan to working software. |
| `praxloop_resume` | `project_token` | Read `.praxloop.json` (or use a token) and resume where you left off. |
| `praxloop_audit` | `goal`*, `repo_summary` | Review an existing repository for missing requirements, bugs, and runtime checks. |

---

## Resources (4)

| URI Template | Contents |
| :--- | :--- |
| `praxloop://project/{token}/state` | Current phase, active milestone, and project snapshot |
| `praxloop://project/{token}/docs` | Saved planning documents |
| `praxloop://project/{token}/bugs` | Open and resolved bug records |
| `praxloop://project/{token}/traceability` | Milestones, requirements, and verification status |
