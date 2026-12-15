# Security Policy

## Reporting a Vulnerability

If you find a security issue in `https://praxloop.pro` or `https://praxloop.pro/mcp`, please report it privately using [GitHub Security Advisories](https://github.com/demondevx/praxloop/security/advisories/new) or by emailing `support@praxloop.pro`.

Please do not open public GitHub issues containing exploit details, credentials, or active project tokens.

---

## Tokens and Access Control

Praxloop separates write access from read-only progress viewing:

| Identifier | Format | What It Allows |
| :--- | :--- | :--- |
| **`project_token`** | `pxl_...` | Private token returned by `start_project`. Required for all MCP updates and for saving a project into your account. Never displayed on `/p/:viewId`. |
| **`view_id`** | Random URL slug | Read-only progress URL (`https://praxloop.pro/p/:viewId`). Cannot edit project state or claim ownership of a project. |

### Account Sign-In

- Accounts at `https://praxloop.pro/auth` support **Google**, **GitHub**, and **email/password** sign-in.
- Sessions use signed, HTTP-only cookies over HTTPS.
- Saving an anonymous project to your dashboard requires both signing in and supplying the private `project_token` from `.praxloop.json`. A project cannot be claimed with its public `view_id` alone.

---

## Keeping Your Secrets Safe

- **Never send API keys, passwords, or bot tokens to Praxloop.** When a milestone needs credentials, `request_credentials` and `confirm_credentials_ready` only ask for environment variable names (such as `STRIPE_SECRET_KEY` or `DISCORD_BOT_TOKEN`) and setup steps. Keep actual secret values strictly in your local `.env` or environment.
- Add `.praxloop.json` to `.gitignore` (`echo ".praxloop.json" >> .gitignore`) so your private `project_token` is not pushed to a public git repository.
- Redact sensitive headers, cookies, or tokens from build and test logs before submitting them.

---

## Retention & Abuse Protection

- Unclaimed anonymous projects are automatically removed after **30 days** of inactivity.
- Rate limits apply per project and per IP to prevent abuse while allowing long-running coding sessions to work without interruption.
- All traffic to `https://praxloop.pro` and `https://praxloop.pro/mcp` is encrypted over HTTPS.

---

## Local Preferences, Rules, and Multi-CLI Safety

- **Local-only preferences:** Setup choices saved with `Always allow` or `Always deny` stay strictly on your machine in `~/.praxloop-prefs.json` with zero remote storage.
- **Untrusted repository rules:** `.praxloop-rules.md` and `.praxloop-rules.json` are bounded (max 32 KB raw input, 30 rules, 200 characters per rule, 8 KB serialized). Control fields such as `cli_auto_approve` are ignored, required-file paths must be safe workspace-relative paths, and repository rules can never bypass core verification gates.
- **Explicit `cli_auto_approve` opt-in:** Unattended child-CLI flags are off by default and can only be enabled explicitly during the `cli_role_mapping` setup step or `control_project` (`action: "use"`). Adding or swapping an enabled CLI resets `cli_auto_approve` to `false` unless re-confirmed in the same call. Auto-approve flags are never emitted for GUI-only or `chat_only` clients, and are suppressed during read-only `PHASE_1B_PLAN_REVIEW` (where `codex` receives `--sandbox read-only`).
- **Skill install confirmation:** All skill lookups and installs happen on your machine. Plain Markdown skills install locally without extra prompts; remote skills containing executable install scripts pause for explicit user confirmation.
- **Screenshot and transport validation:** Screenshot attachments are restricted to PNG, JPEG, or WebP base64 data URLs with verified binary magic bytes (SVG is rejected), max 120 KB decoded each, up to 2 per call, and 12 max per project. The MCP endpoint is strictly stateless `POST /mcp` (`GET`, `DELETE`, and `HEAD` return `405` with `Allow: POST`).
