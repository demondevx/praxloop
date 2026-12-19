# praxloop

Zero-dependency CLI for connecting local coding clients to the hosted Praxloop MCP server (`https://praxloop.pro/mcp`), installing the Claude Code Stop hook, maintaining single-file `.praxloop.json` hygiene, managing local setup preferences, diagnosing workspace/server health, streaming live project status, and hashing visual evidence.

Requires Node.js 22 or newer. Zero external dependencies.

## Quick Start

```bash
npx praxloop init
npx praxloop init --hook
```

## Commands

### `praxloop init`

Detects installed clients (`claude-code`, `claude-desktop`, `cursor`, `antigravity`, `codex`, `gemini`) and configures `https://praxloop.pro/mcp`:

- Creates a `.bak` backup before editing any existing JSON or TOML config file.
- Merges `praxloop` into `mcpServers` (or `[mcp_servers.praxloop]` for Codex) while preserving existing server entries.
- For Claude Code, runs (or prints with `--no-exec`) `claude mcp add --transport http --scope user praxloop https://praxloop.pro/mcp`.
- Runs workspace `.praxloop.json` hygiene automatically (deletes unrelated `.praxloop*.json` variants and archives `.praxloop-old*.json` files into `.praxloop/confighistory/` without touching `.praxloop-rules.md` or `.praxloop-rules.json`).
- Creates `.praxloop/references/` and `.praxloop/references/README.txt` if absent (never deleting existing user files).
- Appends `.praxloop.json`, `.praxloop-old*.json`, and `.praxloop/` to `.gitignore` without duplicating existing entries.
- With `--hook` (or `--global-hook`), installs the Claude Code `Stop` hook script and merges it idempotently into `.claude/settings.json` (or `~/.claude/settings.json`) with `.bak` backups.

Options:
- `--client <list>`: Comma-separated targets (`claude-code,cursor,antigravity,claude-desktop,codex,gemini`).
- `--dir <path>`: Project directory to update (defaults to current working directory).
- `--global`: Write Cursor config to `~/.cursor/mcp.json` instead of `.cursor/mcp.json`.
- `--hook`: Install local `.claude/hooks/praxloop-stop.mjs` and `.claude/settings.json` Stop hook.
- `--global-hook`: Install global `~/.claude/hooks/praxloop-stop.mjs` and `~/.claude/settings.json` Stop hook.
- `--clean-config`: Run config cleanup and archive `.praxloop-old*.json` (already enabled on `init`).
- `--archive-active`: Archive an existing `.praxloop.json` into `.praxloop/confighistory/` before starting a new project.
- `--yes`: Accept detected targets without interactive prompts.
- `--no-exec`: Print shell commands (such as `claude mcp add`) instead of running them.
- `--json`: Output structured JSON.

### `praxloop clean`

Runs `.praxloop.json` hygiene and `.praxloop/references/` setup in the workspace without modifying client MCP configs.

Options:
- `--dir <path>`: Target project directory.
- `--archive-active`: Archive current `.praxloop.json` into `.praxloop/confighistory/`.
- `--json`: Output structured JSON.

### `praxloop doctor`

Verifies Node.js `>= 22`, `.praxloop.json` validity (masked token), single-file config hygiene and `.praxloop/confighistory/`, `.gitignore` entries, `.praxloop/references/` and `README.txt`, `~/.praxloop-prefs.json` schema, detected CLIs, Claude Code Stop hook status, `/healthz`, and live `/mcp` (`initialize` version `1.4.0` and `tools/list` count `22`).

Options:
- `--dir <path>`: Target project directory.
- `--json`: Output structured JSON report.

### `praxloop prefs`

Manages `~/.praxloop-prefs.json` locally (`SavedPreferences` v1 schema). Zero data is sent to the server.

Subcommands:
- `praxloop prefs [view|show]`: Print current local preferences.
- `praxloop prefs path`: Print the preferences file path.
- `praxloop prefs validate`: Validate `~/.praxloop-prefs.json` against the v1 schema.
- `praxloop prefs set <key> <value>`: Update a preference key (creates `.bak` backup; supports `decisions.<question_id>`).
- `praxloop prefs clear|reset --yes`: Remove `~/.praxloop-prefs.json` after creating a `.bak` backup.

### `praxloop tail`

Streams live project events using built-in `fetch`, automatically falling back to `get_project_report` / `get_next_step` MCP polling for private projects or when `--poll` is set.

Options:
- `--dir <path>`: Project directory containing `.praxloop.json`.
- `--once`: Print the initial snapshot/event and exit.
- `--poll`: Use MCP polling instead of the live event stream.
- `--interval <ms>`: Polling interval in milliseconds (default `3000`, minimum `1000`).
- `--json`: Emit newline-delimited JSON events.

### `praxloop hash <files...>`

Computes a JSON array of `{ path, label, size_bytes, sha256 }` entries for `submit_visual_review.inspected_files`, `reference_files`, or `local_evidence_paths`. Rejects missing files, directories, symlinks, paths outside the workspace (unless `--allow-external` is passed), 0-byte files, and files over 25,000,000 bytes.

Options:
- `--dir <path>`: Workspace directory boundary.
- `--allow-external`: Allow hashing regular files outside `--dir`.

### `praxloop open`

Reads `.praxloop.json` in the current directory (or `--dir <path>`) and opens `live_dashboard_url` in your default browser. Never prints `project_token`.

Options:
- `--dir <path>`: Project directory containing `.praxloop.json`.
- `--no-open`: Print `live_dashboard_url` without launching a browser.

### `praxloop status`

Prints `view_id`, `domain_pack`, `endpoint`, and `live_dashboard_url` from `.praxloop.json`. Masks `project_token` so the full secret is never printed to terminal output.

### `praxloop check`

Checks whether `claude`, `codex`, `cursor-agent`, `agy`, and `gemini` are available on `PATH`, and verifies connectivity to `https://praxloop.pro/healthz`.

### `praxloop hook-stop`

Reads Claude Code `Stop` hook JSON from `stdin` and decides whether to allow or block stopping based on `.praxloop/stop`, `.praxloop.json`, and live `get_next_step` status.

### `praxloop --version` / `praxloop help`

Prints the installed CLI version or command usage.

## License

MIT
