<p>
  <img src="assets/logo.svg" alt="Praxloop" width="56" height="56" />
</p>

# Praxloop

Keep your coding agent planning, building, testing, and fixing until the product actually runs.

<p>
  <a href="https://registry.modelcontextprotocol.io/v0.1/servers/pro.praxloop%2Fpraxloop/versions/latest"><img src="https://img.shields.io/badge/MCP-Official%20Registry-27272a?style=flat-square&labelColor=111113" alt="MCP Official Registry" /></a>
  <a href="https://glama.ai/mcp/connectors/pro.praxloop/praxloop"><img src="https://glama.ai/mcp/connectors/pro.praxloop/praxloop/badges/score.svg" alt="Praxloop MCP connector score on Glama" width="110" height="20" /></a>
  <a href="https://mcpservers.org/servers/demondevx/praxloop"><img src="https://mcpservers.org/badge.svg" alt="Praxloop on mcpservers.org" /></a>
  <a href="https://mcptry.com/servers/pro.praxloop/praxloop"><img src="https://mcptry.com/badge/pro.praxloop/praxloop" alt="Praxloop on mcptry" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-27272a?style=flat-square&labelColor=111113" alt="License MIT" /></a>
</p>

Praxloop is a free hosted MCP server at `https://praxloop.pro/mcp` with no API key or signup required. Your client supplies the model and editor, while Praxloop manages the plan, verifies builds and real runtime tests, tracks bugs until they are fixed, and gives you a live progress page in your browser.

<p>
  <a href="https://praxloop.pro/demo"><img src="assets/btn-live-demo.svg" alt="Try Live Demo" height="32" /></a>
  <a href="https://cursor.com/install-mcp?name=praxloop&config=eyJ1cmwiOiJodHRwczovL3ByYXhsb29wLnByby9tY3AifQ%3D%3D"><img src="assets/btn-install-cursor.svg" alt="Install in Cursor" height="32" /></a>
  <a href="https://insiders.vscode.dev/redirect/mcp/install?name=praxloop&config=%7B%22type%22%3A%22http%22%2C%22url%22%3A%22https%3A%2F%2Fpraxloop.pro%2Fmcp%22%7D"><img src="assets/btn-install-vscode.svg" alt="Install in VS Code" height="32" /></a>
</p>

<p>
  <a href="https://praxloop.pro">
    <img src="assets/preview.png" alt="Praxloop web portal preview" width="100%" />
  </a>
</p>

### Video Walkthroughs

<table>
  <tr>
    <td width="50%" align="center">
      <a href="https://www.youtube.com/watch?v=r1L3QqOOeCY">
        <img src="https://img.youtube.com/vi/r1L3QqOOeCY/maxresdefault.jpg" alt="Praxloop Introduction and Setup Walkthrough on YouTube" width="100%" />
      </a>
      <br />
      <a href="https://www.youtube.com/watch?v=r1L3QqOOeCY"><strong>1. Praxloop Intro &amp; Setup Walkthrough</strong></a>
    </td>
    <td width="50%" align="center">
      <a href="https://www.youtube.com/watch?v=ted1KPFi3h4">
        <img src="https://img.youtube.com/vi/ted1KPFi3h4/maxresdefault.jpg" alt="Praxloop v1.5+ Update Walkthrough: Infinite Loop, Multi-CLI Failover, and Auto-Resume" width="100%" />
      </a>
      <br />
      <a href="https://www.youtube.com/watch?v=ted1KPFi3h4"><strong>2. v1.5+ Update: Infinite Loop &amp; Quota Auto-Resume</strong></a>
    </td>
  </tr>
</table>

---

## Quickstart

Connect your client to `https://praxloop.pro/mcp`. No account or API key is needed to start.

### Automatic Setup & Quota-Resilient Runner (`npx praxloop`)

Requires Node.js 22 or newer (zero dependencies):

```bash
npx praxloop init
npx praxloop init --hook
npx praxloop run --auto-approve
npx praxloop status --live
```

