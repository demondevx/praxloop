# Praxloop Setup for Claude Code

Connect Claude Code directly to `https://praxloop.pro/mcp` with no API key required.

---

## Option 1: Terminal Command (Recommended)

Run one of these commands in your terminal:

```bash
# Available across all your projects
claude mcp add --transport http --scope user praxloop https://praxloop.pro/mcp

# Or only for the current project
claude mcp add --transport http --scope project praxloop https://praxloop.pro/mcp
```

Confirm it is connected:

```bash
claude mcp list
```

---

## Option 2: `.mcp.json` Project Config

Create `.mcp.json` in your repository root:

```json
{
  "mcpServers": {
    "praxloop": {
      "type": "http",
      "url": "https://praxloop.pro/mcp"
    }
  }
}
```

---

## Starting and Resuming Builds

Use the built-in prompts or ask Claude Code directly:

- **Start a new build:**
  Run `/mcp__praxloop__praxloop_build` or say:
  `Start a Praxloop project to build <your goal>, and keep building and testing until it is complete.`
- **Resume after a reset or fresh session:**
  Run `/mcp__praxloop__praxloop_resume` or say:
  `Read .praxloop.json and call get_next_step on Praxloop to continue.`
- **Audit an existing codebase:**
  Run `/mcp__praxloop__praxloop_audit` with your goal and workspace context.

---

## Tips

- Praxloop asks Claude Code to save `.praxloop.json` in your project root so you can resume anytime. Add `.praxloop.json` to `.gitignore` to keep your `project_token` private.
- Open the `live_dashboard_url` (`https://praxloop.pro/p/:viewId`) in your browser to follow milestones, requirements, bugs, and test runs live.

---

## Setup, Local Skills, and Multi-CLI (v1.1.0)

- **Server surface:** `claude mcp list` connects to **20 tools**, **4 prompts** (`praxloop_build`, `praxloop_resume`, `praxloop_audit`, `praxloop_worker`), and **5 read-only resource templates**.
- **1-by-1 setup & local prefs:** On a new project, Praxloop asks optional setup questions one at a time (`Deny`, `Allow`, `Always allow`, `Always deny`). Choices marked `Always allow` or `Always deny` save locally in `~/.praxloop-prefs.json` with zero remote preference storage.
- **Local rules and skills:** Place optional rules in `.praxloop-rules.md` or `.praxloop-rules.json` (max 30 rules, 200 chars each). During `PHASE_0B_PREP`, Claude Code looks for local skills in `.claude/skills` and `~/.claude/skills`.
- **Natural-language resume:** Pass optional `instructions`, `use`, `skip`, `rules`, or `routing` arguments to `praxloop_resume` to adjust an active build via `control_project`.
- **Multi-CLI workers & plan review:** When multi-CLI is enabled with 2 or more allowlisted CLIs (`claude`, `codex`, `cursor-agent`, `agy`, `gemini`), Claude Code can delegate tasks with `praxloop_worker` and run optional read-only cross-CLI plan review (up to 3 rounds). Worker templates invoke `claude -p` (with `--dangerously-skip-permissions` placed before `-p` only when `cli_auto_approve` is explicitly opted in, and never during read-only plan review).
