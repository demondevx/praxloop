# Praxloop Setup for ChatGPT and OpenAI

Connect ChatGPT Connectors or the OpenAI Responses API directly to `https://praxloop.pro/mcp`.

---

## Option 1: ChatGPT Connectors

1. Open **ChatGPT** -> **Settings** -> **Connectors** (enable **Developer Mode** under Advanced settings if custom connectors are hidden).
2. Click **Create** (or **Add Connector**).
3. Enter:
   - **Name:** `Praxloop`
   - **MCP Server URL:** `https://praxloop.pro/mcp`
   - **Authentication:** `None`
4. Save and enable **Praxloop** in your chat.

---

## Option 2: OpenAI Responses API

Pass Praxloop as a remote MCP tool in `responses.create`:

```json
{
  "model": "gpt-5",
  "tools": [
    {
      "type": "mcp",
      "server_label": "praxloop",
      "server_url": "https://praxloop.pro/mcp",
      "require_approval": "never"
    }
  ],
  "input": "Use Praxloop start_project to build <your goal>."
}
```

---

## Chat-Only vs. Sandbox Environments

- **Chat without a terminal:** Pass `client_environment: "chat_only"` to `start_project`. During verification, Praxloop asks for a self-contained verification script, trace, and edge-case checks instead of shell logs.
- **Codex or sandbox with a terminal:** Pass `client_environment: "cloud_sandbox"` (or `"local_coding_agent"`) so your agent runs real commands and submits actual test logs.

Save your `project_token` (`pxl_...`) and progress link (`https://praxloop.pro/p/:viewId`) from `start_project` so you can resume anytime or save the project at `https://praxloop.pro/dashboard`.
