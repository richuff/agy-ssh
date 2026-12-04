# agy-ssh

> **🌐 [中文版 / Chinese Documentation](./README.zh-CN.md)**

An embedded SSH server manager and persistent shell session environment for Google Antigravity. Provides a dedicated **SSH Manager** sidebar panel, an interactive Linux-style terminal, and a comprehensive **Model Context Protocol (MCP)** toolset for AI agents.

All data is processed strictly locally; the internal API listens exclusively on `127.0.0.1`.

---

## Key Features

- **Long-lived Persistent Shell Sessions**:
  - Sessions stay active in-memory **until Antigravity restarts**.
  - **Full state retention**: continuous commands retain working directory (`cd /path`), exported environment variables (`export KEY=val`), activated Python virtual environments (`source venv/bin/activate`), and custom shell aliases.
  - Built-in 15-second SSH2 keepalive ping prevents idle dropouts from firewalls or remote hosts.
  - Automatic reconnection ensures sessions are available on-demand.
  - Shell file descriptors **8 and 9 are reserved** for command completion markers. Redirecting stdout/stderr is supported; closing or reassigning the reserved descriptors can cause a command timeout and connection reset. Output from background jobs is not isolated between commands.

- **Unified Session Pool & Realtime Execution Mirroring**:
  - The sidebar Web UI terminal and AI chat agents (via MCP) **share the same connection and session pool**.
  - Central in-memory log buffer records all command executions and outputs.
  - MCP tool executions from the chat window stream into the corresponding server terminal in real-time with zero extraneous blank lines, matching standard Linux console output format:
    ```bash
    user@remote-host:/var/www$ git status
    On branch main
    nothing to commit, working tree clean
    ```

- **Deep Model Context Protocol (MCP) Integration**:
  - Automatically registers the `ssh-manager` MCP server with eager and lazy-loaded tools for chat and background agents:
    - `ssh_list_servers`: List configured SSH servers.
    - `ssh_session_start`: Spawn an interactive persistent shell on a target server.
    - `ssh_session_send`: Execute commands in a persistent session while preserving `cwd` and environment.
    - `ssh_session_list`: Inspect active sessions, including working directories, uptime, and idle duration.
    - `ssh_session_close`: Terminate specific or all active sessions.
    - `ssh_execute`: One-shot remote execution (transparently reuses active persistent sessions).
    - `ssh_health_check`: Retrieve CPU, memory, disk usage, and system load.
    - `ssh_connection_status`: Check and manage the underlying SSH pool.
    - `ssh_upload` / `ssh_download`: High-speed SFTP file transfers.
    - `ssh_history`: View audited command execution logs.

- **Server & Credential Management**:
  - Automatically parses and imports host definitions from `~/.ssh/config`.
  - Supports private keys (with passphrase) and password credentials.
  - Sensitive credentials are encrypted locally using AES-256-GCM.
  - Clean search bar with instant autocomplete and focus ring optimization.

- **Safety Guardrails & Local Audit**:
  - Intercepts destructive patterns (e.g., `rm -rf /`, `mkfs`, `dd of=/dev/*`, fork bombs, accidental `shutdown`/`reboot`).
  - Full audit trail recorded in `~/.agy-ssh/audit.log`.

---

## Installation

### From Antigravity Plugin Manager or CLI

Install directly from the GitHub repository:

```bash
agy plugin install https://github.com/richuff/agy-ssh
```

Or clone into your local Antigravity plugin directory:

```bash
# Windows
git clone https://github.com/richuff/agy-ssh.git %USERPROFILE%\.gemini\config\plugins\agy-ssh

# Linux / macOS
git clone https://github.com/richuff/agy-ssh.git ~/.gemini/config/plugins/agy-ssh
```

Restart Antigravity or reload plugins. The **SSH Manager** item will appear in your Antigravity navigation menu.

---

## Architecture

```
agy-ssh/
├── mcp-server.mjs          # MCP Server (Stdio JSON-RPC 2.0 for Chat & Agent tools)
├── mcp_config.json         # MCP service registration descriptor
├── plugin.json             # Antigravity plugin manifest
├── skills/
│   └── agy-ssh/
│       └── SKILL.md        # Agent workflow guide and instruction rules
└── sidecars/ssh-panel/
    ├── bootstrap.mjs       # Process supervisor: launches HTTP backend & CDP injector
    ├── server.mjs          # Persistent local HTTP API daemon (127.0.0.1:18761)
    ├── main.mjs            # CDP injector injecting UI into Antigravity
    ├── panel.js            # Frontend terminal, server manager & session viewer
    └── sidecar.json        # Sidecar process configuration
```