The CLI (`0.7.0`) detects installed coding clients (`claude-code`, `claude-desktop`, `cursor`, `vscode`, `antigravity`, `codex`, `gemini`, `opencode`, `windsurf`), creates a `.bak` backup before editing any existing config file, preserves your other MCP servers, cleans stray `.praxloop*.json` variants and archives `.praxloop-old*.json` files into `.praxloop/confighistory/`, creates `.praxloop/references/`, appends `.praxloop.json`, `.praxloop-old*.json`, and `.praxloop/` to `.gitignore`, and verifies a live `POST https://praxloop.pro/mcp` handshake (`22` tools ready) before printing a 1-line starter prompt. Passing `--hook` (or `--global-hook`) installs a zero-dependency Claude Code `Stop` hook so active builds keep running across turns.

Use `npx praxloop run` as a quota-resilient local supervisor for both normal builds and Infinite Loop projects. On interactive TTY terminals, CLI `0.7.0` renders a zero-dependency live ANSI status box showing your project, phase, cycle, CLI failover rail (`claude [cooldown] -> codex [active]`), live ticking cooldown countdown with wake-lock indicator during sleep, and elapsed run time (falling back cleanly to plain lines on non-TTY pipes, `--plain`, or `--json`, and never printing `project_token`). It reads `.praxloop.json`, picks up your saved `AWAITING_USER_SETUP` settings (`enabled_clis`, `cli_role_mapping`, `infinite_loop`, `visual_review`, `checkpoints_mode`, custom rules, and rule packs), automatically promotes GUI-only or `chat_only` projects when resumed locally with `--agents` / `--auto-approve` while keeping the host CLI included in `enabled_clis`, requires explicit local opt-in (`--auto-approve`, `PRAXLOOP_AUTO_APPROVE=1`, or interactive confirmation) before passing skip-permission flags, injects temporary `PATH` guard shims blocking unattended `git push`, `gh`, `npm publish`, and `cargo publish` across all 6 CLIs (`claude`, `codex`, `cursor-agent`, `agy`, `gemini`, `opencode`), fails over immediately when a plan hits a usage limit (preferring MCP-configured fallbacks), sleeps with an OS wake-lock (`--keep-awake`) until the parsed reset time (+ 60s buffer) while polling Praxloop every 60s so dashboard `Pause` or `.praxloop/stop` takes effect right away, resumes from the exact phase and milestone automatically, and prints a clean Morning / Exit Summary on exit (without exposing `project_token`). Use `npx praxloop status --live` to inspect live phase, cycle, flags, and cooldown status without writing mutable state into `.praxloop.json` or printing `project_token`. Other commands include `npx praxloop doctor`, `npx praxloop prefs`, `npx praxloop tail`, `npx praxloop hash`, `npx praxloop clean`, `npx praxloop open`, `npx praxloop status`, and `npx praxloop check`. See [cli/README.md](cli/README.md) for all flags.

### Claude Code

```bash
claude mcp add --transport http --scope user praxloop https://praxloop.pro/mcp
```

Or install directly via Claude Code's native plugin marketplace inside Claude Code:

```text
/plugin marketplace add demondevx/praxloop
/plugin install praxloop
```

### Cursor

<p>
  <a href="https://cursor.com/install-mcp?name=praxloop&config=eyJ1cmwiOiJodHRwczovL3ByYXhsb29wLnByby9tY3AifQ%3D%3D"><img src="assets/btn-install-cursor.svg" alt="Install in Cursor" height="32" /></a>
</p>

Or create `.cursor/mcp.json` in your repository root (or `~/.cursor/mcp.json` globally):

```json
{
  "mcpServers": {
    "praxloop": {
      "url": "https://praxloop.pro/mcp"
    }
  }
}
```

### VS Code

<p>
  <a href="https://insiders.vscode.dev/redirect/mcp/install?name=praxloop&config=%7B%22type%22%3A%22http%22%2C%22url%22%3A%22https%3A%2F%2Fpraxloop.pro%2Fmcp%22%7D"><img src="assets/btn-install-vscode.svg" alt="Install in VS Code" height="32" /></a>
  <a href="https://insiders.vscode.dev/redirect/mcp/install?name=praxloop&config=%7B%22type%22%3A%22http%22%2C%22url%22%3A%22https%3A%2F%2Fpraxloop.pro%2Fmcp%22%7D&quality=insiders"><img src="assets/btn-install-vscode-insiders.svg" alt="Install in VS Code Insiders" height="32" /></a>
