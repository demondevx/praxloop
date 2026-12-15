# Praxloop Setup for Antigravity

Connect Antigravity directly to `https://praxloop.pro/mcp` via `mcp_config.json`.

---

## Option 1: Direct URL Config (Recommended)

1. Open **Agent Manager** in Antigravity.
2. Go to **MCP Servers** -> **Manage MCP Servers** -> **View raw config** (`mcp_config.json`).
3. Add `praxloop` under `mcpServers`:

```json
{
  "mcpServers": {
    "praxloop": {
      "serverUrl": "https://praxloop.pro/mcp"
    }
  }
}
```

4. Save `mcp_config.json` and click **Refresh** in the MCP Servers panel.

---

## Option 2: `mcp-remote` Bridge

If your environment requires a local stdio bridge:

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

---

## Using Praxloop in Antigravity

- **Start a project:** Ask Antigravity: `Use Praxloop start_project to build <your goal>, save .praxloop.json, and keep building and testing until the project is complete.`
- **Resume anytime:** Use `praxloop_resume` or ask Antigravity to read `.praxloop.json` and call `get_next_step`.
- **Audit an existing repo:** Use `praxloop_audit` with your goal and workspace files.
