# Praxloop Setup for OpenCode

Connect OpenCode directly to `https://praxloop.pro/mcp` with no API key required.

---

## Option 1: Automatic CLI Setup (Recommended)

Requires Node.js 22 or newer (zero dependencies):

```bash
npx praxloop init --client opencode
```

`npx praxloop init` creates a `.bak` backup before updating `~/.config/opencode/opencode.json`, preserves existing keys and MCP servers, cleans stray `.praxloop*.json` variants, creates `.praxloop/references/` (up to 25 local reference files), appends `.praxloop.json`, `.praxloop-old*.json`, and `.praxloop/` to `.gitignore`, and verifies a live `POST https://praxloop.pro/mcp` handshake (`22` tools ready).

---

## Option 2: Manual Config (`~/.config/opencode/opencode.json`)

OpenCode reads remote MCP servers under the top-level `mcp` key in `~/.config/opencode/opencode.json` (or `opencode.json` in your repository root):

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

Restart OpenCode (or reload MCP servers) and confirm **22 tools**, **4 prompts**, **5 resource templates**, and the `ui://praxloop/tracker.html` MCP App resource load.

---

## Starting and Resuming Builds

- **Start a new build:**
  `Use Praxloop start_project to build <your goal>, save .praxloop.json, and keep building, testing, and fixing until complete.`
- **Resume an existing build:**
  `Read .praxloop.json and call Praxloop get_next_step to continue.`
- **Audit an existing repo:**
  `Use Praxloop praxloop_audit on this repository and fix every failing runtime check.`

Preview the live 5-tab progress tracker before starting at [https://praxloop.pro/demo](https://praxloop.pro/demo).

---

## Quota-Resilient Supervisor & Failover (`npx praxloop run`)

Run OpenCode unattended across quota resets with automatic multi-CLI failover, the live terminal status box, and a clean Morning / Exit Summary (`0.6.0`):

```bash
npx praxloop run --agent opencode --auto-approve
npx praxloop run --agents opencode,claude,codex --auto-approve
npx praxloop status --live
```

`npx praxloop run` invokes `opencode run <prompt>` non-interactively, fails over immediately to the next configured CLI (`claude`, `codex`, `cursor-agent`, `agy`, `gemini`, `opencode`) when a provider hits a rate limit, sleeps with an OS wake-lock until the parsed reset timestamp (+ 60s buffer) if all CLIs are on cooldown, and resumes via `get_next_step` (`resume_brief`). Pass `--plain` to disable the live ANSI status box or `--json` for structured JSON events.

---

## Multi-CLI Workers, Local Skills, and Setup (v1.8.0)

- **Server surface:** Connects to **22 tools**, **4 prompts** (`praxloop_build`, `praxloop_resume`, `praxloop_audit`, `praxloop_worker`), **5 read-only resource templates**, and `ui://praxloop/tracker.html`.
- **OpenCode worker commands:** `opencode` is part of the 6-CLI allowlist (`claude`, `codex`, `cursor-agent`, `agy`, `gemini`, `opencode`).
- **1-by-1 setup & local prefs:** New projects run a 1-by-1 setup interview (`Deny`, `Allow`, `Always allow`, `Always deny`, plus plain-text follow-ups for `user_rules_input` and `cli_role_assignment`). Persistent choices stay strictly local in `~/.praxloop-prefs.json` (manage locally with `npx praxloop prefs`).
- **Mid-loop control:** Use `praxloop_resume` with optional `instructions`, `use`, `skip`, `rules`, or `routing` arguments to update an active project via `control_project`.

---

## Troubleshooting

- **Tools do not appear in OpenCode:** Check that `~/.config/opencode/opencode.json` defines `praxloop` under `"mcp"` (not `"mcpServers"`) with `"type": "remote"` and `"enabled": true`.
- **Supervisor cannot find `opencode`:** Confirm `opencode` is installed and on `PATH` (`command -v opencode` on macOS/Linux or `where.exe opencode` on Windows), then run `npx praxloop doctor`.
- **Connectivity check fails:** Run `npx praxloop doctor` to test `https://praxloop.pro/healthz` and `POST https://praxloop.pro/mcp` (`22` tools).
