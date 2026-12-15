# Changelog

All notable updates to Praxloop are listed here.

## [1.2.0] - 2026-03

### Added
- **Official MCP Registry Listing:** Published `pro.praxloop/praxloop` `v1.0.0` to the Official MCP Registry (`https://registry.modelcontextprotocol.io`).
- **Screenshot Attachments:** `submit_live_verification`, `report_bug`, and `submit_bug_fix` now accept up to 2 optional compressed screenshots (PNG, JPEG, or WebP, max 120 KB each) displayed on milestone cards, bugs, and verification logs on the live progress page.
- **Reopen Finished Projects:** Calling `report_bug` on a `PRODUCTION_COMPLETE` project now reopens the fix-and-verify loop on the same progress URL for UI, graphics, or behavior changes.
- **Dedicated Client Setup Guides:** Added client guides at `https://praxloop.pro/for/claude-code`, `cursor`, `antigravity`, `claude-desktop`, and `chatgpt`.

### Changed
- **Build Check Clarity & Runner Compatibility:** Fixed test-output matching for runners reporting `fail 0`, updated MCP code checks so user projects may freely include their own AI-related wording, and displayed rejected build-check counts clearly on the project page when zero runtime bugs are open.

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
