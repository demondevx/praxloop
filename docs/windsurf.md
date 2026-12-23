# Praxloop Setup for Windsurf

Connect Windsurf (Cascade) directly to `https://praxloop.pro/mcp` with no API key required.

---

## Option 1: Automatic CLI Setup (Recommended)

Requires Node.js 22 or newer (zero dependencies):

```bash
npx praxloop init --client windsurf
```

`npx praxloop init` creates a `.bak` backup before updating `~/.codeium/windsurf/mcp_config.json`, preserves all existing MCP server entries, cleans stray `.praxloop*.json` variants, creates `.praxloop/references/` (up to 25 local reference files), appends `.praxloop.json`, `.praxloop-old*.json`, and `.praxloop/` to `.gitignore`, and verifies a live `POST https://praxloop.pro/mcp` handshake (`22` tools ready).

---

## Option 2: Manual Config (`~/.codeium/windsurf/mcp_config.json`)

Add `praxloop` under `mcpServers` using `serverUrl` in `~/.codeium/windsurf/mcp_config.json`:

```json
{
  "mcpServers": {
    "praxloop": {
      "serverUrl": "https://praxloop.pro/mcp"
    }
  }
}
```

### Adding via Windsurf Cascade UI

1. Open **Windsurf Settings** -> **Cascade** -> **MCP Servers** (or click **Manage MCPs** in the Cascade panel).
2. Click **View raw config** to open `~/.codeium/windsurf/mcp_config.json`.
3. Paste the `praxloop` entry above and save the file.
4. Click **Refresh** in the MCP Servers panel and confirm **22 tools**, **4 prompts**, and **5 resource templates** load.

---

## Starting and Resuming Builds in Windsurf

Switch Cascade to write/agent mode so it can edit files, run builds, and execute runtime verification:

- **Start a new build:**
  `Use Praxloop start_project to build <your goal>, save .praxloop.json, and keep building, testing, and fixing until complete.`
- **Resume an existing build:**
  `Read .praxloop.json and call Praxloop get_next_step to continue.`
- **Audit an existing repo:**
  Run the `praxloop_audit` MCP prompt or ask Cascade to audit the repository with Praxloop.

Preview the live 5-tab progress tracker before starting at [https://praxloop.pro/demo](https://praxloop.pro/demo).

---

## Switching Editors & Unattended Quota Failover (`npx praxloop run`)

Because Praxloop keeps your project anchor in a single flat 5-field `.praxloop.json` file in your workspace root, you can start a build in Windsurf and continue in Claude Code, Cursor, Antigravity, OpenCode, Codex, or Gemini CLI without losing milestones, requirements, or bug history.

Windsurf is an IDE host (there is no separate headless `windsurf` CLI binary). To keep a Windsurf-started project running unattended across quota resets with multi-CLI failover and a clean Morning / Exit Summary (`0.5.0`), run `npx praxloop run` in the same workspace using one or more of the 6 allowlisted headless CLIs (`claude`, `codex`, `cursor-agent`, `agy`, `gemini`, `opencode`):

```bash
npx praxloop run --agents claude,codex,opencode --auto-approve
npx praxloop status --live
```

---

## Setup, Local Rules, and Preferences (v1.7.0)

- **Server surface:** Connects to **22 tools**, **4 prompts** (`praxloop_build`, `praxloop_resume`, `praxloop_audit`, `praxloop_worker`), **5 read-only resource templates**, and `ui://praxloop/tracker.html`.
- **1-by-1 setup & local prefs:** New projects run a 1-by-1 setup interview (`Deny`, `Allow`, `Always allow`, `Always deny`, plus plain-text follow-ups for `user_rules_input` and `cli_role_assignment`). Persistent choices save locally in `~/.praxloop-prefs.json` with zero remote storage (manage locally with `npx praxloop prefs`).
- **Local rules and references:** Place optional custom rules in `.praxloop-rules.md` or `.praxloop-rules.json`, and drop up to **25 local reference files** (images, videos, or documents) in `.praxloop/references/`.
- **Mid-loop control:** Use `praxloop_resume` with optional `instructions`, `use`, `skip`, `rules`, or `routing` arguments to update an active project via `control_project`.

---

## Troubleshooting

- **Server shows disconnected or 0 tools in Windsurf:** Verify `~/.codeium/windsurf/mcp_config.json` uses `"serverUrl": "https://praxloop.pro/mcp"` (not `"url"` or `"httpUrl"`), then click **Refresh** in Cascade's MCP panel.
- **Check workspace and endpoint health:** Run `npx praxloop doctor` in your project directory to verify `.praxloop.json`, `.gitignore`, `.praxloop/references/`, and the live `POST https://praxloop.pro/mcp` handshake.
- **Need unattended quota failover:** Install at least one headless CLI (`claude`, `codex`, `cursor-agent`, `agy`, `gemini`, or `opencode`) and run `npx praxloop run` in the same workspace.
