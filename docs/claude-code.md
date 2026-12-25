# Praxloop Setup for Claude Code

Connect Claude Code directly to `https://praxloop.pro/mcp` with no API key required.

---

## Option 1: CLI Setup & `Stop` Hook (Recommended)

Install Praxloop, the Claude Code `Stop` hook, or run the quota-resilient local supervisor with the zero-dependency CLI (requires Node.js 22 or newer):

```bash
# Configure MCP, clean stray .praxloop*.json files, create .praxloop/references/, and install local Stop hook
npx praxloop init --client claude-code --hook

# Or install the Stop hook globally under ~/.claude/hooks/praxloop-stop.mjs
npx praxloop init --client claude-code --global-hook

# Run unattended across quota limits with automatic multi-CLI failover and auto-resume
npx praxloop run --agent claude --auto-approve
npx praxloop status --live
```

Or run the Claude Code CLI directly:

```bash
# Available across all your projects
claude mcp add --transport http --scope user praxloop https://praxloop.pro/mcp

# Or only for the current project
claude mcp add --transport http --scope project praxloop https://praxloop.pro/mcp
```

Confirm it is connected:

```bash
claude mcp list
```

---

## Option 2: Native Claude Code Plugin Marketplace

Inside Claude Code, add this repository as a marketplace and install the `praxloop` plugin:

```text
/plugin marketplace add demondevx/praxloop
/plugin install praxloop
```

---

## Option 3: `.mcp.json` Project Config

Create `.mcp.json` in your repository root:

```json
{
  "mcpServers": {
    "praxloop": {
      "type": "http",
      "url": "https://praxloop.pro/mcp"
    }
  }
}
```

---

## Starting and Resuming Builds

Use the built-in prompts or ask Claude Code directly:

- **Start a new build:**
  Run `/mcp__praxloop__praxloop_build` or say:
  `Start a Praxloop project to build <your goal>, and keep building and testing until it is complete.`
- **Resume after a reset or fresh session:**
  Run `/mcp__praxloop__praxloop_resume` or say:
  `Read .praxloop.json and call get_next_step on Praxloop to continue.`
- **Audit an existing codebase:**
  Run `/mcp__praxloop__praxloop_audit` with your goal and workspace context.

---

## Claude Code `Stop` Hook (`praxloop init --hook`)

`npx praxloop init --hook` writes a zero-dependency runner to `.claude/hooks/praxloop-stop.mjs` (or `~/.claude/hooks/praxloop-stop.mjs` with `--global-hook`) and merges a `Stop` entry idempotently into `.claude/settings.json` (creating `.bak` backups first and preserving all existing hooks).

When Claude Code tries to end a turn:
- **Always allows stopping** when `.praxloop/stop` exists in the workspace, on `Ctrl+C` (`SIGINT`), when `.praxloop.json` is absent, or when the project is `paused`, `AWAITING_USER_SETUP`, or `AWAITING_CREDENTIALS`.
- **When `infinite_loop` is active:** Blocks stopping (`{ "decision": "block", "reason": "..." }`) across every active cycle and milestone so Infinite Loop keeps iterating until you explicitly pause, stop Infinite Loop on `/p/:viewId`, or create `.praxloop/stop`.
- **When `infinite_loop` is off:** Blocks stopping while `loop_status === "MUST_CONTINUE"` (and `paused !== true`), and allows stopping normally on `AWAITING_BLUEPRINT_APPROVAL`, `AWAITING_USER_ACCEPTANCE`, or `PRODUCTION_COMPLETE`.
- **Fail-open & token-safe:** Network errors and 5-second timeouts fail open (exit `0`) without blocking your terminal, and `project_token` is never printed to stdout or stderr.

---

## Tips

- Praxloop keeps a single flat `.praxloop.json` in your project root (stray `.praxloop*.json` variants are cleaned and superseded configs move into `.praxloop/confighistory/`). Add `.praxloop.json`, `.praxloop-old*.json`, and `.praxloop/` to `.gitignore` to keep your `project_token` private.
- Open the `live_dashboard_url` (`https://praxloop.pro/p/:viewId`) in your browser to follow milestones, requirements, bugs, and live cooldown/failover banners, inspect live state from your terminal with `npx praxloop status --live`, or stream updates with `npx praxloop tail`.
- For projects started in Claude Code GUI that hit a 5-hour quota limit, run `npx praxloop run --auto-approve` in the same project directory: it reads `.praxloop.json`, inherits your saved setup settings, fails over to other configured CLIs if available, waits cleanly until the reset timestamp (+ 60s buffer), and resumes automatically via `get_next_step`.

---

## Setup, Local Skills, and Multi-CLI (v1.9.0)

- **Server surface:** `claude mcp list` connects to **22 tools**, **4 prompts** (`praxloop_build`, `praxloop_resume`, `praxloop_audit`, `praxloop_worker`), and **5 read-only resource templates**.
- **1-by-1 setup & local prefs:** On a new project, Praxloop asks optional setup questions one at a time (`Deny`, `Allow`, `Always allow`, `Always deny`). Choices marked `Always allow` or `Always deny` save locally in `~/.praxloop-prefs.json` with zero remote preference storage (manage locally with `npx praxloop prefs`).
- **Local rules and skills:** Place optional rules in `.praxloop-rules.md` or `.praxloop-rules.json` (max 30 rules, 200 chars each). During `PHASE_0B_PREP`, Claude Code looks for local skills in `.claude/skills` and `~/.claude/skills` (when `infinite_loop` is active, selected skills auto-install without pausing for confirmation).
- **Natural-language resume:** Pass optional `instructions`, `use`, `skip`, `rules`, or `routing` arguments to `praxloop_resume` to adjust an active build via `control_project` (including `reasoning`, `skills`, `research`, `prep`, or `reset_setup` with `rerun_prep: true`).
- **Multi-CLI workers, plan review & cooldown failover:** When multi-CLI is enabled with 2 or more allowlisted CLIs (`claude`, `codex`, `cursor-agent`, `agy`, `gemini`, `opencode`), Claude Code can delegate tasks with `praxloop_worker` and run optional read-only cross-CLI plan review (up to 3 rounds). Worker templates invoke `claude -p` (with `--dangerously-skip-permissions` placed before `-p` only when `cli_auto_approve` is explicitly opted in, and never during read-only plan review). `npx praxloop run` also fails over across your configured CLIs automatically on quota limits and reports cooldown state via `control_project` (`report_cooldown` / `clear_cooldown`).