</p>

Or run `npx praxloop init --client vscode` (or create `.vscode/mcp.json` in your repository root):

```json
{
  "servers": {
    "praxloop": {
      "type": "http",
      "url": "https://praxloop.pro/mcp"
    }
  }
}
```

### Antigravity

Install directly from GitHub via the Antigravity CLI:

```bash
agy plugin install https://github.com/demondevx/praxloop
```

Or add to `mcp_config.json` and click **Refresh** in the MCP Servers panel:

```json
{
  "mcpServers": {
    "praxloop": {
      "serverUrl": "https://praxloop.pro/mcp"
    }
  }
}
```

### Claude Desktop

Add `https://praxloop.pro/mcp` under **Settings -> Connectors -> Add custom connector**, or use `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "praxloop": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://praxloop.pro/mcp"]
    }
  }
}
```

### OpenCode

```bash
npx praxloop init --client opencode
```

Or add `praxloop` under `mcp` in `~/.config/opencode/opencode.json`:

```json
{
  "mcp": {
    "praxloop": {
      "type": "remote",
      "url": "https://praxloop.pro/mcp",
      "enabled": true
    }
  }
}
```

### Windsurf

```bash
npx praxloop init --client windsurf
```

Or add `praxloop` under `mcpServers` in `~/.codeium/windsurf/mcp_config.json`:

```json
{
  "mcpServers": {
    "praxloop": {
      "serverUrl": "https://praxloop.pro/mcp"
    }
  }
}
```

### ChatGPT / OpenAI

Add `https://praxloop.pro/mcp` in **Settings -> Connectors** (Authentication: `None`), or pass it in the OpenAI Responses API:

```json
{
  "type": "mcp",
  "server_label": "praxloop",
  "server_url": "https://praxloop.pro/mcp",
  "require_approval": "never"
}
```

Once connected, run the `praxloop_build` prompt or ask your agent to start a Praxloop project for your goal.

---

## How the Loop Works

```mermaid
flowchart LR
  Start["Start"] --> Setup["Setup (1-by-1 + confirmations + infinite_loop)"]
  Setup --> Plan["Scan or Plan"]
  Plan -.->|"Optional"| Prep["Prep (Skills & Research)"]
  Prep -.-> Blueprint["Blueprint"]
  Plan --> Blueprint
  Blueprint -.->|"Optional (2+ CLIs, max 3 rounds)"| Review["Plan Review"]
  Review -.->|"Changes"| Blueprint
  Review -.->|"Approved"| Build["Build"]
  Blueprint --> Build
  Build --> Verify["Live Verify"]
  Verify -->|"Fail"| Fix["Fix & Re-verify"]
  Fix --> Verify
  Verify -->|"All passed (v2 visual/bot)"| Visual["Visual Review (max 3 rounds)"]
  Visual -->|"Changes requested"| Build
  Visual -->|"Approved / max rounds / unverified"| Audit["Final Audit"]
  Verify -->|"All passed (v1 / non-visual)"| Audit
  Audit -.->|"Optional UAT (infinite_loop = false)"| UAT["User Sign-Off"]
  UAT -.-> Done["Done"]
  Audit -->|"infinite_loop = false"| Done
  Audit -->|"infinite_loop = true"| LoopImp["Loop Improvements (PHASE_4_LOOP_IMPROVEMENT)"]
  LoopImp -->|"Append C(N)-M1 milestones"| Build
  Build -->|"Missing secret"| Pause["Pause"]
  Pause -->|"Env vars set"| Resume["Resume"]
  Resume --> Build
  Done -->|"User feedback"| Reopen["report_bug"]
  Reopen --> Fix
  Done -.->|"control_project new_cycle (same view_id)"| Blueprint
```

