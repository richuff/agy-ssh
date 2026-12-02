# agy-ssh

> **🌐 [English Documentation](./README.md)**

Google Antigravity 页面内嵌的 SSH 服务器管理与持久化交互终端插件。在导航侧边栏提供原生的 **SSH 管理** 入口、全功能的 Linux 风格终端界面，以及面向 AI 对话与 Agent 代理的完整 **Model Context Protocol (MCP)** 工具集。

所有数据均在本地安全处理，内部 API 仅监听 `127.0.0.1`，绝不上传云端。

---

## 核心特性

- **长效持久化 Shell 会话（Persistent Sessions）**：
  - 会话在后台常驻内存，**除非完全退出或重启 Antigravity**，否则会话始终保持连接。
  - **完整的上下文状态继承**：跨轮次执行 `cd /path`、`export VAR=...`、激活 Python 虚拟环境（`source venv/bin/activate`）、自定义 shell 别名等，后续命令持续有效。
  - 内置每 15 秒心跳保活（SSH2 keepalive ping），免遭网络波动或中间网关空闲切断。
  - 支持断线自动重连，保障远程终端随时可用。
  - Shell 文件描述符 **8、9 为命令完成标记保留**。支持重定向 stdout/stderr；关闭或改写保留描述符可能导致命令超时并重置连接。后台任务输出不保证跨命令隔离。

- **统一会话池与实时执行同步（Realtime Mirroring）**：
  - 侧边栏 Web 终端与 AI 智能体（通过 MCP）**共享同一个连接与会话池**。
  - 内置中央内存执行日志缓冲区（Central Log Buffer），完整保留所有操作记录。
  - 在 AI 对话中通过 MCP 调用的远程命令与结果，会实时流式镜像同步到对应服务器的终端窗口中。
  - 采用标准 Linux 终端显示风格，去除多余空行，呈现原汁原味的控制台排版：
    ```bash
    user@remote-host:/var/www$ git status
    On branch main
    nothing to commit, working tree clean
    ```

- **深度集成 Model Context Protocol (MCP)**：
  - 自动向 Antigravity 注册 `ssh-manager` MCP 服务，支持对话与后台 Agent 实时调用：
    - `ssh_list_servers`：列出已配置和导入的 SSH 服务器。
    - `ssh_session_start`：在目标服务器上开启长效交互式 Shell 会话。
    - `ssh_session_send`：在持久化会话中发送命令，保留 `cwd` 与环境变量。
    - `ssh_session_list`：查看当前活跃会话（含工作目录、存活时长、空闲时间）。
    - `ssh_session_close`：关闭指定会话或全部活跃会话。
    - `ssh_execute`：直接执行远程命令（默认复用已开启的持久化会话）。
    - `ssh_health_check`：一键巡检目标服务器的 CPU、内存、磁盘与系统负载。
    - `ssh_connection_status`：检查、重连与管理底层 SSH 连接池。
    - `ssh_upload` / `ssh_download`：SFTP 高速文件双向传输。
    - `ssh_history`：查看审计与历史命令执行记录。

- **服务器与凭据管理**：
  - 自动扫描并导入本地 `~/.ssh/config` 中的主机配置。
  - 支持 SSH 私钥（含 Passphrase）与密码认证凭据。
  - 凭据数据采用本地 AES-256-GCM 算法加密存储，安全无忧。
  - 专属搜索栏与下拉选择，去除了浏览器默认蓝色轮廓线，交互视觉更纯净。

- **安全防护与本地审计**：
  - 智能拦截危险破坏性指令（如 `rm -rf /`、`mkfs`、`dd of=/dev/*`、fork bomb、误触 `shutdown`/`reboot` 等）。
  - 所有执行记录完整写入本地 `~/.agy-ssh/audit.log` 审计日志。

---

## 安装方法

### 通过 Antigravity 插件管理器或 CLI 安装

直接通过 GitHub 仓库链接安装：

```bash
agy plugin install https://github.com/richuff/agy-ssh
```

或克隆到 Antigravity 本地插件目录：

```bash
# Windows
git clone https://github.com/richuff/agy-ssh.git %USERPROFILE%\.gemini\config\plugins\agy-ssh

# Linux / macOS
git clone https://github.com/richuff/agy-ssh.git ~/.gemini/config/plugins/agy-ssh
```

重启 Antigravity 或重新加载插件，即可在导航菜单看到 **SSH 管理** 入口。

---

## 项目架构

