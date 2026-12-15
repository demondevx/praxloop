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
