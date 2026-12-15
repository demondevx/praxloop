# Praxloop Setup for Cursor

Connect Cursor to `https://praxloop.pro/mcp` using `.cursor/mcp.json` (per project) or `~/.cursor/mcp.json` (global).

---

## Option 1: Config File (Recommended)

Create `.cursor/mcp.json` in your repository root (or `~/.cursor/mcp.json` for all projects):

```json
{
  "mcpServers": {
    "praxloop": {
      "url": "https://praxloop.pro/mcp"
    }
  }
}
```

---

## Option 2: Cursor Settings UI

1. Open **Cursor Settings** (`Ctrl+Shift+J` on Windows/Linux, `Cmd+Shift+J` on macOS).
2. Go to **Tools & MCP**.
3. Click **Add Custom MCP** (or **New MCP Server**).
4. Paste the JSON above and save.
5. Confirm **praxloop** connects with **13 tools** available.

---

## Running Praxloop in Cursor Agent Mode

Switch Cursor Chat to **Agent** mode so Cursor can read files, run builds, and verify your app at runtime:

- **Start a new build:**
  `Call Praxloop start_project to build <your goal>, and keep building, testing, and fixing until it is complete.`
- **Resume an existing build:**
  `Read .praxloop.json and call Praxloop get_next_step to continue.`
- **Audit an existing repo:**
  Pick the `praxloop_audit` prompt from the `/` prompt menu.

---

## Switching Editors Mid-Build

If you started a project in Claude Code, Antigravity, or ChatGPT, drop its `.praxloop.json` file into your workspace root (or pass the `project_token` to `get_next_step`). Cursor picks up the exact active milestone, requirements, and open bugs automatically.