```
agy-ssh/
├── mcp-server.mjs          # MCP 服务端（Stdio JSON-RPC 2.0，供 AI 对话与 Agent 调用）
├── mcp_config.json         # MCP 服务注册描述清单
├── plugin.json             # Antigravity 插件配置清单
├── skills/
│   └── agy-ssh/
│       └── SKILL.md        # AI 技能指令规则与引导
└── sidecars/ssh-panel/
    ├── bootstrap.mjs       # 进程守护管理：同时拉起 HTTP 后端与 CDP 注入器
    ├── server.mjs          # 本地持久化 HTTP API 后端（127.0.0.1:18761）
    ├── main.mjs            # CDP 页面注入器
    ├── panel.js            # 前端终端面板、服务器列表与凭据配置 UI
    └── sidecar.json        # Sidecar 规范配置
```

---

## MCP 工具参考

在 Antigravity 中与模型对话或派遣 Agent 时，可直接使用以下工具：

| 工具名 | 参数 | 说明 |
|---|---|---|
| `ssh_list_servers` | 无 | 获取所有已配置和已导入的 SSH 服务器列表 |
| `ssh_session_start` | `server`, `name` (可选), `alias` (可选) | 在目标主机上建立长效交互式持久会话并返回 ID 与短别名 |
| `ssh_session_send` | `session`, `command`, `timeout`, `verbose`, `maxOutputChars` | 向持久会话（ID 或别名）发送命令，自动维持工作路径和变量 |
| `ssh_session_list` | `server` (可选) | 查看活跃会话清单（含别名、当前路径及运行状态） |
| `ssh_session_close` | `session` | 关闭特定会话（ID 或别名）或 `'all'` |
| `ssh_execute` | `server`, `command`, `cwd`, `timeout`, `verbose`, `maxOutputChars` | 直接执行远程命令（默认复用对应主机的持久会话） |
| `ssh_exec_batch` | `server`, `commands[]`, `timeout`, `stopOnError`, `maxOutputChars` | 在同一会话中顺序执行最多 20 条命令并保留各自退出码 |
| `ssh_health_check` | `server`, `detailed` | 获取目标主机的 CPU、内存、磁盘与系统负载 |
| `ssh_upload` | `server`, `localPath`, `remotePath` | SFTP 上传本地文件到远程主机 |
| `ssh_download` | `server`, `remotePath`, `localPath` | SFTP 从远程主机下载文件到本地 |
| `ssh_history` | `limit`, `server`, `search`, `success` | 查看命令审计与执行历史记录 |

---

## 本地 HTTP API 端点

后台服务默认运行于本地 `127.0.0.1:18761`：

| 端点 | 方法 | 说明 |
|---|---|---|
| `/api/status` | GET | 查询插件状态、服务器总数与活跃持久会话数 |
| `/api/servers` | GET, POST, PUT, DELETE | 服务器配置管理 |
| `/api/servers/import-ssh` | POST | 从 `~/.ssh/config` 增量导入新主机配置 |
| `/api/credentials` | GET, POST, DELETE | 登录凭据与身份角色管理 |
| `/api/exec/batch` | POST | 在同一持久会话中顺序批量执行命令 |
| `/api/terminal/logs` | GET, DELETE | 查询或清空内存终端日志 |
| `/api/files/*` | GET, POST | 远程文件管理器接口（`list` / `upload` / `mkdir` / `delete` / `read`） |
| `/api/known-hosts/remove` | POST | 同步移除两套信任库中的主机指纹；必须指定 `host` 和 `port`（1–65535） |
| `/api/exec` | POST | 通过连接池执行远程命令 |
| `/api/sessions/start` | POST | 显式开启新的交互式持久会话 `{ server, name }` |
| `/api/sessions/send` | POST | 向持久会话发送执行命令 `{ session, command }` |
| `/api/sessions/list` | GET, POST | 查询活跃会话列表、当前工作路径与空闲时间 |
| `/api/sessions/close` | POST | 关闭指定持久会话 |
| `/api/connection/status`| POST | 检查、重连或清理底层 SSH 连接池 |
| `/api/health-check` | POST | 获取机器 CPU、内存、磁盘及系统负载 |
| `/api/sftp/upload` | POST | SFTP 文件上传 `{ server, localPath, remotePath }` |
| `/api/sftp/download` | POST | SFTP 文件下载 `{ server, remotePath, localPath }` |
| `/api/history` | GET | 默认返回完整命令历史；`?view=commands` 返回 `{ ok: true, commands: [...] }`，按原有从新到旧顺序取前 20 条去重、非空命令，不包含输出／元数据 |
| `/api/test` | POST | 测试服务器连通性与凭据正确性 `{ server }` |

