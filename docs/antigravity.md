# Praxloop Setup for Antigravity

Connect Antigravity directly to `https://praxloop.pro/mcp` via `mcp_config.json`.

---

## Option 1: Native GitHub Plugin Install

Install Praxloop directly via the Antigravity CLI:

```bash
agy plugin install https://github.com/demondevx/praxloop
```

---

## Option 2: Direct URL Config (Recommended)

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
- **Unattended quota-resilient runs:** Run `npx praxloop run --agent agy --auto-approve` in your project directory to fail over automatically across configured CLIs on rate limits, wait out full cooldowns with OS wake-lock (+ 60s buffer), and resume via `get_next_step`. Inspect live phase, rules, CLIs, and cooldown status anytime with `npx praxloop status --live`.

---

## Setup, Local Skills, and Multi-CLI (v1.8.0)

- **Server surface:** Refresh loads **22 tools**, **4 prompts** (`praxloop_build`, `praxloop_resume`, `praxloop_audit`, `praxloop_worker`), and **5 read-only resource templates**.
- **1-by-1 setup & local prefs:** New projects ask optional setup questions one at a time (`Deny`, `Allow`, `Always allow`, `Always deny`). Saved preferences stay locally in `~/.praxloop-prefs.json` with zero remote storage (manage locally with `npx praxloop prefs`).
- **Local rules and skills:** Optional `.praxloop-rules.md` / `.praxloop-rules.json` files are loaded during discovery when enabled. During `PHASE_0B_PREP`, Antigravity checks `.agents/skills` and `~/.gemini/antigravity/skills` (when `infinite_loop` is active, selected skills auto-install without pausing for confirmation).
- **Multi-CLI workers, plan review & cooldown failover:** Antigravity maps to the `agy` binary in the 6-CLI allowlist (`claude`, `codex`, `cursor-agent`, `agy`, `gemini`, `opencode`). Worker templates run `agy -p` (with `--dangerously-skip-permissions` placed before `-p` only when `cli_auto_approve` is explicitly opted in, and suppressed during read-only `PHASE_1B_PLAN_REVIEW`). `npx praxloop run` uses the same configured CLIs for automatic quota failover and reports cooldown status via `control_project` (`report_cooldown` / `clear_cooldown`).
