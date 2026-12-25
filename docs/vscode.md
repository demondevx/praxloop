# Praxloop Setup for VS Code

Connect VS Code (GitHub Copilot Agent mode) directly to `https://praxloop.pro/mcp` with no API key or signup required.

---

## Option 1: One-Click Install

<p>
  <a href="https://insiders.vscode.dev/redirect/mcp/install?name=praxloop&config=%7B%22type%22%3A%22http%22%2C%22url%22%3A%22https%3A%2F%2Fpraxloop.pro%2Fmcp%22%7D"><img src="../assets/btn-install-vscode.svg" alt="Install in VS Code" height="32" /></a>
  <a href="https://insiders.vscode.dev/redirect/mcp/install?name=praxloop&config=%7B%22type%22%3A%22http%22%2C%22url%22%3A%22https%3A%2F%2Fpraxloop.pro%2Fmcp%22%7D&quality=insiders"><img src="../assets/btn-install-vscode-insiders.svg" alt="Install in VS Code Insiders" height="32" /></a>
</p>

VS Code opens an install confirmation prompt showing the remote HTTP endpoint `https://praxloop.pro/mcp`. Confirm to add `praxloop` to your MCP servers.

---

## Option 2: Workspace `.vscode/mcp.json` (`npx praxloop init --client vscode`)

Run the zero-dependency CLI to create or merge `.vscode/mcp.json` cleanly (with `.bak` backup, `.gitignore` hygiene, `.praxloop/references/`, and a live `22`-tool handshake check):

```bash
npx praxloop init --client vscode
```

Or create `.vscode/mcp.json` manually in your repository root:

```json
{
  "servers": {
    "praxloop": {
      "type": "http",
      "url": "https://praxloop.pro/mcp"
    }
  }
}
```

---

## Option 3: Command Palette

1. Open the Command Palette (`Ctrl+Shift+P` on Windows/Linux, `Cmd+Shift+P` on macOS).
2. Run **MCP: Add Server...**.
3. Choose **HTTP (HTTP or Server-Sent Events)**.
4. Enter `https://praxloop.pro/mcp` and set the server ID to `praxloop`.
5. Choose User Settings or Workspace Settings and confirm **22 tools** load.

---

## Using Praxloop in VS Code Agent Mode

Switch Copilot Chat to **Agent** mode so the agent can edit files, run builds, and execute runtime checks:

- **Start a new build:**
  `Use Praxloop start_project to build <your goal>, save .praxloop.json, and keep building, testing, and fixing until complete.`
- **Resume an existing build:**
  `Read .praxloop.json and call Praxloop get_next_step to continue.`
- **Audit an existing repo:**
  Run the `praxloop_audit` MCP prompt or ask Copilot to audit the workspace with Praxloop.

Preview an interactive read-only tracker before running a build at [https://praxloop.pro/demo](https://praxloop.pro/demo).

---

## Unattended Supervisor & Switching Clients

Because Praxloop stores your project anchor in a single flat `.praxloop.json` file (remember to add `.praxloop.json`, `.praxloop-old*.json`, and `.praxloop/` to `.gitignore`), you can switch directly between VS Code, Claude Code, Cursor, Antigravity, OpenCode, Windsurf, Codex, and Gemini CLI at any time.

To run unattended across quota resets with multi-CLI failover, the live terminal status box, and a clean Morning / Exit Summary (`0.7.0`):

```bash
npx praxloop run --auto-approve
npx praxloop status --live
```

Use `--plain` to disable the live ANSI status box when logging to plain output, or `--json` for structured event streams.

---

## Setup, Local Rules, and Preferences (v1.9.0)

- **Server surface:** Connects to **22 tools**, **4 prompts** (`praxloop_build`, `praxloop_resume`, `praxloop_audit`, `praxloop_worker`), **5 read-only resource templates**, and `ui://praxloop/tracker.html`.
- **1-by-1 setup & local prefs:** New projects run a 1-by-1 setup interview (`Deny`, `Allow`, `Always allow`, `Always deny`). Persistent choices save locally in `~/.praxloop-prefs.json` with zero remote storage (manage locally with `npx praxloop prefs`).
- **Local rules:** Place optional custom rules in `.praxloop-rules.md` or `.praxloop-rules.json` (max 30 rules, 200 chars each), or enable starter rule packs during setup step 5b or on `/p/:viewId`.
- **Mid-loop control:** Use `praxloop_resume` with optional `instructions`, `use`, `skip`, `rules`, or `routing` arguments to update an active project via `control_project`.
