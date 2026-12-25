# Contributing to Praxloop Docs

Thanks for helping improve Praxloop.

## Repository Scope

This public repository contains documentation, client setup guides, reference examples, and issue tracking for `https://praxloop.pro`. The hosted backend server implementation is maintained in a separate private repository.

## How to Help

- **Report a bug:** Open a [Bug report](../../issues/new?template=bug_report.yml) with your client name, reproduction steps, expected vs. actual behavior, and an optional read-only `https://praxloop.pro/p/...` link.
- **Request a feature or client guide:** Open a [Feature request](../../issues/new?template=feature_request.yml) if you want support or setup docs for another MCP client or project type.
- **Fix documentation or typos:** Fork this repository, make a focused change to `README.md` or `docs/*.md`, and open a pull request explaining what changed.

## Pull Request Guidelines

- Keep writing concise, direct, and accurate to the live `https://praxloop.pro/mcp` contract.
- Use plain ASCII punctuation (standard hyphens `-`, commas, colons, and straight quotes).
- Never commit private `project_token` values, `.praxloop.json` files, API keys, or personal contact details.
- For security vulnerabilities, do not open a public issue or pull request. Follow [SECURITY.md](SECURITY.md) or email `support@praxloop.pro`.

## Local Development & Verification

Requires Node.js 22 or newer (zero external runtime dependencies in `cli/`). Before opening a pull request, run:

```bash
npm --prefix cli run typecheck
npm --prefix cli run build
npm --prefix cli test
node scripts/verify-repo-hygiene.mjs
```

If you edit plugin files (`mcp_config.json`, `.antigravity-plugin/plugin.json`, `README.md`, `skills/praxloop/SKILL.md`, `rules/AGENTS.md`, or `assets/logo.svg`), keep all manifests, versions, and documentation guides synchronized.
