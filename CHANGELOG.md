# Changelog

All notable updates to Praxloop are listed here.

## [1.5.2] - 2026-12-17

Documents MCP server `v1.3.1` (GitHub tag/release `v1.3.1` and Official MCP Registry `1.3.1`).

### Added
- **In-Place Setup Reconfiguration (`control_project` `action: "reset_setup"`):** Allows re-running the full 1-by-1 `AWAITING_USER_SETUP` interview on an existing project while keeping the exact same `.praxloop.json`, `project_token`, `view_id`, milestones, requirements, bugs, docs, tasks, and cycle history. Existing rules stay visible in step 5b (and are cleared if you explicitly deny `user_rules`). Over MCP, `reset_setup` requires `user_explicitly_requested: true` and a verbatim `user_message_quote` (2 to 500 characters) so agents cannot restart setup on their own (`SELF_RESET_SETUP_FORBIDDEN`). Once the final question completes, Praxloop returns directly to your saved phase (handling clean phase exits if `infinite_loop`, `multi_cli`, `plan_review`, or `blueprint_and_uat` changed, and exempting reconfiguring projects from the 24-hour empty-setup cleanup). Keeps the exact **22** MCP tools, **4** prompts, and **5** resource templates.

## [1.5.1] - 2026-12-17

Published the standalone `praxloop` CLI helper (`0.1.0` on npm) and added its source under `cli/`.

### Added
- **Praxloop CLI (`npx praxloop`, `0.1.0`):** Zero-dependency Node.js 22 package (`cli/`) providing `init`, `open`, `status`, `check`, `help`, and `--version`. `init` detects installed coding clients (`claude-code`, `claude-desktop`, `cursor`, `antigravity`, `codex`, `gemini`), writes `.bak` backups before editing existing config files, preserves existing server entries, supports `--client`, `--dir`, `--global`, `--yes`, and `--no-exec`, and appends `.praxloop.json`, `.praxloop-old.json`, and `.praxloop/` to `.gitignore`.

## [1.5.0] - 2026-12-17

Documents MCP server `v1.3.0` (GitHub tag/release `v1.3.0` and Official MCP Registry `1.3.0`).

### Added
- **Git Checkpoints & Safe Rollback:** Added optional `git_commit_sha` and `git_tag` fields on `submit_milestone_build`, `submit_live_verification`, `submit_final_audit`, and `submit_loop_improvement` (storing up to 50 checkpoints in project state), plus optional `rollback_to_sha` and `rollback_to_tag` on `control_project` (`action: "new_cycle"`) to queue a safe, stash-first rollback checklist before planning the next cycle.
- **Before/After & Reference Visual Review (`.praxloop/references/`):** Added optional `reference_files` under `.praxloop/references/` (up to 10 files) and Round 2+ `previous_round_comparison` (`improved_items`, `regressed_areas`, `reference_alignment_notes`) on `submit_visual_review`, blocking `approved` before Round 3 when unresolved regressions remain.
- **Stuck-Loop Detection & `strategy_reset` Recovery:** Detects 3 consecutive identical error signatures, 3 repeated failures on the same `touched_files`, or 4-run `A -> B -> A -> B` oscillation, optionally dispatches a read-only diagnosis task when multi-CLI is enabled, emits `STUCK_LOOP_DETECTED`, and requires a concrete `strategy_reset` explanation (at least 40 characters comparing two different root causes) before retrying.
- **Owner Controls, Private-by-Default Claimed Links & Dashboard Export/Delete:** Claimed projects now default to `is_private: true` (non-owners receive a generic `404` on `/p/:viewId`, `POST /p`, live update streams, media, and exports, with non-owner live streams disconnected immediately on claim or privacy toggle). Signed-in owners gain an **Owner Controls** bar on `/p/:viewId` (`Pause`, `Resume`, `Stop Infinite Loop`, `Approve`, `Private link` toggle, `Export .md`, and queued `owner_instructions` injected at the top of the next agent directive), plus downloadable Markdown reports (`Export .md`, stripping tokens, webhook secrets, and base64 payloads) and typed-confirmation `Delete` on `/dashboard`.
- **Optional Encrypted Discord & Slack Webhooks:** Added per-project Discord and Slack webhook settings on `/dashboard` (encrypted at rest, strict HTTPS webhook allowlists, optional single `mention_user_id` rejecting `@everyone`/`@here`/role IDs, `Test` button, and a 15-second cooldown for routine status cards). Only waiting or stuck events (`AWAITING_CREDENTIALS`, `AWAITING_BLUEPRINT_APPROVAL`, `AWAITING_USER_ACCEPTANCE`, `STUCK_LOOP_DETECTED`) ping that single user; all other status updates send silent embed cards.
- **7 Starter Rule Packs & 2026 Visual Craft Standards:** Added 7 optional starter rule packs (`game-open-world`, `game-tactical-coop`, `game-polish`, `clean-ui`, `app-ui-2026`, `security-hardened`, `bot-safety`) selectable during setup step 5b (`user_rules_input` / `rule_packs`) or via `control_project` (`action: "update_rules"`), injecting a dynamic `visual_benchmark_brief` into blueprint, build, visual review, and loop improvement directives. The 3 game packs and visual grading rubrics explicitly require original assets only and benchmark graphics against 2026 new-gen technical and art-direction craft standards rather than low-poly, blocky, or basic browser baselines (such as Roblox, Minecraft, or Krunker).

