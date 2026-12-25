# praxloop

Zero-dependency CLI for connecting local coding clients to the hosted Praxloop MCP server (`https://praxloop.pro/mcp`), running the quota-resilient local supervisor (`npx praxloop run`), installing the Claude Code Stop hook, maintaining single-file `.praxloop.json` hygiene, managing local setup preferences, diagnosing workspace/server health, streaming live project status, and hashing visual evidence.

Requires Node.js 22 or newer. Zero external dependencies (Node.js built-ins only).

## Quick Start

```bash
npx praxloop init
npx praxloop init --hook
npx praxloop run --auto-approve
npx praxloop status --live
```

## Commands

### `praxloop run`

Quota-resilient local supervisor that reads `.praxloop.json`, loads your live `AWAITING_USER_SETUP` project settings (`enabled_clis`, `cli_role_mapping`, `infinite_loop`, `visual_review`, `checkpoints_mode`, custom rules, and rule packs), applies any CLI flag overrides via `control_project`, and keeps your build progressing across quota resets:

- **Multi-CLI failover:** When 2 or more CLIs are configured (`claude`, `codex`, `cursor-agent`, `agy`, `gemini`, `opencode`) and one hits a usage/rate limit, prefers MCP-configured fallbacks (warning if a fallback CLI needs `npx praxloop init --client <target>`), immediately switches to the next available configured CLI without sleeping, and updates the live cooldown/failover banner on `/p/:viewId`. Passing `--agents` automatically includes the host/primary CLI alongside your failover list in `enabled_clis`.
- **GUI-to-CLI resume (`0.7.0`):** Sends `User-Agent: praxloop-cli/0.7.0` on MCP JSON-RPC requests and automatically promotes projects originally started in GUI-only or `chat_only` clients (`claude_desktop`, `chatgpt`) by passing a non-GUI `client_name` (`claude_code`, `cursor`, `antigravity`, `opencode`, `codex`, `gemini_cli`, or `other`) and `client_environment: "local_coding_agent"` to `control_project(action="use")`, preserving `detected_clis`, `enabled_clis`, `cli_role_mapping`, and `--auto-approve`.
- **Automatic cooldown wait & resume:** Sleeps only when all configured agents are on cooldown (unless `--no-wait-on-limit` is set). Parses reset timestamps across 4 formats (Unix epoch, ISO/UTC timestamps, relative spans, and clock times with timezone support) plus a 60-second safety buffer (or falls back to `--retry-minutes`), acquires an OS wake-lock when `--keep-awake` is active, polls Praxloop every 60 seconds so dashboard `Pause`, `Stop Infinite Loop`, `.praxloop/stop`, or `Ctrl+C` takes effect immediately, and resumes via `get_next_step`.
- **Live ANSI terminal status box & Morning / Exit Summary (`0.7.0`):** When `stdout.isTTY` is true and neither `--json` nor `--plain` is set, displays a compact bordered panel with project, phase, cycle, CLI failover rail (`claude [cooldown] -> codex [active]`), live ticking cooldown countdown with wake-lock indicator during sleep, and elapsed run time. On exit across all completion, pause, stop, signal, and error paths, clears active cooldown banners and prints a clean Morning / Exit Summary (duration, cycles/turns, CLIs used and failovers, final phase/reason, and `/p/:viewId` tracker URL without ever printing `project_token`; or `{ event: "exit_summary", ... }` when `--json` is set).
- **Normal mode vs Infinite Loop:** Exits `0` cleanly in normal mode once the project reaches `PRODUCTION_COMPLETE` or a user-action phase (`AWAITING_USER_SETUP`, `AWAITING_BLUEPRINT_APPROVAL`, `AWAITING_USER_ACCEPTANCE`, `AWAITING_CREDENTIALS`, or `paused`). When exiting `0` at `PRODUCTION_COMPLETE` outside `--json`, prints a single non-blocking GitHub star note. When `infinite_loop` is enabled, continues across cycles and quota resets until explicitly paused or stopped.
- **Safety, logs & process control:** Spawns headless CLIs (`claude -p`, `codex exec --sandbox workspace-write`, `cursor-agent -p`, `agy -p`, `gemini -p`, `opencode run`) with `shell: false`, requires explicit local opt-in (`--auto-approve`, `PRAXLOOP_AUTO_APPROVE=1`, or interactive TTY confirmation) before enabling skip-permission flags locally, injects temporary `PATH` wrapper shims blocking unattended `git push`, `gh`, `npm publish`, and `cargo publish` across all 6 CLIs, streams redacted output to `.praxloop/logs/run-<timestamp>.log` (never printing or passing `project_token` in argv/stdout/logs), recovers from context-window/turn-cap exits, stops after `--max-failures` consecutive non-limit crashes or zero-progress spin exits, and terminates the full child process tree on exit or `Ctrl+C`.

Options:
- `--agent <cli>`: Run a single CLI (`claude`, `codex`, `cursor-agent`, `agy`, `gemini`, `opencode`).
- `--agents <list>`: Comma-separated ordered failover list of CLIs.
- `--auto-approve`: Opt in locally to skip-permission flags (or set `PRAXLOOP_AUTO_APPROVE=1`).
- `--visual-review=allow|deny` (or `--visual_review:allow|deny`): Override `visual_review` via `control_project` before running.
- `--infinite-loop=allow|deny` (or `--infinite_loop:allow|deny`): Override `infinite_loop` via `control_project` before running.
- `--checkpoints=<mode>` (or `--checkpoints <mode>`): Override `checkpoints_mode` (`none`, `uat`, `blueprint_and_uat`).
- `--retry-minutes <n>`: Positive integer minutes (`1..1440`, default `15`) when a reset timestamp cannot be parsed.
- `--keep-awake` / `--no-keep-awake`: Acquire an OS wake-lock during cooldown sleep (`true` by default).
- `--no-wait-on-limit`: Exit `1` immediately instead of waiting when all configured CLIs hit usage limits.
- `--max-failures <n>`: Consecutive non-limit crashes or zero-progress spins before stopping (`1..20`, default `3`).
- `--dry-run`: Print resolved config, overrides, and spawn command without executing a child CLI.
- `--plain`: Disable the live ANSI terminal status box and emit plain log lines even on a TTY.
- `--dir <path>`: Target project directory (defaults to current working directory).
- `--json`: Emit structured JSON status events.