1. **Scan or Plan:** Inspects your workspace first. If complete specs already exist, Praxloop moves straight to building; otherwise it guides your agent to write requirements (`REQ-001`, `REQ-002`, etc.), milestones, and a test plan.
2. **Build:** Checks that the active milestone implements every linked requirement, compiles cleanly, passes type checks and tests, and leaves no unfinished stubs or skipped tests.
3. **Live Verify:** Runs the project for real and checks observed output, logs, and project-type assertions (browser DOM checks, canvas output, bot handlers, or HTTP/CLI responses).
4. **Fix & Re-verify:** Failed checks open tracked bugs. A bug only closes after a fix passes live re-verification, and repeated failures require proving the root cause.
5. **Pause & Resume on Secrets:** Milestones that require your own API keys or bot tokens wait until all offline milestones finish. Secrets stay strictly in your local environment.
6. **Reopen Anytime:** After completion, call `report_bug` on the same project to request UI, graphics, or behavior changes on the same progress URL.

### Optional Stages & Controls (v1.1.0 - v1.2.0)

- **1-by-1 Initial Setup (`AWAITING_USER_SETUP`):** Asked only on a new project's initial prompt (never on resume, bug fixes, or reopen). Choose `Deny`, `Allow`, `Always allow`, or `Always deny` per question. `Always allow` and `Always deny` are written locally to `~/.praxloop-prefs.json` with no login and zero remote preference storage. When `user_rules` is allowed interactively, setup adds a plain-text `user_rules_input` confirmation step (add, remove by number, `keep as is`, or `none`). When multi-CLI is enabled, setup adds `cli_role_mapping`, a plain-text `cli_role_assignment` confirmation step (when 2 or more CLIs are available, marking `coding` as Programmer vs read-only roles and choosing `cli_auto_approve`), and `plan_review`. The final setup question is `infinite_loop` (default `false`).
- **Prep Phase (`PHASE_0B_PREP`):** Runs strictly on your machine via `submit_prep`. Supports 2-step local and GitHub skill discovery (Praxloop ranks candidates and adopts **15 to 20** skills combining local `.md` files and installed GitHub skills when `github_skills` is allowed, with a documented `tiny_project_exception` for tiny single-file projects; plain Markdown skills install locally automatically, and when `infinite_loop` is active all selected skills auto-install without pausing for confirmation) and host-browser research across articles, docs, and Reddit (unavailable web or Reddit access is skipped silently and logged under `Skipped Steps`).
- **Cross-CLI Plan Review (`PHASE_1B_PLAN_REVIEW`):** Optional read-only blueprint review after planning for up to 3 rounds (`CLI 1 -> CLI 2 -> CLI 3 if available -> back to CLI 1`, up to 2 reviewers distinct from the lead CLI). Exits early when all responding reviewers approve, stops at round 3 with remaining notes kept, skips blocked or expired reviewers automatically, and skips silently when fewer than 2 CLIs are enabled.
- **Real-Time Visual Review (`PHASE_2B_VISUAL_REVIEW`):** Runs right before `PHASE_3_FINAL_AUDIT` on `v2` visual and bot projects (`web_saas`, `game_2d`, `game_3d`, `mobile_desktop`, `bot_automation`) via `submit_visual_review`. Agents launch the real browser, native executable, or live bot, inspect local burst screenshots under `.praxloop/visual-review/round-N/` (or `.praxloop/loop-evidences/cycle-N/visual-round-R/` in Cycle 2+), score 2D/3D game graphics across 7 categories (`1..10`), and run up to 3 rounds with optional read-only reviewer CLIs. Displayless cloud sandboxes fall back honestly to `unverified_no_display` with an explicit reason (never `approved`).
- **Loop Improvements / Infinite Loop (`PHASE_4_LOOP_IMPROVEMENT`):** Optional continuous-improvement mode asked last in setup (default `false`). Disclaimer: *Enabling Infinite Loop allows the agent to continuously improve and iterate on the project without automatically stopping. The process will continue until manually interrupted by the user and may consume a significant number of tokens and resources. Note: Praxloop will never stop the loop on its own, but your host app (such as Claude, Cursor, or Codex) may still pause if you hit your plan's rate limit or a chat's context limit; resuming or saying "continue" will pick up right where it left off.* When enabled, passing `PHASE_3_FINAL_AUDIT` skips UAT and `PRODUCTION_COMPLETE`, enters `PHASE_4_LOOP_IMPROVEMENT` (`submit_loop_improvement`), audits strictly inside project boundaries, appends `C{N}-M1` milestones on the same `project_token` and `view_id`, and prunes oldest `DONE` tasks and `CLOSED` bugs from prior cycles.
- **Mid-Loop Control (`control_project`):** Adjust an active project at any point (directly or via natural-language `praxloop_resume` instructions) to pause, continue, start a follow-up cycle on the same `view_id` (`action: "new_cycle"` with optional `goal_update` and `rescan`), re-run setup (`action: "reset_setup"` with optional `rerun_prep: true`), update rules or model routing, change checkpoints, reset a task lease, configure CLIs, enable `plan_review`, `visual_review`, `infinite_loop`, `reasoning`, `skills`, `research`, or `prep` (`action: "use"`), or skip any of the 9 optional features (`skills`, `research`, `prep`, `plan_review`, `visual_review`, `infinite_loop`, `uat`, `multi_cli`, `reasoning`). Live verification, bug-fix loops, and final audit cannot be skipped.
- **Optional Final Sign-Off (`AWAITING_USER_ACCEPTANCE`):** When UAT checkpoints are enabled (`uat` or `blueprint_and_uat`) and `infinite_loop` is off, passing the final audit pauses for `approve_final_delivery` so you can accept the build or request changes that reopen the bug-fix loop.