### Changed
- **Infinite Loop Non-Self-Pause & 1,000+ Cycle Endurance:** Removed self-pause hints across active directives and prompts when `infinite_loop` is active; agents cannot self-pause, skip `infinite_loop`, post a build recap, or emit a "say continue for cycle N" handoff. Calling `control_project` (`action: "pause"` or `action: "skip"` with `"infinite_loop"`) over MCP while Infinite Loop is active requires `user_explicitly_requested: true` and a verbatim `user_message_quote` (2 to 500 characters), rejecting agent self-checkpoints with `GATE_REJECTED` (`SELF_PAUSE_FORBIDDEN`), while the signed-in owner's `Pause` and `Stop Infinite Loop` dashboard buttons act directly. Scoped Cycle 2+ final audit requirement checks, raised milestone `order_index` limits for long runs, and extended loop pruning to clean historical `DONE` and `BLOCKED` tasks so continuous loops run cleanly past 1,000+ cycles.
- **Stronger Visual & Read-Only Anti-Cheat Verification:** Non-displayless `submit_visual_review` calls require `{ path, size_bytes, sha256 }` metadata objects in `inspected_files` (with at least 2 distinct `sha256` hashes when `frames_captured_count >= 3`), positive `pixel_diff_percent` or `changed_pixels_count` when `pixel_diff_verified` is `true`, and `git_status_before` / `git_status_after` (or `not_a_git_repo: true`) on read-only child tasks in `submit_task_result` to verify zero unauthorized workspace edits outside `.praxloop/visual-review/` and `.praxloop/loop-evidences/`.
- **24-Hour Empty Setup Cleanup & Session/Origin Hardening:** Unclaimed anonymous projects left in `AWAITING_USER_SETUP` with `0` milestones are now removed after 24 hours of inactivity (active anonymous projects with milestones keep the 30-day inactivity window), legacy unprefixed session cookie signatures were removed, and production `/api/*` writes reject requests missing both `Origin` and `Referer`. Keeps the exact **22** MCP tools, **4** prompts, and **5** resource templates.

## [1.4.0] - 2026-12-16

Documents MCP server `v1.2.0` (GitHub tag/release `v1.2.0` and Official MCP Registry `1.2.0`).

