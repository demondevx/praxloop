# Project Types and Runtime Checks

Praxloop works on any codebase or creative and engineering workflow through **8 project types** (`domain_pack`): **7 specialized check packs + General Projects & Custom Workflows fallback**. This covers web apps, APIs, bots, 2D and 3D games, mobile and desktop apps, CLIs and libraries, video creation and editing (such as HyperFrames, Remotion, and FFmpeg), automation pipelines, data and ML workflows, and custom builds. When you omit `domain_pack` in `start_project`, Praxloop picks the closest match automatically from your goal, stack, and files.

---

## Supported Project Types

| Project Type | Examples |
| :--- | :--- |
| `web_saas` | Web apps, dashboards, landing pages, Next.js, React, Vue, Svelte, full-stack sites |
| `backend_api` | REST, GraphQL, gRPC, webhooks, Express, FastAPI, microservices, WebSocket servers |
| `bot_automation` | Discord (`discord.js`, `discord.py`, `discord.ts`), Telegram (`grammY`, `Telegraf`, `aiogram`, `python-telegram-bot`), Slack, WhatsApp bots |
| `game_3d` | 3D games, WebGL, Three.js, Babylon.js, Godot 3D, Unity, Unreal, shaders |
| `game_2d` | 2D games, Phaser, PixiJS, Pygame, HTML5 Canvas, platformers, roguelikes |
| `mobile_desktop` | iOS, Android, React Native, Flutter, Electron, Tauri, Swift, Kotlin |
| `cli_library` | CLI tools, npm packages, SDKs, libraries, crates, Python packages, TUIs |
| `general` | **General Projects & Custom Workflows:** video creation and editing (HyperFrames, Remotion, FFmpeg), automation pipelines, data/ML jobs, scripts, and custom workflows |

---

## Planning Documents & Cycle-1 Depth Gate

Every project starts with five core planning docs:

- `PRD`: Product scope and numbered requirements (`REQ-001`, `REQ-002`, ...) with measurable acceptance criteria
- `TRD`: Technical design, interfaces, schemas, validation, and error handling
- `ARCHITECTURE`: System layout, modules, data flow, and component boundaries
- `MILESTONE_PLAN`: Ordered build milestones, target files, and verification gates linked to requirements
- `LIVE_TEST_PLAN`: Concrete runnable test commands, live checks, and edge cases per milestone

Three additional document types are supported when applicable: `EXISTING_AUDIT` (codebase audit notes, inspected files, gaps, and constraints from discovery), `SKILLS_PLAN` (selected skills from `PHASE_0B_PREP`, size-capped), and `RESEARCH_BRIEF` (web research sources and takeaways from `PHASE_0B_PREP`, size-capped).

On **Cycle 1**, `submit_blueprint` (and `submit_discovery` whenever `existing_docs` are provided; greenfield projects with no pre-existing docs pass cleanly) enforces structural depth across major docs: at least **3 `##` subsections**, at least **1 concrete Markdown list or table**, substantial non-whitespace length, doc-type-specific substance, and zero `TBD` / `basic setup` / placeholder filler. On **Cycle 2+**, concise incremental delta doc updates pass quickly without slowing the Infinite Loop.

Specialized project types include targeted sections:

| Project Type | Additional Planning Focus |
| :--- | :--- |
| `game_3d`, `game_2d` | Adds a `GDD` covering core loop, controls, physics/collisions, frame rate budget, audio/assets, and save/load state. |
| `bot_automation` | Command and interaction matrix, reconnect lifecycle, permissions/intents, cooldowns, persistence, and secrets handling. |
| `web_saas` | Responsive UI layout, authentication and security checklist, accessibility, and metadata. |
| `backend_api` | Endpoint contracts and error codes, data model and migrations, auth/rate limits, and logging. |
| `mobile_desktop` | Platform permissions, navigation/offline behavior, and native packaging. |
| `cli_library`, `general` | Public CLI/API surface, error handling, edge cases, and packaging. |

---

## Runtime Verification Examples (`domain_proof`)

After a milestone compiles and passes unit tests, your coding agent runs the app and submits real runtime evidence to `submit_live_verification`, including commands run, startup logs, concrete test actions, zero runtime errors, and the stack-specific proof fields below.

### `web_saas`
```json
{
  "server_url": "http://127.0.0.1:3000",
  "browser_tool_used": "playwright",
  "dom_assertions_passed": true,
  "rendered_ui_copy": ["..."]
}
```
Checks that the server started, a real browser rendered the app, assertions passed, and there were zero console or unexpected HTTP errors.