---

## MCP Tools Reference

When chatting with Antigravity models or delegating to agents, the following tools are available out-of-the-box:

| Tool | Parameters | Description |
|---|---|---|
| `ssh_list_servers` | None | Lists all saved and imported SSH servers |
| `ssh_session_start` | `server`, `name` (optional), `alias` (optional) | Starts a persistent shell session and returns ID + short alias |
| `ssh_session_send` | `session`, `command`, `timeout`, `verbose`, `maxOutputChars` | Sends a command to a persistent session (ID or alias) |
| `ssh_session_list` | `server` (optional) | Lists active persistent sessions with alias, cwd, and status |
| `ssh_session_close` | `session` | Closes a specific session (ID or alias) or `'all'` |
| `ssh_execute` | `server`, `command`, `cwd`, `timeout`, `verbose`, `maxOutputChars` | Executes command on remote server (reuses session by default) |
| `ssh_exec_batch` | `server`, `commands[]`, `timeout`, `stopOnError`, `maxOutputChars` | Executes up to 20 commands sequentially with per-command exit codes |
| `ssh_health_check` | `server`, `detailed` | Inspects remote CPU, memory, disk, and load |
| `ssh_upload` | `server`, `localPath`, `remotePath` | SFTP upload local file to remote host |
| `ssh_download` | `server`, `remotePath`, `localPath` | SFTP download remote file to local machine |
| `ssh_history` | `limit`, `server`, `search`, `success` | Views command execution and audit log |

---

## Local HTTP API Endpoints

The internal daemon runs locally on `127.0.0.1:18761`:

| Endpoint | Method | Purpose |
|---|---|---|
| `/api/status` | GET | Service status, server count, and active session count |
| `/api/servers` | GET, POST, PUT, DELETE | Server configuration management |
| `/api/servers/import-ssh` | POST | Incrementally import hosts from `~/.ssh/config` |
| `/api/credentials` | GET, POST, DELETE | Credential and auth profile management |
| `/api/exec/batch` | POST | Execute multiple commands sequentially in one session |
| `/api/terminal/logs` | GET, DELETE | Query or clear in-memory terminal logs |
| `/api/files/*` | GET, POST | Remote file explorer (`list`, `upload`, `mkdir`, `delete`, `read`) |
| `/api/known-hosts/remove` | POST | Reset a host fingerprint in both trust stores; requires `host` and explicit `port` (1–65535) |
| `/api/exec` | POST | Execute command via persistent session pool |
| `/api/sessions/start` | POST | Explicitly spawn interactive persistent session |
| `/api/sessions/send` | POST | Send command to persistent session `{ session, command }` |
| `/api/sessions/list` | GET, POST | Query active sessions, CWD, and idle time |
| `/api/sessions/close` | POST | Close persistent session |
| `/api/connection/status`| POST | Inspect or reconnect connection pool |
| `/api/health-check` | POST | Retrieve CPU, memory, disk & system load |
| `/api/sftp/upload` | POST | SFTP file upload `{ server, localPath, remotePath }` |
| `/api/sftp/download` | POST | SFTP file download `{ server, remotePath, localPath }` |
| `/api/history` | GET | Full command history by default; `?view=commands` returns `{ ok: true, commands: [...] }` with the first 20 unique nonempty commands in existing newest-first order, without output/metadata |
| `/api/test` | POST | Test connectivity and credentials `{ server }` |

