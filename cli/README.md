# praxloop

CLI helper for connecting local coding clients to the hosted Praxloop MCP server (`https://praxloop.pro/mcp`), opening your project tracker, checking `.praxloop.json` status, and verifying local CLI availability.

Requires Node.js 22 or newer. Zero external dependencies.

## Quick Start

```bash
npx praxloop init
```

## Commands

### `praxloop init`

Detects installed clients (`claude-code`, `claude-desktop`, `cursor`, `antigravity`, `codex`, `gemini`) and guides you through adding `https://praxloop.pro/mcp`:

- Creates a `.bak` backup before editing any existing JSON or TOML config file.
- Merges `praxloop` into `mcpServers` (or `[mcp_servers.praxloop]` for Codex) while preserving every existing server entry.
- For Claude Code, runs (or prints with `--no-exec`) `claude mcp add --transport http --scope user praxloop https://praxloop.pro/mcp`.
- Appends `.praxloop.json`, `.praxloop-old.json`, and `.praxloop/` to `.gitignore` without duplicating existing entries.

Options:
- `--client <list>`: Comma-separated targets (`claude-code,cursor,antigravity,claude-desktop,codex,gemini`).
- `--dir <path>`: Project directory to update (defaults to current working directory).
- `--global`: Write Cursor config to `~/.cursor/mcp.json` instead of `.cursor/mcp.json`.
- `--yes`: Accept detected targets without interactive prompts.
- `--no-exec`: Print shell commands (such as `claude mcp add`) instead of running them.

### `praxloop open`

Reads `.praxloop.json` in the current directory (or `--dir <path>`) and opens `live_dashboard_url` in your default browser. Never prints `project_token`.

Options:
- `--dir <path>`: Project directory containing `.praxloop.json`.
- `--no-open`: Print `live_dashboard_url` without launching a browser.

### `praxloop status`

Prints `view_id`, `domain_pack`, `endpoint`, and `live_dashboard_url` from `.praxloop.json`. Masks `project_token` so the full secret is never printed to terminal output.

### `praxloop check`

Checks whether `claude`, `codex`, `cursor-agent`, `agy`, and `gemini` are available on `PATH`, and verifies connectivity to `https://praxloop.pro/healthz`.

### `praxloop --version` / `praxloop help`

Prints the installed CLI version or command usage.

## License

MIT