安全与生命周期说明：
- 在线 `/api/files/read`、`/api/files/download` 仅支持普通文件，读取过程中强制限制为 10 MiB，下载超时为 30 秒。这些限制不适用于下载到本地路径的 `/api/sftp/download` 工具。
- 修改凭据角色的认证字段或删除角色，会关闭受影响的活跃会话和在途连接；重新连接后使用当前凭据。仅修改角色显示名称不会中断会话。
- 不传 ID 新建凭据时，使用随机的 `cred-<UUID>` 标识，不再使用时间戳，避免同毫秒请求或系统时钟回拨把新建误当成编辑、静默覆盖旧凭据。若随机 ID 意外冲突，返回 HTTP 409，不写入、不关闭会话。已有 ID（包括旧时间戳 ID）以及显式 ID 的编辑／新增／删除行为不变，无需迁移。修复仅防止后续碰撞覆盖，无法恢复旧版本已覆盖的数据。专项确定性及本地 HTTP 回归：`node --test tests/credential-id-regressions.test.mjs`。
- 服务器改名保留已建立的会话，但会取消旧名称下的在途连接，请使用新名称重试。
- 一次性 ssh2 执行会隔离 stdout／stderr 通道错误及同步 exec 初始化异常，失败时保留已解码输出；命令完成前连接关闭会立即返回失败，不必等满超时。超时后的迟到 ready 事件不再下发命令，超时后返回的 exec 通道会关闭并吸收迟到错误，不增加命令重放。截止时间前已下发的命令仍可能在远端运行，这不是远端取消保证，也不重构持久化会话。专项回归：`node --test tests/oneshot-lifecycle.test.mjs`。
- 持久化 Shell 在初始化、空闲和执行期间均处理通道／连接失败。初始化失败会清理两层定时器及监听器，迟到的 ready／Shell 回调不能恢复已失败的连接。已下发命令立即携带已捕获输出返回失败，不等满执行超时、不重放、不回退一次性执行；仅为队列中尚未执行的命令建立新连接，并忽略旧连接事件。重连可能丢失 Shell 工作目录／环境状态，关闭传输不保证远端进程已取消。专项回归：`node --test tests/persistent-transport.test.mjs`。
- 文件列表、Base64 上传和建目录在成功或失败时释放已取得的 SFTP 子系统，包括路径解析失败及传输同步异常；目录列表会先释放再回退 Shell。打开子系统失败会清理获取定时器，打开超时后迟到的句柄会被关闭。清理不关闭共享持久 SSH 会话；本次未增加列表／上传／建目录回调不返回时的操作时限。
- SFTP 目录列表回退到 Shell 时，在子 Shell 中浏览，不改变持久终端工作目录；无法进入目标目录会报错。`ls` 选项兼容性重试仅在已进入目标目录后执行，不会悄悄返回原目录内容。
- 文件管理路径和新建目录名称按字面处理，保留首尾空格、制表符，不再自动裁剪，避免操作悄悄落到去除空白后的相邻路径。空删除路径仍被拒绝；输入路径时若有多余空白，请显式删除。本次未增加任意非 UTF-8 文件名支持。
- 删除文件时由远程文件系统解析父目录，保留符号链接与 `..` 的路径语义，且不跟随最后一级符号链接；拒绝以 `.` 或 `..` 结尾的路径。重置主机指纹会保留同一 known_hosts 行中的其他主机别名，不移除撤销策略记录。

### 身份隔离与响应异常处理