Safety and lifecycle notes:
- Online `/api/files/read` and `/api/files/download` accept regular files only, enforce a 10 MiB limit while reading, and stop stalled downloads after 30 seconds. These limits do not apply to the local-path `/api/sftp/download` tool.
- Changing authentication fields or deleting a credential role closes affected active and in-flight sessions. Reconnect to use the current credentials; a display-name-only role edit does not interrupt sessions.
- Creating a credential without an explicit ID uses a random `cred-<UUID>` identity, not a timestamp. Same-millisecond requests and clock rollback cannot silently overwrite a previous credential; an accidental generated-ID collision returns HTTP 409 without saving or disconnecting sessions. Existing IDs (including timestamp IDs) and explicit-ID edit/upsert/delete behavior remain supported; no migration is required. This prevents future collision overwrites, not recovery of data already overwritten by older versions. Run `node --test tests/credential-id-regressions.test.mjs` for the deterministic and local-HTTP regressions.
- Renaming a server preserves established sessions but cancels in-flight connections under the old name; retry with the new name.
- One-shot ssh2 execution contains stdout/stderr channel errors and synchronous exec setup exceptions, retains already-decoded output on failures, and settles immediately if the connection closes before command completion. A late ready event after timeout cannot dispatch the command; an exec channel returned after expiry is closed and late errors are absorbed. No command replay is added. A command already dispatched before the deadline may still run remotely; this is not a remote-cancellation guarantee or a redesign of persistent sessions. Regression: `node --test tests/oneshot-lifecycle.test.mjs`.
- Persistent-shell channel/connection failures are handled during initialization, idle periods and running commands. Failed initialization clears its deadline, fallback timer and data listener; late ready/shell callbacks cannot resurrect the failed connection. A dispatched command returns failure with captured output immediately instead of waiting for its full timeout, and is not replayed or sent through one-shot fallback. Only queued, not-yet-run commands reconnect on a fresh transport; stale events are ignored. Reconnection can lose shell cwd/environment state, and transport closure does not guarantee remote process cancellation. Regression: `node --test tests/persistent-transport.test.mjs`.
- File-list, Base64-upload, and mkdir operations release acquired SFTP subsystems when they succeed or fail, including path-resolution errors and synchronous transport exceptions. Listing releases its subsystem before Shell fallback. SFTP-open failures clear acquisition timers, and handles delivered after an open timeout are closed. Cleanup does not close the shared persistent SSH session; this does not add operation deadlines for unresponsive list/upload/mkdir callbacks.
- When SFTP directory listing falls back to a shell, browsing runs in a subshell so it does not change the persistent terminal working directory. Failure to enter the requested directory is an error; `ls` option compatibility retries stay inside the requested directory and cannot silently list the original directory instead.
- File-manager paths and new directory names are literal: leading/trailing spaces and tabs are preserved instead of trimmed. This prevents operations from silently targeting a whitespace-stripped neighbor. Empty deletion paths remain invalid; remove accidental whitespace explicitly when typing paths. This does not add support for arbitrary non-UTF-8 filesystem names.
- File deletion resolves the parent directory on the remote filesystem, preserving symlink/`..` semantics without following the final symlink. Paths ending in `.` or `..` are rejected. Host-key resets preserve other aliases sharing the same known_hosts row and do not remove revocation policy records.

### Identity isolation and response handling

