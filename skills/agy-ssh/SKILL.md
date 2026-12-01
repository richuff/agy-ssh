---
name: agy-ssh
description: Manage and execute commands on remote SSH servers using persistent sessions and MCP tools. Connect to servers, run commands with context and environment retention, monitor system health, and manage sessions across Antigravity chat and sidebar UI.
---

# SSH Manager (agy-ssh)

Provides SSH server management, persistent shell sessions, and `ssh-manager` MCP tools shared with the Antigravity sidebar UI.

## Usage & Token-Saving Rules

1. **When to use native `ssh` vs `agy-ssh`**: For 1–2 simple one-off commands with a known host/key, native `run_command` (`ssh host "cmd"`) uses slightly fewer tokens (avoids `call_mcp_tool` wrapper and initial `ssh_list_servers` round-trips). Use `agy-ssh` for 3+ stateful steps (`cwd`/env/virtualenv persistence), plugin-managed credentials, or sidebar UI session sharing.
2. **Prefer `ssh_execute` directly**: It automatically creates and reuses a persistent session on the server (`cwd`, env vars, virtualenvs persist). Do NOT call `ssh_session_start` first unless you need multiple isolated sessions on the same server.
3. **Batch commands**: Combine related read-only checks into a single `ssh_execute` call (e.g. `pwd && ls -la && tail -n 50 app.log`) and pipe large outputs (`| head -n 50`, `| tail -n 50`) to minimize round-trips and token usage.
4. **Compact tool signatures** (use directly with `call_mcp_tool` without reading schema JSONs first):
   - `ssh_list_servers`: `{}`
   - `ssh_execute`: `{ server, command, cwd?, timeout?, verbose?, maxOutputChars? }`
   - `ssh_exec_batch`: `{ server, commands[], timeout?, stopOnError?, maxOutputChars? }`
   - `ssh_session_start`: `{ server, name?, alias? }`
   - `ssh_session_send`: `{ session, command, timeout?, verbose?, maxOutputChars? }` (`session` accepts ID or alias)
   - `ssh_session_list`: `{ server? }`
   - `ssh_session_close`: `{ session }` (`"all"` closes all)
   - `ssh_upload` / `ssh_download`: `{ server, localPath, remotePath }`
   - `ssh_health_check`: `{ server, detailed? }`
   - `ssh_connection_status`: `{ action: "status"|"reconnect"|"disconnect"|"cleanup", server? }`
   - `ssh_history`: `{ limit?, server?, search?, success? }`
