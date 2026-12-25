# Praxloop Setup for Gemini CLI

Connect Gemini CLI directly to `https://praxloop.pro/mcp` with no API key required.

---

## Option 1: Automatic CLI Setup (Recommended)

Requires Node.js 22 or newer (zero dependencies):

```bash
npx praxloop init --client gemini
```

`npx praxloop init` creates a `.bak` backup before editing `~/.gemini/settings.json`, preserves existing MCP server entries, cleans stray `.praxloop*.json` variants, creates `.praxloop/references/` (up to 25 local reference files), appends `.praxloop.json`, `.praxloop-old*.json`, and `.praxloop/` to `.gitignore`, and verifies the live `POST https://praxloop.pro/mcp` handshake (`22` tools ready).

---

## Option 2: Direct Config (`~/.gemini/settings.json`)

Add `praxloop` under `mcpServers` in `~/.gemini/settings.json` (or `.gemini/settings.json` for a single repository):

```json
{
  "mcpServers": {
    "praxloop": {
      "httpUrl": "https://praxloop.pro/mcp"
    }
  }
}
```

Confirm the server loads with `/mcp` inside Gemini CLI (**22 tools**, **4 prompts**, and **5 resource templates**).

---

## Starting and Resuming Builds

- **Start a new build:**
  `Use Praxloop start_project to build <your goal>, save .praxloop.json, and keep building, testing, and fixing until complete.`
- **Resume an existing build:**
  `Read .praxloop.json and call Praxloop get_next_step to continue.`
- **Audit an existing repo:**
  `Use Praxloop praxloop_audit on this repository and fix any failing runtime checks.`

Preview an interactive read-only tracker at [https://praxloop.pro/demo](https://praxloop.pro/demo).

---

## Quota-Resilient Supervisor (`npx praxloop run`)

Run Gemini CLI unattended across quota limits with automatic multi-CLI failover, the live terminal status box, and a clean Morning / Exit Summary (`0.7.0`):

```bash
npx praxloop run --agent gemini --auto-approve
npx praxloop run --agents gemini,claude,codex,opencode --auto-approve
npx praxloop status --live
```

Pass `--plain` to disable the live ANSI status box or `--json` for structured JSON events.

---

## Multi-CLI Workers, Local Skills, and Setup (v1.9.0)

- **Server surface:** Connects to **22 tools**, **4 prompts** (`praxloop_build`, `praxloop_resume`, `praxloop_audit`, `praxloop_worker`), **5 read-only resource templates**, and `ui://praxloop/tracker.html`.
- **Gemini worker commands:** `gemini` is one of the 6 allowlisted local CLIs (`claude`, `codex`, `cursor-agent`, `agy`, `gemini`, `opencode`). Worker commands invoke `gemini -p` (adding `--yolo` before `-p` only when `cli_auto_approve` is explicitly opted in for the `coding` role, and suppressing `--yolo` during read-only roles and `PHASE_1B_PLAN_REVIEW`).
- **1-by-1 setup & local prefs:** New projects run a 1-by-1 setup interview (`Deny`, `Allow`, `Always allow`, `Always deny`). Persistent choices stay strictly local in `~/.praxloop-prefs.json` (manage locally with `npx praxloop prefs`).
- **Mid-loop control:** Use `praxloop_resume` with optional `instructions`, `use`, `skip`, `rules`, or `routing` arguments to update an active project via `control_project`.