- Loading malformed, unreadable, or structurally invalid server/credential JSON fails explicitly without first-run import or overwriting the file. Only missing files use defaults; dangling config symlinks are errors. Invalid private host-pin JSON rejects host verification instead of restarting TOFU. New/reset pins update their cache only after successful persistence. Corrupt history is reported on explicit reads; post-command history logging skips the damaged file without triggering command fallback. After repairing an initially unreadable/invalid file, retry the operation. These checks do not hot-reload already cached valid files.
- Delayed history writes contain filesystem failures instead of terminating the daemon. A failed flush logs an error and keeps the bounded in-memory history dirty; the next recorded command or normal shutdown retries it, without a background retry loop. Shutdown still closes SSH/HTTP resources if the final write fails. This is best-effort persistence: history remaining unwritten at process exit is lost, and this does not add crash durability. Regression: `node --test tests/history-write-regressions.test.mjs`.
- Server and credential configuration is read as detached snapshots and published to the in-memory cache only after the file replacement succeeds. Failed saves leave the last committed cache unchanged and do not trigger session invalidation. Saving a new credential and binding it to a server spans two files, not a crash-atomic transaction: a binding failure attempts credential rollback; if rollback also fails, the API reports it explicitly and an unbound credential may remain.
- Session IDs are generated by the backend; passing an `id` to session creation is rejected with HTTP 400. Use `alias` for a client-selected label. Disconnect cancels both connected and connecting sessions; its `closed` count includes cancelled in-flight connections.
- Default-session reuse requires the same authentication identity (credential role, username, key path, and decrypted password). Conflicting identities receive HTTP 409 without fallback: disconnect the old session or explicitly create a separate session. Explicit session IDs retain their identity; conflicting authentication overrides are rejected.
- The sidecar supervisor waits for its direct API/injector children to exit before normal shutdown completes. It requests termination, force-kills remaining children after 2 seconds, and reports failure with a nonzero exit if they still have not exited after another second. Child launch errors are handled explicitly. This does not guarantee cleanup if the supervisor itself is force-killed or of arbitrary descendant processes.
- The panel injector bounds DevTools discovery responses to 4 MiB and a 4-second total HTTP deadline, including trickling responses. CDP close/error immediately rejects pending requests; failed injection closes the old socket before retrying. These recovery limits are separate from SSH command timeouts.
- Malformed request URLs return HTTP 400. Unexpected request-handler rejections are contained at the HTTP boundary; failures after headers have been sent terminate only the affected response.
- JSON request bodies must be objects (an empty body is treated as `{}`). Ordinary routes accept up to 1 MiB; Base64 file uploads retain their explicit 80 MiB limit. Body reception has a 30-second total deadline, including trickling uploads. Invalid bodies, receive timeouts, and oversized bodies return HTTP 400, 408, and 413 respectively.
- MCP backend HTTP responses are UTF-8 decoded across chunk boundaries, capped at 32 MiB, and use a total request deadline (including time receiving the response). Truncated responses fail rather than leaving calls pending.
- Terminal log responses include an opaque `cursor` and a `reset` flag. Send the returned cursor in the next GET `/api/terminal/logs?server=...&cursor=...`, including after empty pages. New panel versions use monotonic sequence numbers instead of wall-clock timestamps, so same-millisecond entries and clock rollback do not skip retained logs. Restarting the backend or clearing a server rotates its stream epoch; `reset: true` means replace the displayed history. The legacy `since` timestamp filter remains available with its existing semantics, but new clients should use cursors. History remains bounded by the configured in-memory log limit; cursors do not recover evicted entries.
- Terminal polls are single-flight per current selection; stale terminal/directory responses cannot replace newer results. Empty online downloads are supported.

### Panel responsiveness

- Delayed upload/mkdir/delete completions refresh the directory only if their originating server is still selected; the remote operation itself is not cancelled on selection changes. Log polls that finish while the panel is closed discard the response before changing the DOM/prompt/cursor, so an unopened view does no late rendering and retained logs can be retried on reopening. Regression reproduction: `node tests/browser/panel-async-boundaries.mjs`.

**Current optimization round: closed after the consolidated review.** See [PERFORMANCE.md](PERFORMANCE.md) for the reviewed paths, measured results, reproduction commands and known boundaries. Further changes should be driven by a reproducible bottleneck/profile, not an indefinite list of speculative micro-optimizations.

- The closing pass reuses one natural-sort collator per remote directory listing, skips unchanged full-control/pagination property writes, and short-circuits server name/group search matches before formatting addresses. Sort order, control behavior and rendered snapshots match the baseline. Run all optional browser checks together with `npm run test:browser` after the documented runtime setup.

