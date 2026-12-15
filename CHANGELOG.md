# Changelog

All notable updates to Praxloop are listed here.

## [1.1.0] - 2026-03

### Added
- **Google and GitHub Sign-In:** Sign in at `https://praxloop.pro/auth` with Google, GitHub, or email and password.
- **Redesigned Web Portal & Brand Mark:** New monochrome interface, custom geometric Praxloop logo, and dedicated `/status`, `/privacy`, and `/terms` pages.

## [1.0.0] - 2026-03

### Added
- **Hosted MCP Endpoint (`https://praxloop.pro/mcp`):** Free, keyless remote MCP server with persistent project state across reconnects and client switches.
- **13 MCP Tools, 3 Prompts, and 4 Resources:** Full workflow from project kickoff and planning through milestone builds, live runtime verification, bug tracking, credential pauses, and final sign-off.
- **8 Project Types:** Built-in checks for 3D games, 2D games, web apps, Discord/Telegram/Slack bots, backend APIs, mobile/desktop apps, CLI/libraries, and general software.
- **Live Browser Progress Tracker (`https://praxloop.pro/p/:viewId`):** Real-time updates for milestones, requirements, specs, bugs, and verification runs without exposing private project tokens.
- **Workspace Resumption (`.praxloop.json`):** Resume builds cleanly after chat resets or when switching between Claude Code, Cursor, Antigravity, Claude Desktop, and ChatGPT.
- **Optional Accounts & Dashboard:** Claim projects into a personal dashboard using your private `project_token`.
