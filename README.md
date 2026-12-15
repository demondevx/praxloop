<p>
  <img src="assets/logo.svg" alt="Praxloop" width="56" height="56" />
</p>

# Praxloop

Keep your coding agent planning, building, testing, and fixing until the product actually runs.

<p>
  <a href="https://registry.modelcontextprotocol.io/v0.1/servers/pro.praxloop%2Fpraxloop/versions/latest"><img src="https://img.shields.io/badge/MCP-Official%20Registry-27272a?style=flat-square&labelColor=111113" alt="MCP Official Registry" /></a>
  <a href="https://glama.ai/mcp/connectors/pro.praxloop/praxloop"><img src="https://glama.ai/mcp/connectors/pro.praxloop/praxloop/badges/score.svg" alt="Praxloop MCP connector score on Glama" width="110" height="20" /></a>
  <a href="https://praxloop.pro"><img src="https://img.shields.io/badge/Price-Free%20%2F%20No%20API%20Key-27272a?style=flat-square&labelColor=111113" alt="Price Free / No API Key" /></a>
  <a href="#quickstart"><img src="https://img.shields.io/badge/Clients-Claude%2C%20Cursor%2C%20Antigravity%2C%20ChatGPT-27272a?style=flat-square&labelColor=111113" alt="Supported Clients" /></a>
  <a href="https://praxloop.pro"><img src="https://img.shields.io/badge/Website-praxloop.pro-27272a?style=flat-square&labelColor=111113" alt="Website praxloop.pro" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-27272a?style=flat-square&labelColor=111113" alt="License MIT" /></a>
</p>

Praxloop is a free hosted MCP server at `https://praxloop.pro/mcp` with no API key or signup required. Your client supplies the model and editor, while Praxloop manages the plan, verifies builds and real runtime tests, tracks bugs until they are fixed, and gives you a live progress page in your browser.

<p>
  <a href="https://praxloop.pro">
    <img src="assets/preview.png" alt="Praxloop web portal preview" width="100%" />
  </a>
</p>

---

## Quickstart

Connect your client to `https://praxloop.pro/mcp`. No account or API key is needed to start.

### Claude Code

```bash
claude mcp add --transport http --scope user praxloop https://praxloop.pro/mcp
```

### Cursor

Create `.cursor/mcp.json` in your repository root (or `~/.cursor/mcp.json` globally):

```json
{
  "mcpServers": {
    "praxloop": {
      "url": "https://praxloop.pro/mcp"
    }
  }
}
```

### Antigravity

Add to `mcp_config.json` and click **Refresh** in the MCP Servers panel:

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
  Start["Start"] --> Setup["Setup (optional 1-by-1)"]
  Setup --> Plan["Scan or Plan"]
  Plan -.->|"Optional"| Prep["Prep (Skills & Research)"]
  Prep -.-> Blueprint["Blueprint"]
  Plan --> Blueprint
  Blueprint -.->|"Optional (2+ CLIs, max 3 rounds)"| Review["Plan Review"]
  Review -.->|"Changes"| Blueprint
  Review -.->|"Approved"| Build["Build"]
  Blueprint --> Build
  Build --> Verify["Live Verify"]
  Verify -->|"Pass"| Audit["Final Audit"]
  Audit -.->|"Optional UAT"| UAT["User Sign-Off"]
  UAT -.-> Done["Done"]
  Audit --> Done
  Verify -->|"Fail"| Fix["Fix & Re-verify"]
  Fix --> Verify
  Build -->|"Missing secret"| Pause["Pause"]
  Pause -->|"Env vars set"| Resume["Resume"]
  Resume --> Build
  Done -->|"User feedback"| Reopen["report_bug"]
  Reopen --> Fix