- 加载服务器／凭据 JSON 时，文件损坏、不可读或结构无效会明确报错，不会触发首次导入或覆盖原文件；仅文件缺失时使用默认值，悬空配置符号链接也视为错误。私有主机指纹 JSON 无效时拒绝校验，不会重新进入 TOFU；新增／重置指纹仅在持久化成功后更新缓存。历史文件损坏时，显式读取会报错，命令完成后的历史记录会跳过损坏文件，避免触发命令回退执行。修复初次加载失败的文件后可重试；本次不增加对已缓存有效文件的热加载。
- 历史记录延迟写入遇到文件系统错误时，会记录错误并保留有界的内存记录待重试，不再因定时器异常终止后端。下一条记录或正常退出时会再次尝试，不增加后台重试循环；即使退出时写入仍失败，也继续清理 SSH／HTTP 资源。这是尽力持久化，进程退出时仍未写入的历史会丢失，并非崩溃持久性保证。专项回归：`node --test tests/history-write-regressions.test.mjs`。
- 服务器及凭据配置以独立快照读取，仅在文件替换成功后更新内存缓存；写入失败不会改变已提交缓存，也不会触发会话失效。新凭据保存与服务器绑定涉及两个文件，并非崩溃原子事务：绑定失败会尝试回滚凭据；若回滚也失败，接口会明确报错，可能留下未绑定凭据。
- 会话 ID 统一由后端生成，创建会话时传入 `id` 将返回 HTTP 400；自定义名称请使用 `alias`。断开操作同时关闭已连接会话并取消在途连接，返回的 `closed` 数量包含被取消的在途连接。
- 默认会话只复用相同认证身份（凭据角色、用户名、密钥路径及解密后的密码）。身份冲突返回 HTTP 409，且不执行回退：请先断开旧会话，或显式创建独立会话。指定会话 ID 时保留原会话身份，但拒绝冲突的认证覆盖参数。
- sidecar 管理进程在正常退出前等待其直接 API／注入器子进程结束；先请求终止，2 秒后强制终止仍存活的子进程，再等 1 秒仍未退出则报错并以非零状态结束。子进程启动错误会被显式处理。这不保证管理进程自身被强制终止时的清理，也不保证清理任意层级的后代进程。
- 面板注入器的 DevTools 发现请求限制为 4 MiB 响应及 4 秒 HTTP 总时限，持续缓慢返回也不会延长时限。CDP 关闭或报错会立即结束等待中的请求，注入失败会先关闭旧 socket 再重试；这些恢复限制与 SSH 命令超时相互独立。
- 畸形请求 URL 返回 HTTP 400。HTTP 入口统一捕获请求处理中的 Promise 拒绝；若响应头已发出，则只终止当前响应，避免异常导致后端进程退出。
- JSON 请求体必须是对象（空请求体视为 `{}`）。普通接口上限为 1 MiB，Base64 文件上传保留显式的 80 MiB 上限。请求体接收总时限为 30 秒，持续缓慢发送也不会延长时限；非法请求体、接收超时和超限分别返回 HTTP 400、408、413。
- MCP 后端 HTTP 响应支持跨数据块 UTF-8 解码，限制为 32 MiB，并使用包含响应接收时间的总请求时限；响应中途断开会报错，不会一直等待。
- 终端日志响应新增不透明的 `cursor` 和 `reset` 标志。下次 GET `/api/terminal/logs?server=...&cursor=...` 应传回响应游标，空结果也要更新游标。新版面板使用递增序号而非时间戳，同毫秒记录和系统时钟回拨不会再导致保留中的日志漏显示。后端重启或清空主机日志会更换日志流代次，`reset: true` 表示需替换显示历史。旧 `since` 时间戳筛选保留原有语义，新客户端应使用游标。历史仍受内存日志条数上限约束，游标不能恢复已淘汰记录。
- 当前主机的终端轮询不再重叠，过期的终端／目录响应不会覆盖新结果；在线下载支持空文件。

### 面板流畅度

- 上传／建目录／删除的迟到完成回调，仅在原服务器仍被选中时刷新目录，切换选择不会取消已发出的远程操作。日志轮询若在面板关闭后才返回，会在更新 DOM／提示符／游标前丢弃响应，避免关闭后的渲染，重新打开后仍可重试同步保留日志。专项复现：`node tests/browser/panel-async-boundaries.mjs`。

**本轮优化已集中审查并收尾。** 已检查的路径、验证结果、复现命令及已知边界见 [PERFORMANCE.md](PERFORMANCE.md)。后续只针对可复现的瓶颈／性能采样决定是否调整，不将理论上的微优化持续拆成 PR。

- 收尾改动为每次远程目录自然排序复用一个比较器，整组控件／分页状态未变化时跳过属性写入，服务器名称／分组已命中搜索时跳过地址格式化；排序结果、控件行为和渲染快照与基线一致。按文档安装可选浏览器运行环境后，可用 `npm run test:browser` 一次运行全部浏览器检查。

