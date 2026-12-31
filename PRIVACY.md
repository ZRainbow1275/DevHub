# Privacy Policy

## English

DevHub is designed as a local-first Windows desktop application. By default, DevHub stores operational data on the local machine and does not upload telemetry, diagnostic packs, screenshots, CSV tasks, logs, process lists, window titles, or AI task content.

### Data Stored Locally

DevHub may store:

- Project paths and project metadata
- Settings and feature flags
- Process, port, window, and AI task history
- CSV task queue state and DAG editor data
- Local SKILL metadata and execution artifacts
- Diagnostic packs explicitly exported by the user
- Backup archives explicitly created by the user
- Local feedback records for detection correction
- Environment-update inventory, isolated candidates, complete backups, revisions and recovery/check receipts

### Sensitive Data

DevHub redacts common secret patterns in diagnostic exports, including API-key-like strings, tokens, hostnames, usernames, command-line secrets, and environment fragments where supported by the active redaction rules. Renderer log storage also routes process output through a shared `logRedactor` module before it is stored or rendered, covering assignment-style secrets, bearer tokens, token prefixes, GitHub tokens, AWS access keys, JWT-like values, and URL credentials. Users should still review diagnostic packs before sharing them.

### Network Use

Idle R8 operation is intended to be zero-egress. Environment-update automatic checks default to off. A manual metadata check or the first explicitly confirmed opt-in can query the known source of a configured MCP/skill or registered project dependency. Opt-in enables startup and daily metadata checks; turning it off stops automatic checks. These requests send only the necessary upstream package/repository identity, not local configuration, credentials, prompts, source code or operational history. Private/unknown sources are not redirected to public registries.

Metadata consent does not authorize a download, installation or candidate execution. Candidate download, its applicable checks and activation require separate explicit choices. Checks use isolated assets or a necessary complete project copy; activation preserves backups and refuses conflicting revisions. DevHub does not automatically restart external CLI sessions, invoke MCP business tools or send model requests. External links and artifacts manually shared outside the app remain user-controlled network actions.

### User Control

Users can export settings, export diagnostic packs, create backups, delete backups, and remove local application data through documented workflows. The Windows NSIS uninstaller asks whether fixed DevHub app-data directories should be deleted and defaults to keeping local data.

## 中文

DevHub 是本地优先的 Windows 桌面应用。默认情况下，DevHub 将运行数据保存在本机，不上传遥测、诊断包、截图、CSV 任务、日志、进程列表、窗口标题或 AI 任务内容。

### 本地保存的数据

DevHub 可能保存：

- 项目路径和项目元数据
- 设置和功能开关
- 进程、端口、窗口和 AI 任务历史
- CSV 任务队列状态和 DAG 编辑器数据
- 本地 SKILL 元数据和执行产物
- 用户主动导出的诊断包
- 用户主动创建的备份
- 用于检测纠错的本地反馈记录
- 环境更新库存、隔离候选、完整备份、revision 及恢复/检查回执

### 敏感数据

DevHub 会在诊断导出中脱敏常见 secret 模式，包括类似 API key 的字符串、token、主机名、用户名、命令行 secret 和环境片段。用户分享诊断包前仍应自行复核。

### 网络使用

R8 空闲运行的目标是零外发。环境更新的自动检查默认关闭。手动检查元数据或首次明确确认启用后，可查询已配置 MCP/skill 或登记项目依赖的已知来源；启用后在启动时及每日检查元数据，关闭后停止自动检查。请求仅发送必要的上游包/仓库标识，不上传本地配置、凭据、提示词、源码或运行历史，私有/未知来源不会转查公共 registry。

元数据许可不包含下载、安装或候选执行；候选下载、适用检查及启用分别需要明确选择。检查使用隔离资产或必要的完整项目副本；启用保留备份并拒绝 revision 冲突。不自动重启外部 CLI、不调用 MCP 业务工具或发送模型请求。在应用外主动打开链接、分享产物等联网行为仍由用户控制。

### 用户控制

用户可以导出设置、导出诊断包、创建备份、删除备份，并通过文档化流程清理本地应用数据。卸载时一并删除数据依赖安装器能力，当前 R8 runtime 单独跟踪该事项。