```

1. **Scan or Plan:** Inspects your workspace first. If complete specs already exist, Praxloop moves straight to building; otherwise it guides your agent to write requirements (`REQ-001`, `REQ-002`, etc.), milestones, and a test plan.
2. **Build:** Checks that the active milestone implements every linked requirement, compiles cleanly, passes type checks and tests, and leaves no unfinished stubs or skipped tests.
3. **Live Verify:** Runs the project for real and checks observed output, logs, and project-type assertions (browser DOM checks, canvas output, bot handlers, or HTTP/CLI responses).
4. **Fix & Re-verify:** Failed checks open tracked bugs. A bug only closes after a fix passes live re-verification, and repeated failures require proving the root cause.
5. **Pause & Resume on Secrets:** Milestones that require your own API keys or bot tokens wait until all offline milestones finish. Secrets stay strictly in your local environment.
6. **Reopen Anytime:** After completion, call `report_bug` on the same project to request UI, graphics, or behavior changes on the same progress URL.

### Optional Stages & Controls (v1.1.0)

- **1-by-1 Initial Setup (`AWAITING_USER_SETUP`):** Asked only on a new project's initial prompt (never on resume, bug fixes, or reopen). Choose `Deny`, `Allow`, `Always allow`, or `Always deny` per question. `Always allow` and `Always deny` are written locally to `~/.praxloop-prefs.json` with no login and zero remote preference storage. When multi-CLI is enabled, setup adds a `cli_role_mapping` step, plus a `plan_review` step when 2 or more CLIs are available.
- **Prep Phase (`PHASE_0B_PREP`):** Runs strictly on your machine via `submit_prep`. Supports 2-step local and GitHub skill discovery (Praxloop ranks candidates and picks up to 5; plain Markdown skills install locally automatically, while skills with executable install scripts pause for confirmation) and host-browser research across articles, docs, and Reddit (unavailable web or Reddit access is skipped silently and logged under `Skipped Steps`).
- **Cross-CLI Plan Review (`PHASE_1B_PLAN_REVIEW`):** Optional read-only blueprint review after planning for up to 3 rounds (`CLI 1 -> CLI 2 -> CLI 3 if available -> back to CLI 1`, up to 2 reviewers distinct from the lead CLI). Exits early when all responding reviewers approve, stops at round 3 with remaining notes kept, skips blocked or expired reviewers automatically, and skips silently when fewer than 2 CLIs are enabled.
- **Mid-Loop Control (`control_project`):** Adjust an active project at any point (directly or via natural-language `praxloop_resume` instructions) to pause, continue, update rules or model routing, change checkpoints, reset a task lease, configure CLIs, enable `plan_review`, or skip any of the 7 optional features (`skills`, `research`, `prep`, `plan_review`, `uat`, `multi_cli`, `reasoning`). Live verification, bug-fix loops, and final audit cannot be skipped.
- **Optional Final Sign-Off (`AWAITING_USER_ACCEPTANCE`):** When UAT checkpoints are enabled (`uat` or `blueprint_and_uat`), passing the final audit pauses for `approve_final_delivery` so you can accept the build or request changes that reopen the bug-fix loop.

---

## What Praxloop Covers

| Capability | Details |
| :--- | :--- |
| **8 Project Types** | Web/SaaS (`web_saas`), 2D games (`game_2d`), 3D games (`game_3d`), Discord/Telegram/Slack/WhatsApp bots (`bot_automation`), backend APIs (`backend_api`), mobile/desktop apps (`mobile_desktop`), CLI/libraries (`cli_library`), and general software (`general`). |
| **Live Progress & Screenshots** | Every project gets a read-only URL (`https://praxloop.pro/p/:viewId`) showing specs, milestones, requirements, bugs, and verification logs. Attach optional compressed screenshots (PNG, JPEG, or WebP, max 120 KB each, up to 2 per call, 12 max per project) on milestones, bugs, fixes, and final audit. On `v2` visual packs (`web_saas`, `game_2d`, `game_3d`, `mobile_desktop`), non-chat clients must include at least 1 screenshot or a `screenshot_unavailable_reason` (at least 10 characters) on live verification and final audit until the 12-screenshot cap is reached. |
| **Reopen Finished Projects** | Call `report_bug` after a project reaches `PRODUCTION_COMPLETE` to reopen the fix-and-verify loop for polish, layout fixes, or new defects without losing history. |
| **Resume Anywhere** | Writes a small `.praxloop.json` file in your project root so you can continue after a chat reset or switch between Claude Code, Cursor, Antigravity, Claude Desktop, and ChatGPT using `get_next_step` or `praxloop_resume`. |
| **Optional Dashboard** | Sign in at `https://praxloop.pro/auth` with Google, GitHub, or email and password, then paste your private `project_token` to save projects beyond the 30-day anonymous cleanup window. |
| **User Rules & Reasoning** | Add up to 30 custom rules (200 chars each) inline or via `.praxloop-rules.md` / `.praxloop-rules.json` (objective checks for forbidden terms, required files, and no Unicode em/en dashes, plus subjective `must` checklists). Optionally require structured `reasoning` (`why_this_approach`, `alternatives_considered`, `tradeoffs`). |
| **Tighter `v2` Verification** | Requires non-empty `build_output` and `tests_output` on local/sandbox builds, per-requirement `req_checks` on live verification and final audit, and written `security_evidence`, `performance_evidence`, and `error_handling_evidence` on `submit_final_audit`. |
| **Multi-CLI Task Board** | Coordinates disjoint tasks across 5 allowlisted local CLIs (`claude`, `codex`, `cursor-agent`, `agy`, `gemini`) with `assign_tasks`, `claim_next_task`, `submit_task_result`, `praxloop_worker`, `praxloop://project/{token}/tasks`, explicit opt-in `cli_auto_approve` (off by default), and atomic 15-minute expiring leases with fallback. GUI-only clients (`claude_desktop`, `chatgpt`) are skipped silently. |

