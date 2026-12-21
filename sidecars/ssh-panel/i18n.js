/**
 * i18n.js — agy-ssh bilingual support (English default / Simplified Chinese)
 *
 * Appended by main.mjs after panel.js as a zero-invasive DOM post-processor.
 * - Default language: English ('en'), persisted in localStorage['agy-ssh:lang'].
 * - Adds a crisp Settings gear button + [ EN | 中文 ] popover inside the topbar.
 * - Switching languages updates the entire SSH panel live without reload:
 *   'en' translates UI text/attributes; 'zh' restores saved originals from WeakMap.
 * - Observes only #__agy_ssh_root__ and skips user/remote data regions so remote
 *   command output, filenames, server names, and preview code are never altered.
 */
(() => {
  var ROOT_ID = "__agy_ssh_root__";
  var STYLE_ID = "__agy_ssh_i18n_style__";
  var LANG_KEY = "agy-ssh:lang";
  var CN = /[\u4e00-\u9fa5]/;

  if (window.__agy_ssh_i18n_ready && window.__agy_ssh_i18n) {
    window.__agy_ssh_i18n.apply();
    return "i18n-ready";
  }

  /* ---------------- Exact UI String Dictionary (zh -> en) ---------------- */
  var EXACT = {
    // Settings popover & top bar
    "设置": "Settings",
    "语言": "Language",
    "折叠或展开服务器列表": "Toggle server list",
    "折叠 / 展开左侧服务器列表": "Toggle server sidebar",
    "SSH 终端管理器": "SSH Manager",
    "未选择主机": "No host selected",
    "测试当前服务器 SSH 连接": "Test SSH connection",
    "测试连接": "Test",
    "编辑当前服务器配置": "Edit server configuration",
    "编辑": "Edit",
    "管理已保存的账号密码与密钥凭据": "Manage saved passwords and SSH keys",
    "凭据": "Credentials",
    "打开 / 关闭远程文件管理器": "Toggle remote file explorer",
    "文件面板": "Files",
    "切换文件面板停靠位置（右侧边栏 / 底部边栏）": "Switch file panel dock position (right / bottom)",
    "当前：底部停靠（点击切换为右侧停靠）": "Docked at bottom (click to dock on right)",
    "当前：右侧停靠（点击切换为底部停靠）": "Docked on right (click to dock at bottom)",
    "关闭 SSH 管理": "Close SSH Manager",
    "关闭面板": "Close panel",

    // Sidebar
    "服务器": "Servers",
    "添加服务器": "Add server",
    "添加新服务器": "Add new server",
    "新建": "New",
    "刷新列表": "Refresh list",
    "刷新服务器列表": "Refresh server list",
    "按名称、地址或分组搜索服务器": "Search servers by name, address, or group",
    "搜索主机…": "Search hosts…",
    "拖动调整服务器列表宽度（双击重置）": "Drag to resize server list (double-click to reset)",
    "还没有服务器": "No servers yet",
    "点击上方「新建」配置 SSH 主机。": 'Click "New" above to add an SSH host.',
    "无法加载服务器": "Unable to load servers",
    "确认本地服务已启动后点击刷新。": "Ensure the local service is running, then click refresh.",
    "没有匹配的服务器": "No matching servers",

    // Connection / service states
    "测试连接中…": "Testing…",
    "连接正常": "Connected",
    "连接失败": "Connection failed",
    "未测试": "Not tested",
    "本地服务不可用": "Local service unavailable",
    "本地服务返回错误": "Local service returned an error",
    "正在刷新…": "Refreshing…",
    "执行中…": "Running…",
    "保存凭据中…": "Saving credentials…",
    "更新主机指纹中…": "Updating host key…",

    // Banners
    "主机指纹验证失败。请确认远程主机指纹变更安全后再更新。": "Host key verification failed. Verify the remote fingerprint change is safe before updating.",
    "更新主机指纹": "Update Host Key",
    "保存登录凭据": "Save login credentials",
    "连接成功，是否保存这组登录凭据？": "Connected. Save these login credentials?",
    "仅本次使用的凭据会在关闭面板后自动清除。": "One-time credentials are cleared when you close the panel.",
    "仅本次使用": "This session only",
    "保存凭据": "Save Credentials",

    // Terminal header, tabs, welcome, input
    "SSH 终端": "SSH Terminal",
    "点击在文件管理器中打开此目录": "Click to open this directory in file explorer",
    "最近执行的命令历史": "Recent command history",
    "历史命令": "History",
    "清空终端屏幕": "Clear terminal output",
    "清屏": "Clear",
    "在当前服务器新建独立会话": "Open a new independent session on this server",
    "＋ 新会话": "+ New Session",
    "终端输出": "Terminal output",
    "SSH 命令": "SSH command",
    "输入远程命令并按回车执行…": "Enter a remote command and press Enter…",
    "发送": "Send",
    "执行命令": "Run command",
    "Antigravity MCP 执行": "Executed by Antigravity MCP",
    "✦ 已连接到": "✦ Connected to",
    "(持久化会话就绪)": "(persistent session ready)",
    "全域同步已启用：Antigravity（MCP 工具）及面板执行的所有命令与远程文件操作均实时同步。": "Live sync enabled: all commands and remote file operations from Antigravity MCP and this panel stay in sync.",
    "关闭此会话": "Close session",
    "已保存登录凭据。": "Login credentials saved.",
    "已移除旧指纹并备份 known_hosts。再次点选服务器可测试连接。": "Removed old host key and backed up known_hosts. Click the server again to test.",
    "创建会话失败": "Failed to create session",
    "关闭会话失败": "Failed to close session",
    "会话创建失败，命令未执行": "Failed to create session; command was not executed",

    // File explorer
    "拖动调整文件管理器大小": "Drag to resize file explorer",
    "远程文件管理器": "Remote Files",
    "选择本地文件上传（也支持直接拖拽文件到此区域）": "Select local files to upload (or drag & drop here)",
    "上传文件": "Upload",
    "新建文件夹": "New folder",
    "同步到终端当前工作目录 (CWD)": "Sync to terminal working directory (CWD)",
    "刷新当前目录": "Refresh directory",
    "返回上级目录 (..)": "Parent directory (..)",
    "远程目录路径": "Remote directory path",
    "输入远程路径回车跳转…": "Enter remote path and press Enter…",
    "选择并连接服务器后浏览文件": "Select and connect to a server to browse files",
    "未选择服务器": "No server selected",
    "未连接": "Not connected",
    "正在加载目录…": "Loading directory…",
    "无法读取远程目录": "Failed to read remote directory",
    "读取目录失败": "Failed to load directory",
    "加载失败": "Load failed",
    "目录分页": "Directory pagination",
    "上一页文件": "Previous page of files",
    "上一页": "Prev",
    "下一页文件": "Next page of files",
    "下一页": "Next",
    "准备就绪": "Ready",
    "支持拖拽文件上传": "Drag & drop to upload",
    "释放鼠标上传文件至当前目录": "Drop files to upload to current directory",
    "返回上级目录": "Parent directory",
    "上级目录": "Parent dir",
    "目录": "Folder",
    "当前目录为空（可拖拽文件至此上传）": "Directory is empty (drag files here to upload)",
    "上传失败": "Upload failed",
    "下载文件失败": "Failed to download file",
    "下载文件": "Download file",
    "读取文件失败": "Failed to read file",

    // File preview & toasts
    "仅显示前 3000 行；复制或下载可获取完整内容。": "Showing first 3,000 lines; copy or download for full content.",
    "会话已切换，请重新打开预览后下载": "Session changed. Reopen the preview to download.",
    "文件超过在线预览上限，请下载查看": "File exceeds preview limit. Please download to view.",
    "检测到二进制文件，暂不支持文本预览，请点击右上角下载图标。": "Binary file detected. Text preview is unavailable; click the download icon in the top-right.",
    "复制内容": "Copy content",
    "已复制文件内容": "File content copied",
    "复制失败": "Copy failed",

    // Dialog buttons & forms
    "删除服务器": "Delete Server",
    "取消": "Cancel",
    "关闭": "Close",
    "保存": "Save",
    "删除": "Delete",
    "创建": "Create",
    "确定": "OK",
    "添加并连接": "Add & Connect",
    "新建文件夹名称": "New folder name",
    "例如 logs 或 deploy": "e.g. logs or deploy",
    "请输入文件夹名称": "Please enter a folder name",
    "服务器名称": "Server Name",
    "例如 build-runner": "e.g. build-runner",
    "分组": "Group",
    "主机地址": "Host / IP",
    "留空时使用服务器名称": "Defaults to server name if blank",
    "端口": "Port",
    "SSH 用户名": "SSH Username",
    "输入或选择已保存的用户名": "Enter or select a saved username",
    "例如 pi": "e.g. pi",
    "选择已保存的用户名": "Choose a saved username",
    "已保存的用户名": "Saved usernames",
    "选择已保存的密码": "Select saved password",
    "SSH 密码（可选）": "SSH Password (optional)",
    "清除已填凭据": "Clear credential",
    "请填写服务器名称": "Please enter a server name",
    "服务器名称已存在": "Server name already exists",
    "密码登录需要 SSH 用户名": "Password authentication requires an SSH username",
    "请选择该用户保存的密码，或输入密码": "Select a saved password for this user, or enter one",
    "GitHub 的 SSH 地址已从服务器列表过滤": "GitHub SSH hosts are excluded from the server list",
    "已填入该用户保存的密码。": "Using saved password for this user.",
    "沿用这台服务器保存的 SSH 密钥。": "Using saved SSH key for this server.",
    "留空使用系统 SSH。新密码在连接成功后可选择保存。": "Leave blank to use system SSH. New passwords can be saved after connecting.",
    "请选择": "Select…",
    "本机私钥文件路径": "Local Private Key Path",
    "SSH 密码": "SSH Password",
    "留空时保留当前密码。": "Leave blank to keep the current password.",
    "请填写 SSH 用户名": "Please enter an SSH username",
    "已保存密码": "Saved password",
    "SSH 密钥": "SSH key",
    "还没有保存的凭据。": "No saved credentials yet.",
    "添加凭据": "Add Credential",
    "终端消息保留上限": "Terminal Message Limit",
    "达到上限后自动清除最早期消息，防止终端堆积过多导致界面卡顿（建议：30 ~ 200 条）。": "Automatically trims older entries once reached to keep the UI responsive (recommended: 30–200).",
    "请输入 10 到 500 之间的整数": "Please enter an integer between 10 and 500",

    // Backend server.mjs error messages displayed in UI
    "凭据角色已不存在，请编辑服务器并重新选择登录方式": "Credential no longer exists. Edit the server and choose a login method.",
    "服务器地址已变更，请刷新后重新连接": "Server address changed. Refresh and reconnect.",
    "ssh2 库未加载，无法使用持久化会话": "ssh2 library is not loaded; persistent sessions are unavailable",
    "ssh2 库未加载": "ssh2 library is not loaded",
    "连接/执行超时": "Connection / execution timed out",
    "SSH 连接在命令完成前关闭": "SSH connection closed before command completed",
    "会话已关闭": "Session closed",
    "SSH Shell 通道已关闭": "SSH shell channel closed",
    "登录身份与已有会话不一致，请先断开旧会话或显式创建新会话": "Login identity differs from the existing session. Close the old session or create a new one explicitly.",
    "服务器未找到": "Server not found",
    "服务器配置已变更，会话已取消": "Server configuration changed; session cancelled",
    "服务器配置已变更或会话已取消": "Server configuration changed or session cancelled",
    "服务器配置已变更，请刷新后重新连接": "Server configuration changed. Refresh and reconnect.",
    "凭据配置已变更，请刷新后重新连接": "Credential configuration changed. Refresh and reconnect.",
    "会话 ID 由服务器生成，请使用 alias 指定别名": "Session IDs are server-generated; use alias to name a session",
    "会话 ID 冲突，请重试": "Session ID collision; please retry",
    "日志游标无效": "Invalid log cursor",
    "请求体接收超时": "Request body timed out",
    "请求体 JSON 格式错误": "Malformed JSON request body",
    "请求体必须是 JSON 对象": "Request body must be a JSON object",
    "请求体接收中断": "Request body aborted",
    "请求体未接收完成": "Incomplete request body",
    "SSH 客户端未就绪": "SSH client not ready",
    "打开 SFTP 子系统超时 (15s)": "Timed out opening SFTP subsystem (15s)",
    "远程路径解析失败": "Failed to resolve remote path",
    "禁止删除根目录或以 . / .. 结尾的路径": "Cannot delete root directory or paths ending in . or ..",
    "禁止删除根目录、主目录或当前目录本身": "Cannot delete root, home, or current directory",
    "以 / 结尾的删除路径必须是实际目录": "A deletion path ending with / must be a directory",
    "目录非空或无权删除（当前仅支持删除文件或空目录）": "Directory is not empty or permission denied (only files and empty directories can be deleted)",
    "文件超过在线下载限制 (10MB)": "File exceeds online download limit (10 MB)",
    "SFTP 返回无效的读取长度": "SFTP returned an invalid read length",
    "仅支持下载普通文件": "Only regular files can be downloaded",
    "缺少名称": "Name is required",
    "名称已存在": "Name already exists",
    "未找到": "Not found",
    "缺少有效的登录凭据": "Valid login credentials are required",
    "服务器保存失败，凭据回滚也失败；可能保留未绑定凭据，请检查存储后重试": "Failed to save server and rollback credentials; an unbound credential may remain",
    "凭据 ID 冲突，请重试": "Credential ID collision; please retry",
    "缺少角色名称": "Credential name is required",
    "出于安全策略，默认禁用明文凭据导出接口": "Plaintext credential export is disabled by security policy",
    "凭据未找到": "Credential not found",
    "会话不属于指定服务器": "Session does not belong to the specified server",
    "缺少 server 参数": "Missing server parameter",
    "缺少 session 参数": "Missing session parameter",
    "缺少 session 或 command 参数": "Missing session or command parameter",
    "缺少 server 或 command": "Missing server or command",
    "缺少 server 或 filename 参数": "Missing server or filename parameter",
    "缺少 server 或目录名称 name": "Missing server or directory name",
    "缺少 server 或 path 参数": "Missing server or path parameter",
    "缺少 host": "Missing host",
    "必须指定有效的 port (1–65535)": "A valid port (1–65535) is required",
    "未知的 action": "Unknown action",
    "单次批量命令数量不能超过 20 条": "Batch execution is limited to 20 commands at once",
    "缺少 server 或非空 commands 数组": "Missing server or non-empty commands array",
    "maxBytes 必须为 1 到 10485760 之间的整数": "maxBytes must be an integer between 1 and 10485760",
    "server、localPath 和 remotePath 必须是非空字符串，且不能包含 NUL": "server, localPath, and remotePath must be non-empty strings without NUL",
    "server、remotePath 和 localPath 必须是非空字符串，且不能包含 NUL": "server, remotePath, and localPath must be non-empty strings without NUL",
    "[超时]": "[timed out]"
  };

  /* Dialog titles (matched strictly so preview filenames are never altered) */
  var DIALOG_TITLES = {
    "新建远程文件夹": "New Remote Folder",
    "删除远程文件/目录": "Delete Remote Item",
    "删除服务器": "Delete Server",
    "编辑服务器": "Edit Server",
    "添加服务器": "Add Server",
    "编辑凭据": "Edit Credential",
    "添加凭据": "Add Credential",
    "SSH 凭据管理": "SSH Credentials",
    "删除凭据": "Delete Credential",
    "终端消息上限设置": "Terminal Message Limit"
  };

  function plural(n, singular, pluralWord) {
    return Number(n) === 1 ? n + " " + singular : n + " " + pluralWord;
  }

  /* Dynamic template patterns (matched against trimmed text, preserving user params) */
  var PATTERNS = [
    [/^消息保留上限 (\d+) 条，点击可修改$/, function (_, n) { return "Retains up to " + n + " messages. Click to change"; }],
    [/^消息保留上限 (\d+) 条，点击修改（达到上限后自动清理早期消息）$/, function (_, n) { return "Retains up to " + n + " messages. Click to edit (auto-trims older entries)"; }],
    [/^上限 (\d+)$/, function (_, n) { return "Limit " + n; }],
    [/^(\d+) 个文件夹,\s*(\d+) 个文件$/, function (_, d, f) { return plural(d, "folder", "folders") + ", " + plural(f, "file", "files"); }],
    [/^已达到消息上限（(\d+) 条），早期消息已自动清理$/, function (_, n) { return "Message limit reached (" + n + "); older messages were automatically cleared"; }],
    [/^本地服务请求超时 \((\d+)s\)$/, function (_, s) { return "Local service request timed out (" + s + "s)"; }],
    [/^正在上传 \((\d+\/\d+)\): ([\s\S]+)…$/, function (_, p, name) { return "Uploading (" + p + "): " + name + "…"; }],
    [/^✦ 已上传文件 ([\s\S]+?) -> ([\s\S]+?) \(([^()]+)\)$/, function (_, name, dest, size) { return "✦ Uploaded " + name + " -> " + dest + " (" + size + ")"; }],
    [/^上传 ([\s\S]+?) 失败[:：]\s*([\s\S]+)$/, function (_, name, err) { return "Failed to upload " + name + ": " + trCore(err); }],
    [/^已成功上传 (\d+) 个文件至 ([\s\S]+)$/, function (_, n, dir) { return "Uploaded " + plural(n, "file", "files") + " to " + dir; }],
    [/^正在下载 ([\s\S]+)…$/, function (_, name) { return "Downloading " + name + "…"; }],
    [/^已下载 ([\s\S]+)$/, function (_, name) { return "Downloaded " + name; }],
    [/^下载失败[:：]\s*([\s\S]+)$/, function (_, err) { return "Download failed: " + trCore(err); }],
    [/^读取本地文件失败[:：]\s*([\s\S]+)$/, function (_, name) { return "Failed to read local file: " + name; }],
    [/^文件超过在线预览上限（([^）]+)），请点击右上角下载图标查看。$/, function (_, size) { return "File exceeds preview limit (" + size + "). Click the download icon in the top-right to view."; }],
    [/^正在加载预览 ([\s\S]+)…$/, function (_, name) { return "Loading preview for " + name + "…"; }],
    [/^已加载 ([\s\S]+)$/, function (_, name) { return "Loaded " + name; }],
    [/^预览失败[:：]\s*([\s\S]+)$/, function (_, err) { return "Preview failed: " + trCore(err); }],
    [/^将在 ([\s\S]+) 下创建$/, function (_, dir) { return "Will be created in " + dir; }],
    [/^已创建文件夹 ([\s\S]+)$/, function (_, name) { return "Created folder " + name; }],
    [/^确定要删除远程路径「([\s\S]+)」吗？此操作不可撤销。$/, function (_, p) { return 'Delete remote path "' + p + '"? This action cannot be undone.'; }],
    [/^已删除 ([\s\S]+)$/, function (_, name) { return "Deleted " + name; }],
    [/^确定删除「([\s\S]+)」的凭据？$/, function (_, name) { return 'Delete credentials for "' + name + '"?'; }],
    [/^确定删除「([\s\S]+)」？$/, function (_, name) { return 'Delete "' + name + '"?'; }],
    [/^已保存的密码 (\d+)$/, function (_, n) { return "Saved password " + n; }],
    [/^保存凭据失败[:：]\s*([\s\S]+)$/, function (_, err) { return "Failed to save credentials: " + trCore(err); }],
    [/^已新建会话\s*([\s\S]*?)\s*\(([^()]+)\)$/, function (_, alias, target) { return alias ? "Created session " + alias + " (" + target + ")" : "Created session (" + target + ")"; }],
    [/^新建会话失败[:：]\s*([\s\S]+)$/, function (_, err) { return "Failed to create session: " + trCore(err); }],
    [/^关闭会话失败[:：]\s*([\s\S]+)$/, function (_, err) { return "Failed to close session: " + trCore(err); }],
    [/^错误[:：]\s*([\s\S]+)$/, function (_, err) { return "Error: " + trCore(err); }],
    [/^请求失败[:：]\s*([\s\S]+)$/, function (_, err) { return "Request failed: " + trCore(err); }],
    [/^连接失败[:：]\s*([\s\S]+)$/, function (_, err) { return "Connection failed: " + trCore(err); }],
    [/^备份[:：]\s*([\s\S]+)$/, function (_, p) { return "Backup: " + p; }],
    [/^更新失败[:：]\s*([\s\S]+)$/, function (_, err) { return "Update failed: " + trCore(err); }],

    // Backend dynamic error patterns
    [/^一次性命令暂不支持 ProxyJump \(([^)]+)\) 与密码同时使用，请改用 SSH 密钥认证$/, function (_, j) { return "One-shot commands do not support ProxyJump (" + j + ") with password auth; use SSH key auth instead"; }],
    [/^持久化会话暂不支持 ProxyJump \(([^)]+)\)，请改用一次性执行或直连配置$/, function (_, j) { return "Persistent sessions do not support ProxyJump (" + j + "); use one-shot exec or direct connection"; }],
    [/^连接服务器 ([\s\S]+) 超时 \((\d+)s\)$/, function (_, srv, s) { return "Timed out connecting to " + srv + " (" + s + "s)"; }],
    [/^SSH 连接已关闭 \(([^)]+)\)$/, function (_, srv) { return "SSH connection closed (" + srv + ")"; }],
    [/^SSH连接已断开且重连失败[:：]\s*([\s\S]+)$/, function (_, err) { return "SSH connection lost and reconnect failed: " + trCore(err); }],
    [/^\[命令执行超时 \((\d+)ms\)，已重置会话流\]$/, function (_, ms) { return "[Command timed out (" + ms + "ms), session stream reset]"; }],
    [/^无效的会话别名[:：]\s*([\s\S]+)$/, function (_, v) { return "Invalid session alias: " + v; }],
    [/^会话别名已存在[:：]\s*([\s\S]+)$/, function (_, v) { return "Session alias already exists: " + v; }],
    [/^服务器未找到[:：]\s*([\s\S]+)$/, function (_, v) { return "Server not found: " + v; }],
    [/^会话未找到或已关闭[:：]\s*([\s\S]+)$/, function (_, v) { return "Session not found or closed: " + v; }],
    [/^会话未找到[:：]\s*([\s\S]+)$/, function (_, v) { return "Session not found: " + v; }],
    [/^会话 ([^\s]+) 属于服务器 ([^，]+)，与目标服务器 ([\s\S]+) 不匹配$/, function (_, sid, a, b) { return "Session " + sid + " belongs to " + a + ", not " + b; }],
    [/^请求体过大 \(超过 (\d+) 字节限制\)$/, function (_, n) { return "Request body too large (exceeds " + n + " byte limit)"; }],
    [/^在线下载超时 \((\d+)s\)$/, function (_, s) { return "Download timed out (" + s + "s)"; }],
    [/^命令被安全策略拒绝[:：]\s*([\s\S]+)$/, function (_, d) { return "Command blocked by security policy: " + d; }],
    [/^第 (\d+) 条命令被安全策略拒绝[:：]\s*([\s\S]+)$/, function (_, n, d) { return "Command #" + n + " blocked by security policy: " + d; }],
    [/^禁止删除受保护目录[:：]\s*([\s\S]+)$/, function (_, p) { return "Cannot delete protected directory: " + p; }],
    [/^JSON 文件损坏，未覆盖原文件[:：]\s*([\s\S]+)$/, function (_, f) { return "Corrupted JSON file (original preserved): " + f; }],
    [/^JSON 文件结构无效，未覆盖原文件[:：]\s*([\s\S]+)$/, function (_, f) { return "Invalid JSON structure (original preserved): " + f; }],
    [/^([\s\S]+?)\n\[超时\]$/, function (_, body) { return trCore(body) + "\n[timed out]"; }]
  ];

  /* System lines inside terminal command/stdout/stderr (never touch arbitrary remote output) */
  var LOG_SYS_PATTERNS = [
    [/^\[SFTP 上传\] ([\s\S]+)$/, function (_, rest) { return "[SFTP Upload] " + rest; }],
    [/^文件上传成功: ([\s\S]+) \((\d+) 字节\)$/, function (_, p, n) { return "File uploaded: " + p + " (" + n + " bytes)"; }],
    [/^命令被安全策略拒绝[:：]\s*([\s\S]+)$/, function (_, d) { return "Command blocked by security policy: " + d; }],
    [/^SSH连接已断开且重连失败[:：]\s*([\s\S]+)$/, function (_, err) { return "SSH connection lost and reconnect failed: " + trCore(err); }],
    [/^\[命令执行超时 \((\d+)ms\)，已重置会话流\]$/, function (_, ms) { return "[Command timed out (" + ms + "ms), session stream reset]"; }],
    [/^会话已关闭$/, function () { return "Session closed"; }]
  ];

  var cache = new Map();
  function trCore(core) {
    if (!core || !CN.test(core)) return core;
    if (Object.prototype.hasOwnProperty.call(EXACT, core)) return EXACT[core];
    for (var i = 0; i < PATTERNS.length; i++) {
      var p = PATTERNS[i];
      if (p[0].test(core)) return core.replace(p[0], p[1]);
    }
    return core;
  }

  function trText(s) {
    if (!s || !CN.test(s)) return s;
    var hit = cache.get(s);
    if (hit !== undefined) return hit;
    var m = s.match(/^(\s*)([\s\S]*?)(\s*)$/);
    var out = m ? m[1] + trCore(m[2]) + m[3] : trCore(s);
    if (cache.size > 2000) cache.clear();
    cache.set(s, out);
    return out;
  }

  function trLogSystemText(s) {
    if (!s || !CN.test(s)) return s;
    var out = s;
    for (var i = 0; i < LOG_SYS_PATTERNS.length; i++) {
      var p = LOG_SYS_PATTERNS[i];
      if (p[0].test(out)) return out.replace(p[0], p[1]);
    }
    if (out.indexOf("[输出过长已截断，省略 ") !== -1) {
      out = out.replace(/\[输出过长已截断，省略 (\d+) 字符\]/g, "[Output truncated, $1 chars omitted]");
    }
    if (out.endsWith("\n[超时]")) {
      out = out.slice(0, -5) + "\n[timed out]";
    }
    return out;
  }

  /* ---------------- Language State ---------------- */
  function readLang() {
    try {
      var v = localStorage.getItem(LANG_KEY);
      return v === "zh" ? "zh" : "en";
    } catch (e) {
      return "en";
    }
  }
  function writeLang(v) {
    try { localStorage.setItem(LANG_KEY, v); } catch (e) {}
  }

  var lang = readLang();

  /* ---------------- DOM Scopes & Context-Aware Translation ---------------- */
  var ATTRS = ["title", "placeholder", "aria-label"];
  var SKIP_TEXT = [
    "[data-notr]",
    ".as-server-name",
    ".as-server-address",
    "[data-address]",
    ".as-file-name",
    ".as-code-view",
    ".as-preview-meta",
    ".as-history-list",
    ".as-prompt",
    "[data-cwd-badge]",
    "[data-drop-target-dir]",
    ".as-cred-identity strong",
    ".as-user-options",
    "code",
    "pre",
    "textarea",
    "input"
  ].join(",");

  var SKIP_TITLE = [
    "[data-notr]",
    ".as-server-name",
    ".as-server-address",
    "[data-host]",
    "[data-address]",
    ".as-prompt",
    ".as-history-list",
    ".as-code-view"
  ].join(",");

  var savedText = new WeakMap();
  var savedAttr = new WeakMap();

  function getRoot() {
    return document.getElementById(ROOT_ID);
  }

  function translateTextForNode(n, v) {
    var p = n.parentElement;
    if (!p) return v;
    if (p.closest && p.closest("[data-notr]")) return v;

    // Special context-bound slots that can hold user data or mixed UI + user data
    if (p.hasAttribute && p.hasAttribute("data-host")) {
      return v.trim() === "未选择主机" ? v.replace("未选择主机", "No host selected") : v;
    }
    if (p.classList && p.classList.contains("as-group")) {
      return v.trim() === "默认" ? v.replace("默认", "Default") : v;
    }
    if (p.hasAttribute && p.hasAttribute("data-dlg-title")) {
      var dt = v.trim();
      return Object.prototype.hasOwnProperty.call(DIALOG_TITLES, dt) ? v.replace(dt, DIALOG_TITLES[dt]) : v;
    }
    if (p.hasAttribute && p.hasAttribute("data-console-title")) {
      if (v === "SSH 终端") return "SSH Terminal";
      if (v.endsWith(" 终端")) return v.slice(0, -3) + " Terminal";
      return v;
    }
    if (p.classList && p.classList.contains("as-session-label")) {
      if (v === "暂无会话") return "No sessions";
      if (v.endsWith(" · 未建立会话")) return v.slice(0, -8) + " · No active session";
      return v;
    }
    if (p.closest && p.closest(".as-log-cmd,.as-log-stdout,.as-log-stderr")) {
      return trLogSystemText(v);
    }
    if (p.closest && p.closest(SKIP_TEXT)) return v;

    return trText(v);
  }

  function translateAttrForEl(el, attr, v) {
    if (el.closest && el.closest("[data-notr]")) return v;
    if (attr === "title") {
      if (el.closest && el.closest(SKIP_TITLE)) return v;
      if (el.hasAttribute && el.hasAttribute("data-file-download")) {
        return v.indexOf("下载 ") === 0 ? "Download " + v.slice(3) : v;
      }
      if (el.hasAttribute && el.hasAttribute("data-file-delete")) {
        return v.indexOf("删除 ") === 0 ? "Delete " + v.slice(3) : v;
      }
      if (el.classList && el.classList.contains("as-file-row")) {
        return v === "返回上级目录" ? "Parent directory" : v;
      }
      if (el.classList && el.classList.contains("as-session-tab")) {
        return v.replace("\n目录: ", "\nDirectory: ").replace("\n状态: ", "\nStatus: ");
      }
    }
    return trText(v);
  }

  function translateNode(n) {
    var v = n.nodeValue;
    if (!v || !CN.test(v)) return;
    var t = translateTextForNode(n, v);
    if (t !== v) {
      savedText.set(n, v);
      n.nodeValue = t;
    }
  }

  function translateElAttrs(el, onlyAttr) {
    if (!el || !el.getAttribute) return;
    var list = onlyAttr ? [onlyAttr] : ATTRS;
    for (var i = 0; i < list.length; i++) {
      var a = list[i];
      var v = el.getAttribute(a);
      if (!v || !CN.test(v)) {
        if (onlyAttr) {
          var existingRec = savedAttr.get(el);
          if (existingRec && (a in existingRec)) delete existingRec[a];
        }
        continue;
      }
      var t = translateAttrForEl(el, a, v);
      if (t !== v) {
        var rec = savedAttr.get(el);
        if (!rec) { rec = {}; savedAttr.set(el, rec); }
        rec[a] = v;
        el.setAttribute(a, t);
      }
    }
  }

  function walkText(root, fn) {
    var w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null, false);
    var n;
    while ((n = w.nextNode())) fn(n);
  }

  function walkEl(root, fn) {
    fn(root);
    var all = root.querySelectorAll("*");
    for (var i = 0; i < all.length; i++) fn(all[i]);
  }

  function translateTree(node) {
    if (!node) return;
    if (node.nodeType === 3) { translateNode(node); return; }
    if (node.nodeType !== 1) return;
    walkText(node, translateNode);
    walkEl(node, function (el) { translateElAttrs(el, null); });
  }

  function translateAll() {
    var root = getRoot();
    if (!root) return;
    translateTree(root);
  }

  function restoreAll() {
    var root = getRoot();
    if (!root) return;
    walkText(root, function (n) {
      var orig = savedText.get(n);
      if (orig !== undefined && n.nodeValue !== orig) n.nodeValue = orig;
    });
    walkEl(root, function (el) {
      var rec = savedAttr.get(el);
      if (!rec) return;
      for (var a in rec) {
        if (Object.prototype.hasOwnProperty.call(rec, a) && el.getAttribute(a) !== rec[a]) {
          el.setAttribute(a, rec[a]);
        }
      }
    });
    savedText = new WeakMap();
    savedAttr = new WeakMap();
  }

  /* ---------------- Styles & Settings Popover UI ---------------- */
  var GEAR_ICON =
    '<svg class="as-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
    'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
    '<circle cx="12" cy="12" r="3"/>' +
    '<path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 ' +
    '1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83' +
    'l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82' +
    'l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51' +
    ' 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09' +
    'a1.65 1.65 0 0 0-1.51 1z"/>' +
    "</svg>";

  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var st = document.createElement("style");
    st.id = STYLE_ID;
    st.textContent = [
      "#" + ROOT_ID + " .as-i18n-wrap{position:relative;display:inline-flex;align-items:center}",
      "#" + ROOT_ID + " .as-i18n-pop{",
      "  position:absolute;top:calc(100% + 7px);right:0;z-index:60;min-width:206px;",
      "  padding:10px 12px;border-radius:12px;border:1px solid var(--border);",
      "  background:var(--surface);",
      "  background:color-mix(in srgb,var(--surface) 92%,transparent);",
      "  backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);",
      "  box-shadow:0 12px 32px var(--shadow),0 0 0 1px var(--accent-glow);",
      "  color:var(--text);font:12.5px/1.4 var(--sans);",
      "}",
      "#" + ROOT_ID + " .as-i18n-pop-head{",
      "  font-size:10.5px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;",
      "  color:var(--muted);padding-bottom:7px;margin-bottom:8px;border-bottom:1px solid var(--border);",
      "}",
      "#" + ROOT_ID + " .as-i18n-row{",
      "  display:flex;align-items:center;justify-content:space-between;gap:12px;",
      "}",
      "#" + ROOT_ID + " .as-i18n-label{font-size:12.5px;font-weight:500;color:var(--text);white-space:nowrap}",
      "#" + ROOT_ID + " .as-i18n-seg{",
      "  display:inline-flex;gap:2px;padding:2px;border-radius:8px;",
      "  background:var(--panel-alt);border:1px solid var(--border);",
      "}",
      "#" + ROOT_ID + " .as-i18n-seg button{",
      "  border:0;background:transparent;color:var(--muted);font:500 11.5px/1.2 var(--sans);",
      "  padding:4px 9px;border-radius:6px;cursor:pointer;white-space:nowrap;",
      "  transition:background .14s,color .14s,box-shadow .14s;",
      "}",
      "#" + ROOT_ID + " .as-i18n-seg button:hover:not(.on){color:var(--text);background:var(--hover)}",
      "#" + ROOT_ID + " .as-i18n-seg button.on{",
      "  background:var(--accent-grad);color:var(--on-accent);font-weight:600;",
      "  box-shadow:0 1px 5px var(--accent-glow);",
      "}"
    ].join("\n");
    document.head.appendChild(st);
  }

  var boundPanel = null;
  var panelClickHandler = null;
  var panelKeydownHandler = null;
  var panelCancelHandler = null;
  var panelCloseHandler = null;

  function setPopoverOpen(open) {
    var root = getRoot();
    if (!root) return;
    var pop = root.querySelector("[data-agy-ssh-settings-pop]");
    var btn = root.querySelector("[data-agy-ssh-settings-btn]");
    if (!pop || !btn) return;
    pop.hidden = !open;
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    btn.dataset.active = open ? "true" : "false";
  }

  function syncSettingsUI() {
    var root = getRoot();
    if (!root) return;
    var seg = root.querySelector(".as-i18n-seg");
    if (!seg) return;
    var buttons = seg.querySelectorAll("button[data-lang]");
    for (var i = 0; i < buttons.length; i++) {
      var b = buttons[i];
      var active = b.getAttribute("data-lang") === lang;
      b.classList.toggle("on", active);
      b.setAttribute("aria-pressed", active ? "true" : "false");
    }
  }

  function unbindPanelEvents() {
    if (!boundPanel) return;
    if (panelClickHandler) boundPanel.removeEventListener("click", panelClickHandler);
    if (panelKeydownHandler) boundPanel.removeEventListener("keydown", panelKeydownHandler, true);
    if (panelCancelHandler) boundPanel.removeEventListener("cancel", panelCancelHandler);
    if (panelCloseHandler) boundPanel.removeEventListener("close", panelCloseHandler);
    boundPanel = null;
    panelClickHandler = null;
    panelKeydownHandler = null;
    panelCancelHandler = null;
    panelCloseHandler = null;
  }

  function mountSettingsControl() {
    var root = getRoot();
    if (!root) return;
    var topRight = root.querySelector(".as-top-right");
    if (!topRight) return;
    if (topRight.querySelector("[data-agy-ssh-i18n-ui]")) {
      syncSettingsUI();
      return;
    }

    var wrap = document.createElement("div");
    wrap.className = "as-i18n-wrap";
    wrap.setAttribute("data-agy-ssh-i18n-ui", "");
    wrap.innerHTML =
      '<button class="as-btn as-quiet as-icon-button" type="button" data-agy-ssh-settings-btn ' +
        'aria-haspopup="true" aria-expanded="false" aria-label="设置" title="设置">' + GEAR_ICON + "</button>" +
      '<div class="as-i18n-pop" data-agy-ssh-settings-pop role="dialog" aria-label="设置" hidden>' +
        '<div class="as-i18n-pop-head">设置</div>' +
        '<div class="as-i18n-row">' +
          '<span class="as-i18n-label">语言</span>' +
          '<span class="as-i18n-seg" role="group" aria-label="语言">' +
            '<button type="button" data-lang="en" data-notr>EN</button>' +
            '<button type="button" data-lang="zh" data-notr>中文</button>' +
          "</span>" +
        "</div>" +
      "</div>";

    var closeBtn = topRight.querySelector("[data-close]");
    if (closeBtn) topRight.insertBefore(wrap, closeBtn);
    else topRight.appendChild(wrap);

    var trigger = wrap.querySelector("[data-agy-ssh-settings-btn]");
    var pop = wrap.querySelector("[data-agy-ssh-settings-pop]");

    trigger.addEventListener("click", function (e) {
      e.stopPropagation();
      setPopoverOpen(pop.hidden);
    });
    pop.addEventListener("click", function (e) {
      e.stopPropagation();
      var langBtn = e.target.closest("button[data-lang]");
      if (!langBtn) return;
      var next = langBtn.getAttribute("data-lang");
      if (next !== "en" && next !== "zh") return;
      setLang(next);
    });

    var panel = root.querySelector("[data-panel]");
    if (panel && panel !== boundPanel) {
      unbindPanelEvents();
      boundPanel = panel;
      panelClickHandler = function (e) {
        var r = getRoot();
        var curWrap = r ? r.querySelector("[data-agy-ssh-i18n-ui]") : null;
        var curPop = r ? r.querySelector("[data-agy-ssh-settings-pop]") : null;
        if (curPop && !curPop.hidden && curWrap && !curWrap.contains(e.target)) setPopoverOpen(false);
      };
      panelKeydownHandler = function (e) {
        var r = getRoot();
        var curPop = r ? r.querySelector("[data-agy-ssh-settings-pop]") : null;
        var curBtn = r ? r.querySelector("[data-agy-ssh-settings-btn]") : null;
        if (e.key === "Escape" && curPop && !curPop.hidden) {
          e.preventDefault();
          e.stopPropagation();
          setPopoverOpen(false);
          if (curBtn && curBtn.focus) curBtn.focus();
        }
      };
      panelCancelHandler = function (e) {
        var r = getRoot();
        var curPop = r ? r.querySelector("[data-agy-ssh-settings-pop]") : null;
        var curBtn = r ? r.querySelector("[data-agy-ssh-settings-btn]") : null;
        if (curPop && !curPop.hidden) {
          e.preventDefault();
          setPopoverOpen(false);
          if (curBtn && curBtn.focus) curBtn.focus();
        }
      };
      panelCloseHandler = function () { setPopoverOpen(false); };
      panel.addEventListener("click", panelClickHandler);
      panel.addEventListener("keydown", panelKeydownHandler, true);
      panel.addEventListener("cancel", panelCancelHandler);
      panel.addEventListener("close", panelCloseHandler);
    }

    syncSettingsUI();
    if (lang === "en") translateTree(wrap);
  }

  /* ---------------- Scoped MutationObserver ---------------- */
  var watched = new WeakSet();
  var mo = new MutationObserver(function (records) {
    mountSettingsControl();
    if (lang !== "en") return;
    for (var i = 0; i < records.length; i++) {
      var r = records[i];
      if (r.type === "childList") {
        for (var j = 0; j < r.addedNodes.length; j++) translateTree(r.addedNodes[j]);
      } else if (r.type === "characterData") {
        translateNode(r.target);
      } else if (r.type === "attributes") {
        translateElAttrs(r.target, r.attributeName);
      }
    }
    mo.takeRecords();
  });

  function watchRoot() {
    var root = getRoot();
    if (!root || watched.has(root)) return;
    watched.add(root);
    mo.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ATTRS
    });
  }

  function applyNow() {
    injectStyle();
    mountSettingsControl();
    watchRoot();
    if (lang === "en") translateAll();
    else restoreAll();
    syncSettingsUI();
    mo.takeRecords();
  }

  function setLang(next) {
    var normalized = next === "zh" ? "zh" : "en";
    lang = normalized;
    writeLang(normalized);
    applyNow();
  }

  function dispose() {
    try { mo.disconnect(); } catch (e) {}
    try { restoreAll(); } catch (e) {}
    unbindPanelEvents();
    var root = getRoot();
    var ui = root ? root.querySelector("[data-agy-ssh-i18n-ui]") : null;
    if (ui) ui.remove();
    var st = document.getElementById(STYLE_ID);
    if (st) st.remove();
    delete window.__agy_ssh_i18n;
    delete window.__agy_ssh_i18n_ready;
    delete window.__agy_ssh_i18n_dispose;
    delete window.__agy_ssh_i18n_ver;
  }

  /* ---------------- Init ---------------- */
  window.__agy_ssh_i18n = {
    apply: applyNow,
    lang: function () { return lang; },
    setLang: setLang,
    t: function (s) { return lang === "en" ? trText(String(s)) : String(s); },
    translateText: function (s) { return trText(String(s)); },
    toggleSettings: function (force) {
      var root = getRoot();
      var pop = root ? root.querySelector("[data-agy-ssh-settings-pop]") : null;
      if (!pop) return;
      setPopoverOpen(typeof force === "boolean" ? force : pop.hidden);
    }
  };
  window.__agy_ssh_i18n_ready = true;
  window.__agy_ssh_i18n_dispose = dispose;

  applyNow();
  return "i18n " + lang;
})();