### Added
- **Real-Time Visual Review (`PHASE_2B_VISUAL_REVIEW`, `submit_visual_review`):** Added a visual and runtime quality gate before `PHASE_3_FINAL_AUDIT` on `v2` visual and bot project types (`web_saas`, `game_2d`, `game_3d`, `mobile_desktop`, `bot_automation`). Agents run the real browser, native executable, or live bot, store full-resolution burst frames locally under `.praxloop/visual-review/round-N/` (or `.praxloop/loop-evidences/cycle-N/visual-round-R/` during Loop Improvements), verify motion/pixel updates and zero runtime errors, score 2D/3D game graphics across 7 categories (`1..10`), and run up to 3 rounds with optional read-only reviewer CLIs (or fall back honestly to `unverified_no_display` on displayless sandboxes).
- **Infinite Loop & Loop Improvements (`PHASE_4_LOOP_IMPROVEMENT`, `submit_loop_improvement`):** Added `infinite_loop` as the final 1-by-1 setup question (default `false`, with rate-limit and context-limit disclaimer). When enabled, passing `PHASE_3_FINAL_AUDIT` enters `PHASE_4_LOOP_IMPROVEMENT`, audits strictly within project boundaries (with optional read-only reviewer CLI additions), appends `C{N}-M1` milestones and `C{N}-REQ-001+` requirements on the same `project_token` and `view_id`, and automatically prunes oldest `DONE` tasks and `CLOSED` bugs from finished cycles.
- **Local-Only Loop Improvement Evidences (`.praxloop/loop-evidences/`):** While all Cycle 1 base64 screenshot flows remain unchanged, `submit_loop_improvement` and Cycle 2+ Infinite Loop calls reject base64 `screenshots` and accept validated workspace-relative `local_evidence_paths` under `.praxloop/loop-evidences/` instead.
- **Two-Step Setup Confirmations (`user_rules_input`, `cli_role_assignment`):** Added plain-text follow-up turns (`input_mode: "free_text"`) in `AWAITING_USER_SETUP` whenever a user allows `user_rules` interactively (numbered list to add, remove by 1-based index, `keep as is`, or `none`) or allows `cli_role_mapping` with 2 or more detected CLIs (labeling `coding` as Programmer vs read-only roles, with explicit `cli_auto_approve` opt-in).
- **Follow-Up Cycles (`control_project` `action: "new_cycle"`):** Added `new_cycle` with optional `goal_update` and `rescan` so follow-up enhancement cycles keep the exact same `project_token`, `view_id`, and single 5-field `.praxloop.json` while preserving prior `PASSED` milestones and `LIVE_VERIFIED` requirements.
- **Public Project Lookup (`/p/`) & Upgraded Live Tracker (`/p/:viewId`):** Added the `View Project` navigation link and `/p/` lookup page accepting a raw `view_id` or full `/p/<view_id>` URL (with a warning when a private `pxl_` token is pasted). Upgraded `/p/:viewId` with 5 tabs (`Overview`, `Activity & Logs`, `Docs & Setup`, `Workers & Tasks`, `Bugs`), 5-stage progress bar, Active Agents strip with role permissions, safe rendered Markdown specs with a `Raw` toggle, Visual Review rounds, Loop Improvements local file-path chips with Copy buttons, and throttled live auto-refresh while keeping all existing sections intact.

### Changed
- **Expanded MCP Surface (`v1.2.0`):** Grew from 20 to 22 tools (`submit_visual_review` and `submit_loop_improvement`), updated `control_project` (`new_cycle`, plus `visual_review` and `infinite_loop` in `skip`/`use`), added `local_evidence_paths` across runtime, bug, and audit tools, and updated `praxloop://project/{token}/state` and `praxloop://project/{token}/tasks`.
- **Role-Based Child CLI Permissions:** The host CLI keeps full permission, child CLIs assigned to `coding` (Programmer) may edit only host-assigned `owned_files`, and all other child-CLI roles (`research`, `docs`, `architecture`, `ui_design`, `qa_audit`) plus all review tasks (`__PLAN_REVIEW__`, `__VISUAL_REVIEW__`, `__LOOP_IMPROVEMENT__`) are strictly read-only (`touched_files: []` enforced server-side, `cli_auto_approve` suppressed, Codex `--sandbox read-only` except during live `PHASE_2B_VISUAL_REVIEW` execution).
- **Single `.praxloop.json` & Anchor Rules:** Standardized on one flat 5-field `.praxloop.json` (plus `.praxloop-old.json` backup only when explicitly starting a separate project in the same directory) and printing `live_dashboard_url` in chat after `start_project` and after setup completion.

## [1.3.1] - 2026-12-16

### Fixed
- **Enforced 1-by-1 Initial Setup on MCP:** Removed `skip_setup_questions` and inline `setup` overrides from `start_project`, and removed batch `answers` from `submit_setup` over MCP so clients cannot silently skip the initial setup interview or downgrade new projects to legacy defaults. `start_project` enters `AWAITING_USER_SETUP` unless an existing local `~/.praxloop-prefs.json` passed via `saved_preferences` already answers every question, `submit_setup` accepts only the single active question in order after pausing for the user reply, and `control_project` only allows `pause` or `continue` during `AWAITING_USER_SETUP`.
- **Setup Answers & Inline Evidence on Live Progress Page:** Added a read-only **Setup Answers** section to `https://praxloop.pro/p/:viewId` showing workflow version, client, environment, and each setup question's decision and active setting (or skipped legacy status for older projects). Verification cards now display submitted summaries, commands, tested actions, per-requirement observations, final audit evidence, and screenshot-unavailable reasons inline (with raw test output still expandable), populate the requirement `Result` column with observed `req_checks` text, and show the update refresh banner directly in the page header.
- **Claude Desktop Client Detection:** Recognized `Claude-User` and `claude-ai` user agents as `claude_desktop`.