---

## Documentation

### Client Setup Guides
- Claude Code: [docs/claude-code.md](docs/claude-code.md) | [praxloop.pro/for/claude-code](https://praxloop.pro/for/claude-code)
- Cursor: [docs/cursor.md](docs/cursor.md) | [praxloop.pro/for/cursor](https://praxloop.pro/for/cursor)
- Antigravity: [docs/antigravity.md](docs/antigravity.md) | [praxloop.pro/for/antigravity](https://praxloop.pro/for/antigravity)
- Claude Desktop: [docs/claude-desktop.md](docs/claude-desktop.md) | [praxloop.pro/for/claude-desktop](https://praxloop.pro/for/claude-desktop)
- ChatGPT / OpenAI: [docs/chatgpt.md](docs/chatgpt.md) | [praxloop.pro/for/chatgpt](https://praxloop.pro/for/chatgpt)

### Reference & Policies
- [MCP Tools, Prompts, and Resources](docs/tools.md) | [praxloop.pro/docs](https://praxloop.pro/docs)
- [Project Types and Runtime Checks](docs/domain-packs.md)
- [Official MCP Registry (`pro.praxloop/praxloop`)](https://registry.modelcontextprotocol.io/v0.1/servers/pro.praxloop%2Fpraxloop/versions/latest)
- [Glama MCP Directory (`pro.praxloop/praxloop`)](https://glama.ai/mcp/connectors/pro.praxloop/praxloop)
- [System Status](https://praxloop.pro/status) | [Privacy Policy](https://praxloop.pro/privacy) | [Terms of Service](https://praxloop.pro/terms)
- [Contributing](CONTRIBUTING.md) | [Security Policy](SECURITY.md) | [Changelog](CHANGELOG.md)

---

## FAQ

**Does Praxloop need an API key?**
No. Connect directly to `https://praxloop.pro/mcp` for free. Your own coding client provides the model and executes commands locally.

**Do you store my source code or API keys?**
Praxloop only stores the specs, milestones, requirement statuses, bug notes, verification logs, and optional screenshots your client explicitly sends. Never pass API keys, passwords, or bot tokens to Praxloop; keep them strictly in your local environment and add `.praxloop.json` to `.gitignore`.

**How long are anonymous projects kept?**
Unsaved anonymous projects are removed automatically after 30 days of inactivity. Sign in at `https://praxloop.pro/auth` and claim a project with its `project_token` to keep it in your dashboard.

**Where is the server source code?**
This repository holds public documentation, setup guides, issue tracking, and reference examples for `https://praxloop.pro`. The hosted server implementation is maintained privately.

**Where are my setup preferences stored?**
When you pick `Always allow` or `Always deny` during the 1-by-1 setup interview, your client saves those choices (along with any saved `detected_clis`, `enabled_clis`, role mappings, or model routing) locally in `~/.praxloop-prefs.json`. No account is needed and zero preference files are stored on Praxloop servers.

**Does Praxloop run skills, web searches, or child CLIs on its servers?**
No. Skill discovery and installation, host-browser research, CLI detection, and child CLI execution all run strictly on your own machine. Praxloop exposes a stateless `POST /mcp` endpoint (`20` tools, `4` prompts, `5` read-only resource templates) and only validates the metadata your client sends.

Questions or deletion requests: `support@praxloop.pro`.
