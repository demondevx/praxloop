# Praxloop Setup for OpenAI Codex CLI

Connect OpenAI Codex CLI directly to `https://praxloop.pro/mcp` with no API key required.

---

## Option 1: Automatic CLI Setup (Recommended)

Requires Node.js 22 or newer (zero dependencies):

```bash
npx praxloop init --client codex
```

`npx praxloop init` creates a `.bak` backup before updating `~/.codex/config.toml`, preserves all existing MCP server blocks, cleans stray `.praxloop*.json` variants, creates `.praxloop/references/` (up to 25 local reference files), adds `.praxloop.json`, `.praxloop-old*.json`, and `.praxloop/` to `.gitignore`, and verifies the live `POST https://praxloop.pro/mcp` handshake (`22` tools ready).

---

## Option 2: Direct Codex CLI / `~/.codex/config.toml`

Add the server with the Codex CLI:

```bash
codex mcp add praxloop --url https://praxloop.pro/mcp
```

Or add the following block to `~/.codex/config.toml`:

```toml
[mcp_servers.praxloop]
url = "https://praxloop.pro/mcp"
```

---

## Option 3: Repository Plugin Manifest (`.agents/plugins/marketplace.json`)

This repository also ships `.agents/plugins/marketplace.json` and root `.mcp.json`. If you clone or reference this repository in your Codex plugin marketplace, open `/plugins` in Codex CLI to discover and enable `praxloop`.

---

## Starting and Resuming Builds

- **Start a new build:**
  `Use Praxloop start_project to build <your goal>, save .praxloop.json, and keep building, testing, and fixing until complete.`
- **Resume an existing build:**
  `Read .praxloop.json and call Praxloop get_next_step to continue.`
- **Audit an existing repo:**
  `Use Praxloop praxloop_audit on this repository and fix every failing check.`

Preview the live 5-tab progress tracker before starting at [https://praxloop.pro/demo](https://praxloop.pro/demo).

---

## Quota-Resilient Supervisor (`npx praxloop run`)

Run Codex unattended across quota resets with automatic multi-CLI failover, the live terminal status box, and a clean Morning / Exit Summary (`0.7.0`):

```bash
npx praxloop run --agent codex --auto-approve
npx praxloop run --agents codex,claude,gemini,opencode --auto-approve
npx praxloop status --live
```

Pass `--plain` to disable the live ANSI status box or `--json` for machine-readable events.

---

## Multi-CLI Workers, Role Permissions, and Setup (v1.9.0)

- **Server surface:** Connects to **22 tools**, **4 prompts** (`praxloop_build`, `praxloop_resume`, `praxloop_audit`, `praxloop_worker`), **5 read-only resource templates**, and `ui://praxloop/tracker.html`.
- **Codex worker commands:** `codex` is one of the 6 allowlisted local CLIs (`claude`, `codex`, `cursor-agent`, `agy`, `gemini`, `opencode`). Worker commands invoke `codex exec` (using `--sandbox workspace-write` and `--full-auto` when `cli_auto_approve` is explicitly opted in for the `coding` role, and `--sandbox read-only` during read-only roles and `PHASE_1B_PLAN_REVIEW`).
- **1-by-1 setup & local prefs:** New projects run a 1-by-1 setup interview (`Deny`, `Allow`, `Always allow`, `Always deny`). Persistent choices stay strictly local in `~/.praxloop-prefs.json` (manage locally with `npx praxloop prefs`).
- **Mid-loop control:** Use `praxloop_resume` with optional `instructions`, `use`, `skip`, `rules`, or `routing` arguments to call `control_project` before continuing.
