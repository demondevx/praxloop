# Project Types and Runtime Checks

Praxloop supports **8 project types** (`domain_pack`). When you omit `domain_pack` in `start_project`, Praxloop picks the closest match automatically from your goal, stack, and files.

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
| `general` | Scripts, utilities, and anything outside the specialized categories above |

---

## Planning Documents

Every project starts with five core planning docs:

- `PRD`: Product scope and numbered requirements (`REQ-001`, `REQ-002`, ...) with measurable acceptance criteria
- `TRD`: Technical design and dependencies
- `ARCHITECTURE`: System layout and component boundaries
- `MILESTONE_PLAN`: Ordered build milestones linked to requirements
- `LIVE_TEST_PLAN`: Concrete runtime checks to run on each milestone

Three additional document types are supported when applicable: `EXISTING_AUDIT` (codebase audit notes from discovery), `SKILLS_PLAN` (selected skills from `PHASE_0B_PREP`, capped at 16 KB), and `RESEARCH_BRIEF` (web research sources and takeaways from `PHASE_0B_PREP`, capped at 16 KB).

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
  "input_flows_tested": ["move_and_collide", "score_and_restart"]
}
```
Checks non-blank rendering, positive frame rate, at least two real gameplay input flows, and zero console or renderer errors.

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

New projects created via the standard `v2` flow in `v1.1.0` apply stricter verification gates (projects started with `skip_setup_questions: true` and without `setup.plan_review: true` stay on the legacy `v1` workflow):

- **Build and test output:** On `local_coding_agent` and `cloud_sandbox` environments, `submit_milestone_build` requires non-empty `build_output` and `tests_output` (at least 5 characters each).
- **Per-requirement checks (`req_checks`):** `submit_live_verification` requires one `{ req_code, passed, observed }` entry (with `observed` at least 10 characters and no duplicate codes) for every requirement linked to the active milestone, including in `chat_only` mode. `submit_final_audit` expects `req_checks` covering every requirement in the project.
- **Visual-pack screenshots:** On visual project types (`web_saas`, `game_2d`, `game_3d`, `mobile_desktop`), non-`chat_only` clients must attach at least 1 compressed screenshot (PNG, JPEG, or WebP, max 120 KB decoded each, up to 2 per call, 4 per bug, 12 max per project; SVG is rejected) or supply `screenshot_unavailable_reason` (at least 10 characters) during `LIVE_ACTION_VERIFICATION` and `submit_final_audit`. Once a project reaches the 12-screenshot cap, the requirement is waived automatically and logged under `Skipped Steps`. Non-visual packs accept screenshots optionally.
- **Final audit evidence:** `submit_final_audit` accepts optional `screenshots` (or `screenshot_unavailable_reason` on visual packs) and requires written `security_evidence`, `performance_evidence`, and `error_handling_evidence` (at least 15 characters each).
- **Optional final sign-off:** When `checkpoints_mode` is `uat` or `blueprint_and_uat`, passing `submit_final_audit` pauses at `AWAITING_USER_ACCEPTANCE` until `approve_final_delivery` confirms acceptance or returns `changes_requested` to reopen the bug-fix loop.