## [1.3.0] - 2026-12-15

Documents MCP server `v1.1.0` (GitHub tag/release `v1.1.0` and Official MCP Registry `1.1.0`).

### Added
- **1-by-1 Initial Setup Interview (`AWAITING_USER_SETUP`, `submit_setup`):** Asked only on a new project's initial prompt (never on resume, bug fixes, or reopen) with 6 core questions (`github_skills`, `deep_research`, `multi_cli`, `require_reasoning`, `user_rules`, `checkpoints`) and 4 choices (`Deny`, `Allow`, `Always allow`, `Always deny`). Persistent choices save locally in `~/.praxloop-prefs.json` (including `detected_clis` and `enabled_clis`) with no login and zero remote preference storage. Adds conditional `cli_role_mapping` when `multi_cli` is enabled, and `plan_review` when 2 or more CLIs are enabled.
- **Mid-Loop Control (`control_project`) & Updated `praxloop_resume`:** Added `control_project` actions `continue`, `pause`, `skip`, `use`, `update_rules`, `update_routing`, `set_checkpoints`, and `reset_task_lease`, plus optional `instructions`, `use`, `skip`, `rules`, and `routing` arguments on `praxloop_resume`. Skipping is restricted to the 7 optional features (`skills`, `research`, `prep`, `plan_review`, `uat`, `multi_cli`, `reasoning`); live verification, bug-fix loops, and final audit cannot be skipped. `action: "use"` configures allowlisted CLIs and enables `plan_review` via `features`.
- **User Rules & Structured Reasoning:** Added inline rules and repository `.praxloop-rules.md` / `.praxloop-rules.json` loading (max 30 rules, 200 characters each, 8 KB serialized, 32 KB raw file) supporting `forbidden_terms`, `required_files`, `no_em_dashes`, and subjective `must` `rule_compliance` checklists. Added optional structured `reasoning` (`why_this_approach` >= 20 non-whitespace characters, `alternatives_considered`, `tradeoffs`, max 2 KB serialized).
- **Preparation Phase (`PHASE_0B_PREP`, `submit_prep`):** Runs strictly on the user's machine for 2-step local and GitHub skill lookup (scores candidates and selects up to 5; plain Markdown installs locally automatically, while remote executable install scripts pause for confirmation) and host-browser deep research across articles, docs, and Reddit (unavailable web or Reddit access is skipped silently and logged under `Skipped Steps`). Saves `SKILLS_PLAN` and `RESEARCH_BRIEF` documents (size-capped per document).
- **Cross-CLI Plan Review (`PHASE_1B_PLAN_REVIEW`):** Optional read-only blueprint review after planning for up to 3 rounds across up to 2 other enabled CLIs (`CLI 1 -> CLI 2 -> CLI 3 if available -> back to CLI 1`). Exits early when all responding reviewers approve, stops at round 3 with remaining notes kept, skips automatically on `BLOCKED` or expired lease or `reset_task_lease`, and skips silently when fewer than 2 CLIs are enabled.
- **Subagent Plans & Multi-CLI Task Board:** Added `assign_tasks`, `claim_next_task`, `submit_task_result`, the `praxloop_worker` prompt, and the `praxloop://project/{token}/tasks` resource template across 5 allowlisted CLIs (`claude`, `codex`, `cursor-agent`, `agy`, `gemini`) with cross-shell detection (`command -v`, `Get-Command`, `where.exe`). Flags are placed before `-p` (`claude -p` / `--dangerously-skip-permissions`, `codex exec` / `--full-auto`, `cursor-agent -p` / `--force --approve-mcps --trust`, `agy -p` / `--dangerously-skip-permissions`, `gemini -p` / `--yolo`). Explicit opt-in `cli_auto_approve` is off by default and suppressed during read-only `PHASE_1B_PLAN_REVIEW` (where `codex` uses `--sandbox read-only`). GUI-only clients (`claude_desktop`, `chatgpt`) are skipped silently. Leases default to 15 minutes (atomic, with heartbeat, release, automatic expiration reaping, and fallback).
- **Optional Final Sign-Off (`AWAITING_USER_ACCEPTANCE`, `approve_final_delivery`):** Projects with `checkpoints_mode` set to `uat` or `blueprint_and_uat` pause after final audit for user acceptance or `changes_requested` (which reopens the bug-fix loop).

