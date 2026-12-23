# Praxloop Setup for Claude Desktop

Connect Claude Desktop to `https://praxloop.pro/mcp` via Custom Connectors or your local config file.

---

## Option 1: Custom Connectors UI (Recommended)

1. Open **Claude Desktop** -> **Settings** -> **Connectors**.
2. Click **Add custom connector**.
3. Fill in:
   - **Name:** `Praxloop`
   - **Remote MCP server URL:** `https://praxloop.pro/mcp`
4. Leave authentication blank (no API key required) and save.
5. Enable **Praxloop** in a new conversation.

---

## Option 2: `claude_desktop_config.json`

If you prefer editing your local config file (requires `npx` installed locally):

- **macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Windows:** `%APPDATA%\Claude\claude_desktop_config.json`

```json
{
  "mcpServers": {
    "praxloop": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://praxloop.pro/mcp"
      ]
    }
  }
}
```

Restart Claude Desktop after saving.

---

## Starting a Project

1. Enable **Praxloop** in your conversation's tools menu.
2. Invoke `praxloop_build` or ask Claude:
   `Use Praxloop to build <your project>. If you don't have terminal access here, use client_environment="chat_only".`
3. Open the `live_dashboard_url` (`https://praxloop.pro/p/:viewId`) in your browser to view your plan and progress.

If you later switch to a local coding editor like Claude Code, Cursor, or Antigravity, pass your `project_token` to `get_next_step` to continue the exact same build.

---

## Notes on Setup, Multi-CLI, and CLI Resume (v1.8.0)

- **1-by-1 setup:** New projects walk through optional setup questions one at a time (`Deny`, `Allow`, `Always allow`, `Always deny`). When local file access is available, `Always allow` / `Always deny` choices save to `~/.praxloop-prefs.json` (zero remote preference storage), and local skills reside under `~/.claude/skills`.
- **GUI-only behavior & GUI-to-CLI resume:** While running inside `claude_desktop`, multi-CLI child spawning and cross-CLI plan review are skipped silently and `cli_auto_approve` cannot be enabled directly from the GUI. To resume a `claude_desktop`-created project in terminal multi-CLI mode later, run `npx praxloop run --agents codex,claude --auto-approve` in the workspace (CLI `0.6.0` identifies itself as a local coding CLI and transitions `client_name` / `client_environment` cleanly).
- **Mid-loop control & `v2` checks:** Pass optional `instructions`, `skip`, `rules`, or `routing` arguments to `praxloop_resume` (mapped to `control_project`). In `chat_only` mode on `v2` projects, `submit_live_verification` also validates per-requirement `req_checks` alongside `chat_verification`. Manage projects anytime from Owner Controls on `/p/:viewId`.