- 侧栏／文件面板拖拽按动画帧合并尺寸更新，松手时立即应用并保存最后待处理的尺寸；达到边界后不重复写入相同样式。
- 终端日志先在 DOM 外构建，再批量插入；先去重并应用面板保留上限，再进行 ANSI 转换／DOM 构建，避免渲染随后会立即清理的旧条目。游标仍推进整个响应，后端历史保留策略不变。空轮询／仅重复日志不读取滚动布局，未变化的提示符不重建 HTML。文档隐藏时暂停日志轮询，恢复可见后立即同步，不会因此断开 SSH 会话。
- 当前选择下相同目录的最新在途请求会复用；请求完成后不缓存结果，手动刷新仍获取最新内容。
- 超过 200 项的目录使用本地上一页／下一页，每页最多 200 项，另保留上级目录行。统计覆盖完整目录，顺序不变，翻页复用已加载快照、不发 API 请求。加载新列表（含文件操作后的刷新）回到第一页；加载中或失败后隐藏分页。此优化限制文件行 DOM／格式化开销，不减少网络响应或内存中的完整列表；浏览器查找只能搜索当前挂载页。
- 输入命令时只更新命令可用状态，不再刷新整组面板控件；服务器搜索按下一动画帧合并输入，使用最新查询。服务器列表内容未变化时保留原行和焦点，连接指示状态未变化时不重复写属性。此优化不缓存 API 响应、不改变连接测试行为；过滤／生成列表字符串及状态扫描仍随服务器数量增长。
- 下载时的 Base64 转换按每块最多 1 MiB 编码字符处理，块间使用 `scheduler.yield()` 或定时器兼容方式让出主线程。支持的浏览器使用 `Uint8Array.fromBase64`，旧环境使用有界的 `atob`／复制循环，避免一个任务内逐字节处理整个文件。仍需接收／解析完整 JSON 响应、分配完整字节数组和 Blob，不是流式下载；旧环境定时器让出可能增加总转换耗时。
- 单条日志清理首尾换行后的 stdout/stderr 合计达到 4,096 个字符，且两者都不含 ESC、CR、NUL 时，正文直接写入文本节点，避免长纯文本的 HTML 转义／解析，类似 HTML 的内容仍只作为文字显示。短消息及含控制字符／ANSI 的条目保留原渲染路径；除既有首尾换行清理外不截断内容。此优化不限制布局／绘制耗时，也不是长输出虚拟化。
- 宿主侧栏存在时，菜单恢复仅监听导航节点及其祖先链的直接子节点变化，不再监听整页子树。侧栏缺失时临时扩大监听以发现重新挂载，找到后再次收缩；祖先结构变化会刷新监听范围。启动重试、定期检查菜单缺失及恢复可见时的修复仍保留。此优化减少稳定状态下编辑器／日志深层更新带来的无关记录，不代表消除所有监听活动。
- 最近命令菜单改用精简的 `/api/history?view=commands` 视图，不再下载完整历史输出／元数据；兼容旧后端返回的完整历史格式，按钮内容未变时保留原节点和焦点，并忽略过期响应。每次加载仍请求最新数据，不缓存 API 结果，不改变默认完整历史／MCP 响应、历史保留上限或首次磁盘读取／解析。
- 文档隐藏时会取消日志轮询、菜单保活／启动重试定时器及待执行的菜单修复，而不是仅在定时器回调中跳过工作。恢复可见时立即挂载／检查菜单并同步已打开的终端，再为各任务恢复唯一的定时器；前台日志仍每 1.2 秒轮询，关闭面板停止日志轮询。清理后旧的打开／恢复回调不能重新启动维护任务。这不会停止 SSH 命令／传输、断开会话或取消全部 API 超时／一次性定时器。
- 后端按游标查询终端日志时，从序号递增的保留列表尾部查找新增部分，遇到第一条已读记录即停止。无新增时最多检查一条，少量新增时仅检查新增条目及一条边界，不再扫描全部历史。API 响应、顺序、保留策略、日志流重置及旧时间戳查询保持不变。此优化减少选择阶段的扫描，不减少轮询频率、响应负载或 JSON 序列化；全量／重置响应仍返回全部保留日志。
- 渲染服务器列表时，按需建立仅限本次渲染的凭据 ID 索引，由用户名／地址搜索和服务器行生成共同使用，替代大列表中的重复线性查找。临时会话用户名优先级、重复 ID 取首项及用户回退规则不变；每次渲染都能看到新快照及原对象编辑，单独格式化当前服务器地址仍直接查找。临时 Map 的构建和空间开销随凭据数量增长，因此小列表或原本很快就匹配的情况不代表必然提速；未增加跨渲染／API 缓存。
- `npm test` 包含确定性的专项回归；可选的 Linux x64 Chromium 模拟 API 对照方法见 [tests/browser/README.md](tests/browser/README.md)。操作次数减少不等同于真实环境的 FPS 保证。

---

## 正式版验收

发布冻结范围、Linux／Windows + Node 22／24 检查、明确的跳过覆盖边界、浏览器对照和真实 Antigravity／SSH 验收清单见 [RELEASE_GATE.md](RELEASE_GATE.md)。仅 Linux／模拟测试全绿不代表正式版验收通过；不会因测试数量增加而自动打标签或宣称稳定。

## 开源协议

[MIT License](LICENSE) © [richuff](https://github.com/richuff)