### `game_3d` and `game_2d`
```json
{
  "rendered_non_blank": true,
  "fps_or_frame_metric": 60,
  "target_fps": 60,
  "p95_frame_ms": 14.8,
  "max_frame_ms": 16.4,
  "input_flows_tested": ["move_and_collide", "score_and_restart"]
}
```
Checks non-blank rendering, positive frame rate, at least two real gameplay input flows, and zero console or renderer errors. Optional `target_fps` (`1..1000`), `p95_frame_ms`, and `max_frame_ms` (`>= p95_frame_ms`) may be supplied top-level or inside `domain_proof`; if `p95_frame_ms > 1000 / target_fps`, Praxloop automatically files a `P1` frame-pacing regression bug and enters `BUG_FIX_LOOP`.

### `bot_automation`
```json
{
  "framework": "discord.js",
  "commands_registered": true,
  "happy_path_verified": true,
  "invalid_input_verified": true,
  "permission_or_cooldown_verified": true,
  "persistence_verified": true
}
```
Checks command registration, valid execution, invalid input handling, permission/cooldown enforcement, persistence, and zero unhandled rejections.

### `backend_api`
```json
{
  "server_url": "http://127.0.0.1:4000",
  "happy_path_verified": true,
  "invalid_input_4xx_verified": true,
  "auth_failure_verified": true
}
```

### `mobile_desktop`
```json
{
  "runtime_target": "electron-linux-x64",
  "clean_startup_exit": true
}
```

### `cli_library` and `general`
```json
{
  "valid_input_exit_zero": true,
  "invalid_input_nonzero_verified": true,
  "output_assertions_passed": true
}
```

---

## Chat-Only Clients

When `client_environment` is `"chat_only"`, clients without terminal access provide `chat_verification` instead of shell logs:

```json
{
  "verification_script": "node --input-type=module -e '...'",
  "simulated_trace": "Request -> handler -> 400 validation -> 200 saved...",
  "edge_cases_checked": ["empty_payload_rejected", "duplicate_key_handled"],
  "all_assertions_passed": true
}
```

---

## Code Quality Checks

Praxloop automatically flags common shortcuts while staying out of the way of real code:

- **Blocked:** Unfinished comment stubs, unimplemented error throws, and skipped or empty tests.
- **Allowed:** Normal identifiers like `TodoItem` or `createTodo`, standard HTML `<input placeholder="...">` attributes, mocks inside test files, and any wording or copy your own app needs.
- **Custom Project Rules:** Supply inline rules or a repository `.praxloop-rules.md` / `.praxloop-rules.json` file (max 30 rules, 200 characters each) to enforce project-specific `forbidden_terms`, `required_files`, `no_em_dashes` (Unicode em/en dashes), or subjective `must` checklists.

---

## Verification Requirements (`v2` Workflow)

New projects started over MCP run on the standard `v2` workflow (`v1.1.0` - `v1.4.0`) and apply stricter verification gates (existing older `v1` projects continue running under their original rules):

- **Build and test output:** On `local_coding_agent` and `cloud_sandbox` environments, `submit_milestone_build` requires non-empty `build_output` and `tests_output` (at least 5 characters each).
- **Per-requirement checks (`req_checks`):** `submit_live_verification` requires one `{ req_code, passed, observed }` entry (with `observed` at least 10 characters and no duplicate codes) for every requirement linked to the active milestone, including in `chat_only` mode. `submit_final_audit` expects `req_checks` covering every requirement in the project.
- **Visual-pack screenshots & Loop Improvements local paths:** In Cycle 1, on visual project types (`web_saas`, `game_2d`, `game_3d`, `mobile_desktop`), non-`chat_only` clients must attach at least 1 compressed screenshot (PNG, JPEG, or WebP, max 120 KB decoded each, up to 2 per call, 4 per bug, 12 max per project; SVG is rejected), supply `local_evidence_paths`, or supply `screenshot_unavailable_reason` (at least 10 characters) during `LIVE_ACTION_VERIFICATION` and `submit_final_audit`. Once a Cycle 1 project reaches the 12-screenshot cap, the requirement is waived automatically and logged under `Skipped Steps`. During Loop Improvements (`PHASE_4_LOOP_IMPROVEMENT` and Infinite Loop Cycle 2+), base64 `screenshots` are rejected; screenshots must be saved locally under `.praxloop/loop-evidences/` and submitted via `local_evidence_paths`.
- **Final audit evidence:** `submit_final_audit` accepts optional `screenshots` (Cycle 1) or `local_evidence_paths` (or `screenshot_unavailable_reason` on visual packs) and requires written `security_evidence`, `performance_evidence`, and `error_handling_evidence` (at least 15 characters each).
- **Optional final sign-off:** When `checkpoints_mode` is `uat` or `blueprint_and_uat` (and `infinite_loop` is off), passing `submit_final_audit` pauses at `AWAITING_USER_ACCEPTANCE` until `approve_final_delivery` confirms acceptance or returns `changes_requested` to reopen the bug-fix loop.

