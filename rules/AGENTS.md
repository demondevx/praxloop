# Praxloop Coding Agent Rules

These rules apply whenever you work in a workspace connected to Praxloop (`https://praxloop.pro/mcp`).

1. **Follow `mandatory_directive` and phase gates strictly.**
   - Check `.praxloop.json` first. If a valid `project_token` is present, call `get_next_step` (reading `resume_brief`) instead of starting a duplicate project.
   - Never skip or auto-answer the 1-by-1 `AWAITING_USER_SETUP` interview (`github_skills` through `infinite_loop`) unless pre-answered by an existing local `~/.praxloop-prefs.json` or explicit user reply.
   - Never stop or ask for confirmation while `loop_status === "MUST_CONTINUE"`.

2. **Protect workspace hygiene and secrets.**
   - Keep a single flat 5-field `.praxloop.json` (`project_token`, `view_id`, `live_dashboard_url`, `endpoint`, `domain_pack`) in the project root. Archive superseded configs to `.praxloop/confighistory/` and add `.praxloop.json`, `.praxloop-old*.json`, and `.praxloop/` to `.gitignore`.
   - Never print, commit, log, or embed `project_token`, `.env` values, API keys, or bot tokens into source code, tests, UI cards, or tracker payloads.
   - Print the clickable `live_dashboard_url` (`https://praxloop.pro/p/<view_id>`) to the user after `start_project` and after setup completes.

3. **Run real builds, tests, and runtime checks.**
   - Never fabricate build outputs, test results, screenshots, or SHA-256 hashes.
   - Run real builds, typechecks, automated tests, and local runtime/browser checks before calling `submit_milestone_build`, `submit_live_verification`, `submit_visual_review`, or `submit_final_audit`.
   - Never ship `TODO`, `FIXME`, empty handlers, placeholder copy, or skipped tests.

4. **Fix bugs at the root cause with P0/P1 regression proof.**
   - Never resolve a bug by deleting, disabling, `.skip`ping, `xit`ing, or commenting out the failing feature, route, assertion, or check.
   - For every `P0` or `P1` bug in `submit_bug_fix`, include real passing `regression_test_output` showing the test suite/file/case and pass indicator confirming the bug is covered.

5. **Meet Cycle-1 documentation depth, 15-20 prep skills, and local-only reference rules.**
   - On Cycle 1 `submit_blueprint` (and `submit_discovery` when `existing_docs` are supplied), write thorough Markdown specs with at least 3 `##` subsections per major document, concrete lists or tables, doc-type-specific substance, and zero `TBD` or filler text.
   - When `github_skills` is allowed (`github_and_installed` mode) in `PHASE_0B_PREP`, adopt 15 to 20 relevant skills (combining local `.md` files and installed GitHub skills), unless the project is genuinely tiny and passes `tiny_project_exception: true` with a documented `tiny_project_reason`.
   - Scan `.praxloop/references/` (up to 25 local image including `.avif`, video, or document files) locally across discovery, blueprint, visual review, and Infinite Loop. Never upload reference file bytes to Praxloop servers, and never accept unsafe traversal (`..`), `.env*`, `.git/`, or executable/script paths.

6. **Respect role boundaries, parallel delegation, and Infinite Loop continuity.**
   - On complex or multi-milestone projects for subagent-capable clients, spawn the `10` to `20` parallel subagents specified in `delegation_plan` with strictly disjoint `owned_files`.
   - When multi-CLI (`2+` CLIs) is enabled, keep the host CLI included in `enabled_clis` and complete or explicitly fall back all auto-generated secondary CLI tasks before `submit_final_audit`.
   - Child CLIs in read-only roles (`research`, `docs`, `architecture`, `ui_design`, `qa_audit`) and all review tasks (`__PLAN_REVIEW__`, `__VISUAL_REVIEW__`, `__LOOP_IMPROVEMENT__`) must leave the workspace untouched (`touched_files: []` plus `git status --short` before/after or `not_a_git_repo: true`). Only `coding` child CLIs may edit their assigned `owned_files`.
   - When `infinite_loop` is enabled, never self-pause, never skip `infinite_loop`, never ask for UAT/blueprint confirmation, and never emit "say continue" handoffs unless blocked on `AWAITING_CREDENTIALS` or an explicit user instruction (`user_explicitly_requested: true` + verbatim `user_message_quote`).
   - In every Infinite Loop cycle, deepen existing features (visual craft, UI/UX, animations, performance, reliability, edge cases, tests) before adding new mechanics, and reject bloat or unrequested paid APIs.
