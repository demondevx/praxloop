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