### `praxloop init`

Detects installed clients (`claude-code`, `claude-desktop`, `cursor`, `vscode`, `antigravity`, `codex`, `gemini`, `opencode`, `windsurf`) and configures `https://praxloop.pro/mcp`:

- Creates a `.bak` backup before editing any existing JSON or TOML config file.
- Merges `praxloop` into `mcpServers` (or `servers` in `.vscode/mcp.json` for VS Code, `mcp` for OpenCode in `~/.config/opencode/opencode.json`, `[mcp_servers.praxloop]` for Codex, and `~/.codeium/windsurf/mcp_config.json` for Windsurf) while preserving existing server entries.
- For Claude Code, runs (or prints with `--no-exec`) `claude mcp add --transport http --scope user praxloop https://praxloop.pro/mcp`.
- Runs workspace `.praxloop.json` hygiene automatically (deletes unrelated `.praxloop*.json` variants and archives `.praxloop-old*.json` files into `.praxloop/confighistory/` without touching `.praxloop-rules.md` or `.praxloop-rules.json`).
- Creates `.praxloop/references/` and `.praxloop/references/README.txt` if absent (never deleting existing user files). Supports up to 25 local-only reference files across images (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.svg`, `.avif`), videos (`.mp4`, `.webm`, `.mov`, `.mkv`), and docs (`.txt`, `.md`, `.pdf`, `.json`), read locally on disk without uploading assets to Praxloop servers.
- Appends `.praxloop.json`, `.praxloop-old*.json`, and `.praxloop/` to `.gitignore` without duplicating existing entries.
- With `--hook` (or `--global-hook`), installs the Claude Code `Stop` hook script and merges it idempotently into `.claude/settings.json` (or `~/.claude/settings.json`) with `.bak` backups.
- Verifies a live StreamableHTTP MCP handshake against `https://praxloop.pro/mcp` (`initialize` + `tools/list` confirming 22 tools) and prints a 1-line starter prompt (or embeds `handshake` and `starter_prompt` in `--json` output, falling back to a non-fatal warning if offline).

Options:
- `--client <list>`: Comma-separated targets (`claude-code,cursor,vscode,antigravity,claude-desktop,codex,gemini,opencode,windsurf`).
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

Verifies Node.js `>= 22`, `.praxloop.json` validity (masked token), single-file config hygiene and `.praxloop/confighistory/`, `.gitignore` entries, `.praxloop/references/` (up to 25 local reference files) and `README.txt`, `~/.praxloop-prefs.json` schema, detected CLIs, Claude Code Stop hook status, `/healthz` (`db_connected` and `status`), and live `/mcp` (`initialize` version `1.8+` / `1.9.0` and `tools/list` count `22`).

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

Computes a JSON array of `{ path, label, size_bytes, sha256 }` entries for `submit_visual_review.inspected_files`, `reference_files`, or `local_evidence_paths`. Rejects missing files, directories, symlinks, paths outside the workspace (unless `--allow-external` is passed), 0-byte files, images/docs over 25,000,000 bytes, and videos (`.mp4`, `.webm`, `.mov`, `.mkv`) over 250,000,000 bytes.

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

Options:
- `--live`: Fetch live server state (`phase`, `cycle`, `infinite_loop`, `visual_review`, `active_rule_packs`, `checkpoints_mode`, `enabled_clis`, `cli_role_mapping`, `paused`, `runner_cooldown`) via `get_project_report` / `get_next_step` without writing mutable state into `.praxloop.json` and without printing `project_token`.
- `--dir <path>`: Project directory containing `.praxloop.json`.
- `--json`: Emit machine-readable JSON output.

### `praxloop check`

Checks whether `claude`, `codex`, `cursor-agent`, `agy`, `gemini`, and `opencode` are available on `PATH`, and verifies connectivity to `https://praxloop.pro/healthz`.

### `praxloop hook-stop`

Reads Claude Code `Stop` hook JSON from `stdin` and decides whether to allow or block stopping based on `.praxloop/stop`, `.praxloop.json`, and live `get_next_step` status.

### `praxloop --version` / `praxloop help`

Prints the installed CLI version or command usage.

### Update Notifications (`0.7.0`)

Interactive CLI commands read `~/.praxloop-update-check.json` synchronously on startup without blocking command execution. When the local cache is older than 24 hours (with a 1-hour negative cache backoff on offline errors), the CLI triggers a detached background check against `https://registry.npmjs.org/praxloop/latest` (1.2-second timeout, zero dependencies). When a newer version is cached, the CLI prints a yellow update warning on `stderr` with the exact `npx --yes praxloop@latest` and `npm install -g praxloop@latest` commands.

Update notifications are automatically suppressed when `--json`, `--version`, `help`, `hash`, `hook-stop`, `CI=true`, or `PRAXLOOP_NO_UPDATE_NOTIFIER=1` is set, and fall back to plain text on non-TTY streams or when `NO_COLOR` is set. Network or offline errors fail silently without affecting exit codes.

## License

MIT