### Changed
- **Expanded MCP Surface (`v1.1.0`):** Grew from 13 to 20 tools (all with `title`, MCP `annotations` `readOnlyHint`/`destructiveHint`/`idempotentHint`/`openWorldHint`, parameter descriptions, and `outputSchema`), 3 to 4 prompts, and 4 to 5 read-only resource templates. Stateless `POST /mcp` now returns `405` with `Allow: POST` on `GET`, `DELETE`, and `HEAD`.
- **Tighter `v2` Verification & Final Audit:** `submit_milestone_build` requires non-empty `build_output` and `tests_output` (at least 5 characters each) on local/sandbox environments. `submit_live_verification` checks per-requirement `req_checks` (including `chat_only`). Non-chat `v2` visual packs (`web_saas`, `game_2d`, `game_3d`, `mobile_desktop`) require at least 1 screenshot or `screenshot_unavailable_reason` (at least 10 characters) on live verification and final audit until the 12-screenshot project cap is reached (120 KB max each, up to 2 per call, 4 max per bug). `submit_final_audit` accepts `screenshots` and requires written `security_evidence`, `performance_evidence`, and `error_handling_evidence` (at least 15 characters each).
- **Blueprint Revision Support:** `approve_blueprint` now accepts `approved: false` with optional revision `notes` to return to `PHASE_1_BLUEPRINT`.

## [1.2.0] - 2026-03

### Added
- **Official MCP Registry Listing:** Published `pro.praxloop/praxloop` `v1.0.0` to the Official MCP Registry (`https://registry.modelcontextprotocol.io`).
- **Screenshot Attachments:** `submit_live_verification`, `report_bug`, and `submit_bug_fix` now accept up to 2 optional compressed screenshots (PNG, JPEG, or WebP, max 120 KB each) displayed on milestone cards, bugs, and verification logs on the live progress page.
- **Reopen Finished Projects:** Calling `report_bug` on a `PRODUCTION_COMPLETE` project now reopens the fix-and-verify loop on the same progress URL for UI, graphics, or behavior changes.
- **Dedicated Client Setup Guides:** Added client guides at `https://praxloop.pro/for/claude-code`, `cursor`, `antigravity`, `claude-desktop`, and `chatgpt`.

### Changed
- **Build Check Clarity & Runner Compatibility:** Fixed test-output matching for runners reporting `fail 0`, updated MCP code checks so user projects may freely include their own AI-related wording, and displayed rejected build-check counts clearly on the project page when zero runtime bugs are open.

## [1.1.0] - 2026-03

### Added
- **Google and GitHub Sign-In:** Sign in at `https://praxloop.pro/auth` with Google, GitHub, or email and password.
- **Redesigned Web Portal & Brand Mark:** New monochrome interface, custom geometric Praxloop logo, and dedicated `/status`, `/privacy`, and `/terms` pages.

## [1.0.0] - 2026-03

### Added
- **Hosted MCP Endpoint (`https://praxloop.pro/mcp`):** Free, keyless remote MCP server with persistent project state across reconnects and client switches.
- **13 MCP Tools, 3 Prompts, and 4 Resources:** Full workflow from project kickoff and planning through milestone builds, live runtime verification, bug tracking, credential pauses, and final sign-off.
- **8 Project Types:** Built-in checks for 3D games, 2D games, web apps, Discord/Telegram/Slack bots, backend APIs, mobile/desktop apps, CLI/libraries, and general software.
- **Live Browser Progress Tracker (`https://praxloop.pro/p/:viewId`):** Real-time updates for milestones, requirements, specs, bugs, and verification runs without exposing private project tokens.
- **Workspace Resumption (`.praxloop.json`):** Resume builds cleanly after chat resets or when switching between Claude Code, Cursor, Antigravity, Claude Desktop, and ChatGPT.
- **Optional Accounts & Dashboard:** Claim projects into a personal dashboard using your private `project_token`.
