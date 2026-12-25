# Praxloop Setup for Cursor

Connect Cursor to `https://praxloop.pro/mcp` using `.cursor/mcp.json` (per project) or `~/.cursor/mcp.json` (global).

---

## Option 1: One-Click Install

<p>
  <a href="https://cursor.com/install-mcp?name=praxloop&config=eyJ1cmwiOiJodHRwczovL3ByYXhsb29wLnByby9tY3AifQ%3D%3D"><img src="../assets/btn-install-cursor.svg" alt="Install in Cursor" height="32" /></a>
</p>

Direct desktop deeplink URI: `cursor://anysphere.cursor-deeplink/mcp/install?name=praxloop&config=eyJ1cmwiOiJodHRwczovL3ByYXhsb29wLnByby9tY3AifQ%3D%3D`

---

## Option 2: Config File (Recommended)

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

## Option 3: Cursor Settings UI

1. Open **Cursor Settings** (`Ctrl+Shift+J` on Windows/Linux, `Cmd+Shift+J` on macOS).
2. Go to **Tools & MCP**.
3. Click **Add Custom MCP** (or **New MCP Server**).
4. Paste the JSON above and save.
5. Confirm **praxloop** connects with **22 tools** available.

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

## Switching Editors Mid-Build & Quota-Resilient Runs

If you started a project in Claude Code, Antigravity, or ChatGPT, drop its `.praxloop.json` file into your workspace root (or pass the `project_token` to `get_next_step`). Cursor picks up the exact active milestone, requirements, and open bugs automatically.

For unattended builds that continue across quota resets and multi-CLI failover, run the local supervisor in your project directory:

```bash
npx praxloop run --agent cursor-agent --auto-approve
npx praxloop status --live
```

`npx praxloop run` inherits your saved `AWAITING_USER_SETUP` configuration, fails over across configured CLIs (`claude`, `codex`, `cursor-agent`, `agy`, `gemini`, `opencode`) when a plan hits a usage limit, sleeps until the reset timestamp (+ 60s buffer) with OS wake-lock when all configured agents are on cooldown, and resumes via `get_next_step` while updating the live cooldown banner on `/p/:viewId`.

---

## Setup, Local Skills, and Multi-CLI (v1.9.0)

- **1-by-1 setup & local prefs:** New projects run a 1-by-1 setup interview (`Deny`, `Allow`, `Always allow`, `Always deny`). Persistent choices stay strictly local in `~/.praxloop-prefs.json` with no remote preference storage (manage locally with `npx praxloop prefs`).
- **Local rules and skills:** Optional `.praxloop-rules.md` / `.praxloop-rules.json` files are loaded during discovery when allowed. During `PHASE_0B_PREP`, Cursor uses `.cursor/rules` and `~/.cursor/skills` for local skill discovery (when `infinite_loop` is active, selected skills auto-install without pausing for confirmation).
- **Natural-language resume:** Invoke `praxloop_resume` with optional `instructions`, `use`, `skip`, `rules`, or `routing` arguments to call `control_project` before continuing (including `reasoning`, `skills`, `research`, `prep`, or `reset_setup` with `rerun_prep: true`).
- **Multi-CLI workers, plan review & cooldown failover:** Cursor maps to the `cursor-agent` binary in the 6-CLI allowlist (`claude`, `codex`, `cursor-agent`, `agy`, `gemini`, `opencode`). Worker commands run `cursor-agent -p` (with `--force --approve-mcps --trust` placed before `-p` only when `cli_auto_approve` is explicitly opted in, and suppressed during read-only `PHASE_1B_PLAN_REVIEW`). `npx praxloop run` uses the same configured CLIs for automatic quota failover and reports cooldown status via `control_project` (`report_cooldown` / `clear_cooldown`).
