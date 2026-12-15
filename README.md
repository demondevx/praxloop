<p>
  <img src="assets/logo.svg" alt="Praxloop" width="44" height="44" />
</p>

# Praxloop

Praxloop keeps your coding agent planning, building, testing, and fixing until your project actually runs.

Connect your existing coding client to `https://praxloop.pro/mcp`, with no API key or signup required. Your client supplies the AI model and editor, while Praxloop structures the plan, verifies builds and real runtime tests, tracks bugs until they are fixed, and gives you a live progress page in your browser.

---

## Links

| Surface | URL | Purpose |
| :--- | :--- | :--- |
| **MCP Endpoint** | `https://praxloop.pro/mcp` | Connect Claude Code, Cursor, Antigravity, Claude Desktop, or ChatGPT |
| **Web Portal & Docs** | `https://praxloop.pro` | Client setup snippets and MCP reference (`/docs`) |
| **Live Progress Page** | `https://praxloop.pro/p/:viewId` | Watch specs, milestones, bugs, and test results update in real time |
| **Account Dashboard** | `https://praxloop.pro/auth`, `/dashboard` | Optional Google, GitHub, or email sign-in to save projects long-term |
| **System Status** | `https://praxloop.pro/status` | Live availability of Praxloop services |

---

## Quickstart

Add `https://praxloop.pro/mcp` to your client (no account or API key needed):

- [Claude Code](docs/claude-code.md)
- [Claude Desktop](docs/claude-desktop.md)
- [Cursor](docs/cursor.md)
- [Antigravity](docs/antigravity.md)
- [ChatGPT & OpenAI](docs/chatgpt.md)

### Claude Code (one command)

```bash
claude mcp add --transport http praxloop https://praxloop.pro/mcp
```

### Cursor / `.mcp.json`

```json
{
  "mcpServers": {
    "praxloop": {
      "url": "https://praxloop.pro/mcp"
    }
  }
}
```

Once connected, run the `praxloop_build` prompt or ask your agent to start a Praxloop project for what you want to build.

---

## How Praxloop Works

### 1. Plans the full spec before coding

When you start a project, your coding agent inspects your workspace for any existing code or docs. If your repo already has complete specifications, Praxloop skips straight to implementation. Otherwise, it guides your agent to write a concrete plan with numbered requirements (`REQ-001`, `REQ-002`, ...), milestones, and a test plan.

### 2. Builds and runs real runtime tests

For each milestone, Praxloop checks that:

- Every requirement in the milestone is implemented.
- The build, type checks, and tests pass without unfinished stubs or skipped assertions.
- The application is launched and tested for real: checking rendered pages in a browser for web apps, frame output and controls for games, command handlers for bots, or real HTTP/CLI responses for APIs and tools.

### 3. Keeps fixing until it works

Whenever a runtime check fails, Praxloop opens a tracked bug and guides your agent through fixing and re-testing it live. A bug is never marked closed just because a patch was written. It only closes after live verification passes. If a fix fails repeatedly, Praxloop pushes your agent to prove the root cause or rethink the design instead of repeating the same broken patch.

### 4. Smart credential pauses

If a milestone needs your own API keys or bot tokens (such as a Discord token, Stripe key, or third-party secret), Praxloop works through every other milestone first and pauses only when nothing else can proceed without your environment variables. Secrets always stay on your machine and are never sent to Praxloop.

### 5. Resume across chats and editors

Every project writes a small `.praxloop.json` file in your workspace root:

```json
{
  "project_token": "pxl_...",
  "view_id": "...",
  "live_dashboard_url": "https://praxloop.pro/p/...",
  "endpoint": "https://praxloop.pro/mcp",
  "domain_pack": "web_saas"
}
```

If a chat hits context limits or you move from Claude Code to Cursor or Antigravity, ask your agent to read `.praxloop.json` and call `get_next_step` (or run `praxloop_resume`) to continue from the exact active milestone and bug list.

### 6. Live browser tracker and optional accounts

- Every project receives a private `project_token` (used by your agent) and a separate read-only link (`https://praxloop.pro/p/:viewId`) to watch progress in your browser.
- Unsaved anonymous projects are automatically cleaned up after 30 days of inactivity.
- Sign in at `https://praxloop.pro/auth` with **Google**, **GitHub**, or **email and password** and enter your `project_token` to keep projects saved in your dashboard.

---

## Documentation

- [MCP Tools, Prompts, and Resources](docs/tools.md)
- [Project Types and Runtime Checks](docs/domain-packs.md)
- [Security Policy](SECURITY.md)
- [Changelog](CHANGELOG.md)
- [Privacy Policy](https://praxloop.pro/privacy) | [Terms of Service](https://praxloop.pro/terms)