### Release History (`v1.0.0 - v1.9.0`)

For detailed release notes covering Infinite Loop endurance, multi-CLI sync and failover, `ui://praxloop/tracker.html`, `.praxloop/references/`, starter rule packs, Git checkpoints, owner controls, and CLI `0.7.0` security and performance updates, see [CHANGELOG.md](CHANGELOG.md).

---

## What Praxloop Covers

| Capability | Details |
| :--- | :--- |
| **8 Project Types** | **7 specialized check packs + General Projects & Custom Workflows fallback:** Web/SaaS (`web_saas`), 2D games (`game_2d`), 3D games (`game_3d`), Discord/Telegram/Slack/WhatsApp bots (`bot_automation`), backend APIs (`backend_api`), mobile/desktop apps (`mobile_desktop`), CLI/libraries (`cli_library`), and `general` (**General Projects & Custom Workflows** covering video creation/editing with HyperFrames, Remotion, or FFmpeg, automation pipelines, data/ML, and custom workflows). |
| **Live Progress & Screenshots** | Every project gets a read-only URL (`https://praxloop.pro/p/:viewId`) with 5 organized tabs (`Overview`, `Activity & Logs`, `Docs & Setup`, `Workers & Tasks`, `Bugs`), rendered Markdown specs, live auto-refresh, and a public lookup page at `https://praxloop.pro/p/`. In Cycle 1, attach optional compressed screenshots (PNG, JPEG, or WebP, max 120 KB each, up to 2 per call, 12 max per project) on milestones, bugs, fixes, visual review, and final audit (on `v2` visual packs, non-chat clients include at least 1 screenshot, `local_evidence_paths`, or `screenshot_unavailable_reason` of at least 10 characters). For Loop Improvements (`PHASE_4_LOOP_IMPROVEMENT` and Infinite Loop Cycle 2+), screenshots are saved locally under `.praxloop/loop-evidences/` and only safe workspace-relative paths (`local_evidence_paths`) are stored and displayed. |
| **Reopen & Follow-Up Cycles** | Call `report_bug` after `PRODUCTION_COMPLETE` to reopen the fix-and-verify loop for polish or defects, or call `control_project` (`action: "new_cycle"`) to plan a new enhancement cycle on the same `project_token` and `view_id`. |
| **Resume Anywhere** | Writes a single flat 5-field `.praxloop.json` (`project_token`, `view_id`, `live_dashboard_url`, `endpoint`, `domain_pack`) in your project root (with `.praxloop.json`, `.praxloop-old*.json`, and `.praxloop/` added to `.gitignore`, and `.praxloop/confighistory/` storing any archived configs) so you can continue after a chat reset or switch between Claude Code, Cursor, Antigravity, OpenCode, Windsurf, Codex, Gemini CLI, Claude Desktop, and ChatGPT using `get_next_step` (`resume_brief`) or `praxloop_resume`. |
| **Optional Dashboard** | Sign in at `https://praxloop.pro/auth` with Google, GitHub, or email and password, then paste your private `project_token` to save projects beyond the 30-day anonymous cleanup window. Claimed projects default to **Private** (`is_private: true`) with Current Project Settings, an expanded Owner Controls panel (`Start/Stop Infinite Loop`, `Pause`, `Resume`, `Approve`, `Start New Cycle`, `Reset Setup`, rule pack toggles, `Visual Review` and `Checkpoints Mode` controls, `Queue note for agent` with cancel, `Private link` toggle, and one-click `Rotate Project Token`), Markdown export (`Export .md`), typed-confirmation `Delete`, and optional encrypted Discord/Slack webhooks. |
| **Git Checkpoints & Rule Packs** | Track verified `git_commit_sha` / `git_tag` checkpoints (up to 50) with `new_cycle` `rollback_to_sha` / `rollback_to_tag` guidance, stuck-loop `strategy_reset` recovery, `.praxloop/references/` visual benchmarks, and 7 starter rule packs (`game-open-world`, `game-tactical-coop`, `game-polish`, `clean-ui`, `app-ui-2026`, `security-hardened`, `bot-safety`). |
| **User Rules & Reasoning** | Add up to 30 custom rules (200 chars each) inline or via `.praxloop-rules.md` / `.praxloop-rules.json` (objective checks for forbidden terms, required files, and no Unicode em/en dashes, plus subjective `must` checklists). Optionally require structured `reasoning` (`why_this_approach`, `alternatives_considered`, `tradeoffs`). |
| **Tighter `v2` Verification** | Requires non-empty `build_output` and `tests_output` on local/sandbox builds, per-requirement `req_checks` on live verification and final audit, and written `security_evidence`, `performance_evidence`, and `error_handling_evidence` on `submit_final_audit`. |
| **Multi-CLI Task Board & Role Permissions** | Coordinates disjoint tasks across 6 allowlisted local CLIs (`claude`, `codex`, `cursor-agent`, `agy`, `gemini`, `opencode`) with `assign_tasks`, `claim_next_task`, `submit_task_result`, `praxloop_worker`, `praxloop://project/{token}/tasks`, explicit opt-in `cli_auto_approve` (off by default), and atomic 15-minute expiring leases with fallback. The host CLI always keeps full permission; only child CLIs assigned to `coding` (Programmer) may edit host-assigned `owned_files`, while `research`, `docs`, `architecture`, `ui_design`, `qa_audit`, and all review tasks (`__PLAN_REVIEW__`, `__VISUAL_REVIEW__`, `__LOOP_IMPROVEMENT__`) are strictly read-only (`touched_files: []`). GUI-only clients (`claude_desktop`, `chatgpt`) are skipped silently. |