---

## Real-Time Visual Review Expectations (`PHASE_2B_VISUAL_REVIEW`)

Before `PHASE_3_FINAL_AUDIT`, `v2` projects in `game_2d`, `game_3d`, `web_saas`, `mobile_desktop`, and `bot_automation` run `submit_visual_review` for up to 3 rounds (using local burst captures under `.praxloop/visual-review/round-N/`, or `.praxloop/loop-evidences/cycle-N/visual-round-R/` in Cycle 2+):

| Project Type | Visual Review Checks (`submit_visual_review`) |
| :--- | :--- |
| `game_2d`, `game_3d` | Requires `rendered_real_output: true`, `frames_captured_count >= 3`, `timestamps_changed_count >= 2`, `pixel_diff_verified: true`, `distinct_color_or_element_check: true`, `fps_or_frame_metric > 0`, `game_graphics_defects_checked: true`, zero runtime/console errors, per-file `what_was_seen` observations, and all 7 integer `game_graphics_scores` (`1..10`: `lighting_and_shading`, `textures_and_materials`, `models_and_silhouettes`, `environment_and_depth`, `vfx_and_animation`, `ui_hud_integration`, `art_direction_consistency`). Any score `< 8` or any `critical`/`major` issue blocks `approved` before Round 3 (requiring `changes_requested` with concrete `improvement_instruction`s). Optional `target_fps`, `p95_frame_ms`, and `max_frame_ms` metrics trigger an automatic `P1` frame-pacing regression bug into `BUG_FIX_LOOP` whenever `p95_frame_ms > 1000 / target_fps`. In single-agent mode on Round 1, at least 2 concrete `issues` must be identified before `approved` is accepted. |
| `web_saas` | Requires `rendered_real_output: true`, `frames_captured_count >= 3`, `timestamps_changed_count >= 2`, `pixel_diff_verified: true`, `distinct_color_or_element_check: true`, `layout_overflow_checked: true`, `overflow_detected: false`, `broken_assets_count: 0`, zero console/runtime errors, and per-file `what_was_seen` observations. |
| `mobile_desktop` | Requires live launch (`native_executable` or `browser`), `rendered_real_output: true`, `frames_captured_count >= 3`, `timestamps_changed_count >= 2`, `pixel_diff_verified: true`, `distinct_color_or_element_check: true`, zero runtime errors, and per-file `what_was_seen` observations. |
| `bot_automation` | Requires `runtime_kind: "bot"`, `rendered_real_output: true`, zero runtime errors, and `bot_checks` (`commands_executed` with at least 1 executed command, `embed_or_message_formatting_checked: true`, `error_replies_checked: true`, and optional `latency_note`). Does not require 2D/3D `game_graphics_scores` or 3-frame pixel diffs. |

### Displayless Cloud-Sandbox Fallback

When running inside a headless or displayless environment (such as a `cloud_sandbox` or `chat_only` session, or a local environment without X11/Wayland/display server) where neither a browser nor a native executable can render live frames, `submit_visual_review` accepts `telemetry.runtime_kind: "unverified_no_display"` with an explicit `unverified_reason` (at least 20 characters; on `local_coding_agent`, the reason must explain the missing display/browser/runtime blocker). `unverified_no_display` can never submit `verdict: "approved"`, logs the step under `Skipped Steps`, and advances to `PHASE_3_FINAL_AUDIT` with an unverified warning on the live tracker page.

---

## Starter Rule Packs (`rule_packs`) and 2026 Craft Standards

Select any of the **7 starter rule packs** during `submit_setup` (`user_rules_input` or `rule_packs`) or anytime mid-loop via `control_project` (`action: "update_rules"` with `rule_packs`). Each pack merges 4 to 6 enforceable rules into `user_rules` (respecting the 30-rule / 8 KB limit) and dynamically injects a `visual_benchmark_brief` into `PHASE_1_BLUEPRINT`, `PHASE_2_MILESTONE_BUILD`, `PHASE_2B_VISUAL_REVIEW`, and `PHASE_4_LOOP_IMPROVEMENT` directives.