- Sidebar/file-pane drag updates are coalesced into one write per animation frame; releasing the pointer flushes and saves the final pending size. Unchanged clamped sizes do not write styles again.
- Terminal log entries are built off-DOM and inserted as one batch. The panel deduplicates and applies its retention limit before ANSI conversion/DOM construction, avoiding work for entries that would immediately be trimmed. The cursor still advances across the full response; backend history retention is unchanged. Empty/duplicate-only polls avoid scroll-layout reads, and unchanged prompts avoid rebuilding HTML. Log polling pauses while the document is hidden and resumes immediately when visible; this does not disconnect SSH sessions.
- Identical directory loads for the current selection share their latest in-flight request. Completed requests are not cached, so an explicit refresh still fetches fresh contents.
- Directories larger than 200 entries use local previous/next pages of at most 200 entries plus the parent row. Counts cover the entire listing, ordering is unchanged, and page turns reuse the loaded snapshot without API calls. Fresh listings (including refreshes after file operations) start at the first page. Paging is hidden while loading or after an error. This bounds row DOM/formatting work, not network payload or in-memory listing size; browser Find searches only the mounted page.
- Command typing updates only command availability instead of refreshing all panel controls. Server search coalesces input events to the next animation frame using the latest query. Unchanged server-list markup preserves existing rows/focus, and unchanged connection indicators avoid attribute writes. This does not cache API responses or change connection-test behavior; filtering/markup generation and state scans still scale with the number of servers.
- Download Base64 conversion processes at most 1 MiB of encoded characters per chunk, yielding between chunks with `scheduler.yield()` or a timer fallback. Supported browsers use `Uint8Array.fromBase64`; older browsers use bounded `atob`/copy loops. This avoids one full-file JS byte-copy task, but still receives/parses the complete JSON response and allocates the full output array/Blob. It is not streaming; legacy timer yielding can increase total conversion latency.
- Log entries with at least 4,096 combined cleaned stdout/stderr characters use text nodes for their bodies when neither stream contains ESC, CR or NUL. This avoids HTML escaping/parsing for long plain text while keeping literal markup inert. Small messages and control/ANSI-containing entries retain the original HTML conversion path; output is not truncated beyond existing edge-newline trimming. This does not bound layout/paint cost or virtualize long output.
- Once the host sidebar is available, menu recovery observes child-list changes only on the navigation element and its ancestor chain, not the whole document subtree. Missing sidebars temporarily use broad discovery, narrowing again after remount; structural ancestor changes refresh the scope. Startup retries, periodic missing-menu checks and visibility recovery remain. This avoids unrelated deep editor/log mutation records in steady state, not all observer activity.
- The recent-command menu requests the compact `/api/history?view=commands` view rather than full history output/metadata. It accepts legacy full-history responses from older backends, preserves unchanged buttons/focus, and ignores stale responses. Every load still requests fresh data; this does not cache API results or change the default full-history/MCP response, history retention, or initial disk read/parse.
- Hidden documents cancel log polling, menu keepalive/startup-retry intervals and pending menu repairs instead of merely skipping work inside timer callbacks. Visibility restore mounts/checks the menu immediately and syncs an open terminal, then re-arms one interval per task. Visible log cadence stays at 1.2 seconds; closing the panel stops log polling. Cleanup prevents stale open/resume callbacks from re-arming maintenance. This does not stop SSH commands/transfers, disconnect sessions, or cancel every API/deadline/one-shot timer.
- Backend cursor-based terminal log queries locate the unread tail from the end of the retained, sequence-ordered list, stopping at the first already-read entry. Idle queries inspect at most one entry; a small delta inspects the new entries plus one boundary rather than the entire history. API responses, ordering, retention, stream-reset handling and legacy timestamp queries remain unchanged. This reduces selector scans, not poll frequency, response payload or JSON serialization; full/reset responses still return all retained logs.
- Server-list rendering lazily builds a credential-ID index scoped to that one render, sharing it between username/address search and row markup. This replaces repeated linear credential searches in large lists while preserving session-username priority, the first duplicate-ID match and fallback users. Each render sees fresh snapshots and in-place edits; standalone current-server formatting remains a direct lookup. The temporary Map costs O(credential count) space/build work when used, so small lists or early matches do not imply a speedup. No cross-render/API cache is added.
- Run `npm test` for deterministic regressions. An optional Linux x64 Chromium comparison with a mocked API is documented in [tests/browser/README.md](tests/browser/README.md). Its operation counts are not a production FPS guarantee.

---

## Session tabs and file previews

- Terminal tabs select independent persistent sessions. Commands explicitly target the selected session and retain credential checks; a failed session start does not retry through another execution mode. Persistent MCP exec/batch logs carry session identity so they appear in the matching tab.
- File operations use the selected session (including its relative-path context). Switching tabs does not cancel an already-issued operation; late directory/log/preview responses cannot replace another tab's view.
- Click a file to preview text/code or supported images. Preview reads are capped at **512 KiB**, including when directory metadata is missing or stale. Text views mount at most **3,000 lines** with an explicit notice; copy/download preserves the complete accepted file. Larger or binary files can be downloaded using the title-bar icon; normal downloads retain the existing 10 MiB limit. Highlighting is heuristic, not a language parser or terminal emulator.
- Preview image object URLs are released on replacement, close and cleanup. The injected panel version is `20261201-v24` so an older same-port panel is replaced during reinjection.

## Release readiness

See [RELEASE_GATE.md](RELEASE_GATE.md) for the scope freeze and required Linux/Windows Node 22/24 checks, explicit skip coverage, browser comparisons and real Antigravity/SSH acceptance checklist. Passing Linux/mock tests alone is not release approval; this repository version is not automatically tagged or declared stable by a test count.

## License

[MIT License](LICENSE) © [richuff](https://github.com/richuff)