---

## Documentation

### Client Setup Guides
- Claude Code: [docs/claude-code.md](docs/claude-code.md) | [praxloop.pro/for/claude-code](https://praxloop.pro/for/claude-code)
- Cursor: [docs/cursor.md](docs/cursor.md) | [praxloop.pro/for/cursor](https://praxloop.pro/for/cursor)
- VS Code: [docs/vscode.md](docs/vscode.md) | [praxloop.pro/for/vscode](https://praxloop.pro/for/vscode)
- Antigravity: [docs/antigravity.md](docs/antigravity.md) | [praxloop.pro/for/antigravity](https://praxloop.pro/for/antigravity)
- OpenCode: [docs/opencode.md](docs/opencode.md) | [praxloop.pro/for/opencode](https://praxloop.pro/for/opencode)
- Windsurf: [docs/windsurf.md](docs/windsurf.md) | [praxloop.pro/for/windsurf](https://praxloop.pro/for/windsurf)
- Codex CLI: [docs/codex.md](docs/codex.md) | [praxloop.pro/for/codex](https://praxloop.pro/for/codex)
- Gemini CLI: [docs/gemini-cli.md](docs/gemini-cli.md) | [praxloop.pro/for/gemini-cli](https://praxloop.pro/for/gemini-cli)
- Claude Desktop: [docs/claude-desktop.md](docs/claude-desktop.md) | [praxloop.pro/for/claude-desktop](https://praxloop.pro/for/claude-desktop)
- ChatGPT / OpenAI: [docs/chatgpt.md](docs/chatgpt.md) | [praxloop.pro/for/chatgpt](https://praxloop.pro/for/chatgpt)

### Reference & Policies
- [Interactive Live Demo](https://praxloop.pro/demo) | [Intro Video](https://www.youtube.com/watch?v=r1L3QqOOeCY) | [v1.5+ Walkthrough Video](https://www.youtube.com/watch?v=ted1KPFi3h4)
- [Report a Bug or Request a Feature](https://github.com/demondevx/praxloop/issues/new/choose)
- [Starter Prompts](examples/starter-prompts.md) | [Example Rules File](examples/praxloop-rules.example.md)
- [Commands Reference](commands.md) | [praxloop.pro/docs/commands](https://praxloop.pro/docs/commands)
- [MCP Tools, Prompts, and Resources](docs/tools.md) | [praxloop.pro/docs](https://praxloop.pro/docs)
- [Project Types and Runtime Checks](docs/domain-packs.md)
- [Official MCP Registry (`pro.praxloop/praxloop`)](https://registry.modelcontextprotocol.io/v0.1/servers/pro.praxloop%2Fpraxloop/versions/latest)
- [Glama MCP Directory (`pro.praxloop/praxloop`)](https://glama.ai/mcp/connectors/pro.praxloop/praxloop)
- [System Status](https://praxloop.pro/status) | [Security & Trust Center](https://praxloop.pro/security) | [Privacy Policy](https://praxloop.pro/privacy) | [Terms of Service](https://praxloop.pro/terms)
- [Contributing](CONTRIBUTING.md) | [Security Policy](SECURITY.md) | [Changelog](CHANGELOG.md)

---

## FAQ

**Does Praxloop need an API key?**
No. Connect directly to `https://praxloop.pro/mcp` for free. Your own coding client provides the model and executes commands locally.

**Do you store my source code or API keys?**
Praxloop only stores the specs, milestones, requirement statuses, bug notes, verification logs, and optional screenshots your client explicitly sends. Never pass API keys, passwords, or bot tokens to Praxloop; keep them strictly in your local environment and add `.praxloop.json` to `.gitignore`.

**How long are anonymous projects kept?**
Empty unclaimed anonymous projects still in Step-1 setup (`AWAITING_USER_SETUP` with `0` milestones) are cleaned up after 24 hours of inactivity, while active unsaved anonymous projects with milestones are removed automatically after 30 days of inactivity. Sign in at `https://praxloop.pro/auth` and claim a project with its `project_token` to keep it in your dashboard; claimed projects default to Private (`is_private: true`) until you choose to make the tracker link shareable.

**Where is the server source code?**
This repository holds public documentation, setup guides, issue tracking, and reference examples for `https://praxloop.pro`. The hosted server implementation is maintained privately.

**Where are my setup preferences stored?**
When you pick `Always allow` or `Always deny` during the 1-by-1 setup interview, your client saves those choices (along with any saved `detected_clis`, `enabled_clis`, role mappings, or model routing) locally in `~/.praxloop-prefs.json`. No account is needed and zero preference files are stored on Praxloop servers.

**Does Praxloop run skills, web searches, or child CLIs on its servers?**
No. Skill discovery and installation, host-browser research, CLI detection, and child CLI execution all run strictly on your own machine. Praxloop exposes a stateless `POST /mcp` endpoint (`22` tools, `4` prompts, `5` read-only resource templates, and `1` read-only MCP App resource `ui://praxloop/tracker.html`) and only validates the metadata your client sends.

Questions or deletion requests: `support@praxloop.pro`.
