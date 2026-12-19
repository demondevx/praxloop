# Security Policy

Full security disclosures and controls are published at the [Praxloop Security & Trust Center](https://praxloop.pro/security) and in [https://praxloop.pro/.well-known/security.txt](https://praxloop.pro/.well-known/security.txt).

## Reporting a Vulnerability

If you find a security issue in `https://praxloop.pro`, `https://praxloop.pro/mcp`, or the open-source `praxloop` CLI, please report it privately using [GitHub Security Advisories](https://github.com/demondevx/praxloop/security/advisories/new) or by emailing `support@praxloop.pro`.

Please do not open public GitHub issues containing exploit details, credentials, or active project tokens.

---

## Architecture & Data Boundaries

Praxloop is a remote planning, verification, and tracking server. Your coding client and local machine execute all code edits, builds, tests, skill lookups, and child CLI runs.

- **Zero remote filesystem access:** Praxloop servers cannot read your local disk, browse your repository, or execute shell commands on your machine.
- **Zero API keys requested or stored:** Praxloop is free and keyless. When a milestone requires external secrets, `request_credentials` and `confirm_credentials_ready` track environment variable names only (such as `STRIPE_SECRET_KEY` or `DISCORD_BOT_TOKEN`). Actual secret values remain strictly on your machine.
- **What is transmitted:** Project name, goal, specifications, milestones, requirements, bug reports, build/test output summaries, local file-path strings for Cycle 2+ loop evidences, and optional Cycle 1 compressed screenshots (`<= 120 KB`, magic-byte verified PNG/JPEG/WebP).
- **What is never transmitted:** Your full source tree, `.env` files, local API keys, raw `~/.praxloop-prefs.json` storage, or git credentials.

---

## Tokens, Accounts & Access Control

Praxloop separates write access from read-only progress viewing:

| Identifier | Format | What It Allows |
| :--- | :--- | :--- |
| **`project_token`** | `pxl_...` | Private bearer token returned by `start_project`. Required for MCP updates, `POST /api/runner/status`, and claiming a project. Stored as a one-way SHA-256 hash on the server and never displayed on `/p/:viewId`. |
| **`view_id`** | Random URL slug | Read-only progress URL (`https://praxloop.pro/p/:viewId`). Cannot edit project state or claim ownership of a project. |

### Account, Session & Isolation Controls

- **Private-by-default claimed links:** Claiming a project with its private `project_token` sets `is_private: true` by default. Unauthenticated visitors and other users receive a generic `404` on `/p/:viewId`, live streams, media routes, and Markdown exports.
- **One-click token rotation:** Owners can rotate `project_token` from `/p/:viewId`, invalidating the old token immediately while preserving `view_id` and full project history.
- **Permanent cascade delete:** Owners can permanently delete a project and its related records from `/dashboard` with typed confirmation.
- **Automatic retention cleanup:** Empty unclaimed anonymous projects left in `AWAITING_USER_SETUP` with `0` milestones expire after **24 hours** of inactivity. Active unclaimed anonymous projects expire automatically after **30 days** of inactivity.
- **Session & request hardening:** Accounts use signed, HTTP-only `__Host-` session cookies over HTTPS (`SameSite=Lax`), per-request CSP nonces, `Origin` / `Referer` CSRF checks on state-changing web requests, encrypted per-project webhook URLs (strictly allowlisted to Discord and Slack webhook endpoints), and row-level database isolation.

---

## Local CLI & Supervisor Safety (`npx praxloop`)

- **100% open-source, zero-dependency MIT CLI:** Inspect every line of `cli/` in this repository. The package uses Node.js 22+ built-in APIs only with zero external runtime dependencies.
- **Secret redaction:** `npx praxloop run`, `npx praxloop status --live`, `npx praxloop tail`, `npx praxloop doctor`, and the Claude Code `Stop` hook mask and redact `project_token` values from stdout, stderr, and `.praxloop/logs/run-*.log` files, and never pass `project_token` in child CLI arguments.
- **Unattended safety guards:** `npx praxloop run` blocks unsafe unattended publish/push commands (`git push`, `gh`, `npm publish`, `cargo publish`) where supported, validates `.praxloop` and `.praxloop/logs` against symlinks, and terminates child process trees cleanly on exit or `Ctrl+C`.
- **Local-only preferences & rules:** Choices saved with `Always allow` or `Always deny` stay in `~/.praxloop-prefs.json` on your machine. Untrusted repository `.praxloop-rules.md` and `.praxloop-rules.json` files are size-bounded, ignore control fields such as `cli_auto_approve`, and cannot bypass verification gates.
- **Explicit `cli_auto_approve` opt-in:** Unattended child-CLI flags are off by default, reset to `false` when CLIs are added or swapped unless explicitly re-confirmed, and are suppressed on read-only roles and reviews.
- **Transport & rate limits:** The MCP endpoint accepts stateless `POST /mcp` JSON requests (`GET`, `DELETE`, and `HEAD` return `405` with `Allow: POST`), enforces per-IP and per-project rate limits, and serves all traffic over HTTPS.

---

## Audit & Compliance Scope

- Praxloop undergoes regular internal automated security reviews and regression test checks covering XSS escaping, CSRF, CSP nonces, header hardening, token redaction, and tenant isolation.
- Praxloop is an independent developer tool and does **not** claim SOC 2 certification or external third-party penetration testing.
- Contact: `support@praxloop.pro`.