| Pack ID | Category | Focus & 2026 Craft Standard |
| :--- | :--- | :--- |
| `game-open-world` | `game` | Original assets only. Benchmarks lighting, PBR material response, GI/SSAO depth, volumetric atmosphere/time-of-day, LOD/streaming budgets, prop density, reflections, ACES tonemapping, blended animation, and diegetic HUD against 2026 new-gen open-world technical and art-direction craft standards, and explicitly not against low-poly, blocky, or basic browser baselines (such as Roblox, Minecraft, or Krunker). |
| `game-tactical-coop` | `game` | Original assets only. Benchmarks silhouette readability, figure-ground contrast, crisp PBR materials, directional VFX/hit-telegraphs, sightline clarity, minimal tactical HUD, and locked high-FPS frame pacing against 2026 new-gen tactical co-op craft standards, and explicitly not against low-poly, blocky, or basic browser baselines (such as Roblox, Minecraft, or Krunker). |
| `game-polish` | `game` | Original assets only. Benchmarks camera feel, post-processing, animation responsiveness, audio-visual feedback, and menu polish against 2026 new-gen game craft standards, and explicitly not against low-poly, blocky, or basic browser baselines (such as Roblox, Minecraft, or Krunker). |
| `clean-ui` | `web_app` | 2026 editorial/minimal typography hierarchy, disciplined spacing and alignment, WCAG AA contrast, zero neon gradient clutter, and crisp empty, loading, and error states. |
| `app-ui-2026` | `web_app` | Responsive desktop and mobile breakpoints, `>= 44px` touch targets, clear hover and focus-visible rings, a restrained single-accent neutral palette, and zero horizontal overflow. |
| `security-hardened` | `engineering` | Auth and ownership enforcement on every route/tool, strict input validation, zero secret/token leaks in logs or responses, origin/CSRF checks, and safe file/URL handling. |
| `bot-safety` | `engineering` | Permission and role checks, per-user/guild cooldowns, idempotent handlers, reconnect and rate-limit resilience, zero token logging, and invalid-input recovery. |

---

## Reference Files (`.praxloop/references/`), Before/After & Visual Anti-Cheat

- **Local-Only Reference Files (`.praxloop/references/`):** Created automatically during `npx praxloop init`, `start_project`, and `submit_discovery` if absent (never deleting existing files). Place up to **25 local files** in `.praxloop/references/` across images (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.svg`, `.avif` up to 25 MB), videos (`.mp4`, `.webm`, `.mov`, `.mkv` up to 250 MB), and documents (`.txt`, `.md`, `.pdf`, `.json` up to 25 MB). Agents scan and read `.praxloop/references/` locally across discovery, blueprint, `PHASE_2B_VISUAL_REVIEW`, and `PHASE_4_LOOP_IMPROVEMENT` (compute hashes with `npx praxloop hash`). Reference files stay strictly on disk and are never uploaded to Praxloop servers; traversal (`..`), `.env*`, `.git/`, and script/executable paths are rejected.
- **P0/P1 Bug-Fix Regression Proof & Anti-Deletion:** `submit_bug_fix` requires explicit passing `regression_test_output` on `P0` and `P1` bugs (`P2` and `P3` remain backward-compatible) and rejects fixes that delete, `.skip`, or comment out the broken path instead of fixing the root cause.
- **Before/After Round Comparison (`previous_round_comparison`):** On Round 2+ (or Cycle 2+) non-displayless visual reviews, `submit_visual_review` requires `previous_round_comparison` (`compared_against`, `improved_items`, `regressed_areas`, and optional `reference_alignment_notes`). Any unresolved `regressed_areas` block `verdict: "approved"` before Round 3.
- **Image Integrity & Read-Only Checks:** Non-displayless visual packs require `inspected_files` objects containing `{ path, size_bytes > 0, sha256 }` (64-char hex), at least **2 distinct `sha256` hashes** when `frames_captured_count >= 3`, and positive `pixel_diff_percent` (`> 0` and `<= 100`) or `changed_pixels_count > 0` whenever `pixel_diff_verified` is `true`. Read-only child CLI tasks must also submit `git_status_before` and `git_status_after` (or `not_a_git_repo: true`) to `submit_task_result` to prove zero unauthorized workspace edits outside `.praxloop/visual-review/` and `.praxloop/loop-evidences/`.
