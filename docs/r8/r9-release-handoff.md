# R9 本机发布候选交付

日期：2026-07-22

## 当前交付结论（2026-07-22）

当前机器上可完成的实现修复、全量测试、Electron E2E、静态与供应链检查、Windows x64 NSIS 重打包、包内容审计，以及用户授权的 Gate 1–6 原始证据采集和独立 closure review 已完成。可交给用户进行真实安装、启动、持久化、卸载和升级测试的文件是：

`D:\Desktop\CREATOR ONE\devhub\release\publish\DevHub-Setup-1.0.0.exe`

该文件是未签名、未上传的本机发布候选。六个已授权门禁已获得 7 份 schema-accepted submission 和 6 份独立 `approved-for-product-gate-closure` 决定；仅 `PDH_NATURALLY_AFFECTED_HOST_PROOF` 仍开放。因此当前产品事实为：

- `readyToClaimR9Complete=false`
- `openGateCount=1`
- `acceptedSubmissionCount=7`
- `schemaAcceptedSubmissionCount=7`
- `closureReadyGateCount=6`
- `publicationPerformed=false`

## 当前发布文件身份

| 项目 | 当前值 |
| --- | --- |
| 安装包 | `release/publish/DevHub-Setup-1.0.0.exe` |
| 版本 | `1.0.0` |
| 架构/目标 | Windows x64 / NSIS |
| Electron | `43.1.1` |
| 安装包大小 | `192032658` bytes |
| 安装包 SHA256 | `fc67b1087fbedc13ebcd3b4424b3f30c11ef402ae4110316b74d353115049e1a` |
| Blockmap 大小 / SHA256 | `198266` bytes / `39a0492cb3f22f6869a3b49452d27fa734b0f7301baf98f05822f8f4164682a0` |
| `latest.yml` 大小 / SHA256 | `341` bytes / `2c5256d5e6d0d3e18fbefa272f5fe8d7279b7b9c8ed0b1ee51417802b5a6f607` |
| SHA256 清单 | `release/publish/DevHub-1.0.0-SHA256SUMS.txt` / `1a960fdd47def58d95ab4677f87f1b49f22c7b98a8f7d85a71b6553c9844848b` |
| 解包 `DevHub.exe` SHA256 | `4ccd451f409b38bac64c0ac2bc721323d08d3dc66e7984c47effafaf8fadeb8a` |
| `app.asar` 大小 / SHA256 | `384231207` bytes / `fb77d062093896aea79f4b611aaa7a6ecefd78fa04f1d933aee1563bd3a85249` |
| Windows Codex Shim SHA256 | `4a19e239b1813ad9fba8829339b78410e09dbbbc1a6bcd4ae68a4ffb4cbf4a46` |
| packaged `better_sqlite3.node` SHA256 | `6929e04e5edcc5c24098f41c7b6c710925ef0ee1f6f7fef14221a32b690a438f` |
| node-pty x64 `conpty.node` SHA256 | `ee8f4e6f4dad71939eecfda11de249400e34bfefe4c8b48af13f3b5476f4035b` |
| CycloneDX SBOM SHA256 | `1e551c212b5b1b8fa86c681538243c514d6b1ab678c5536b8f4cdee8809b7716` |
| 结构化包证明 | `artifacts/r9-release-security/2026-07-22-r9-package-proof.json` / `982cb399163d58292b18f2c2fae894e8798acf4c02c8bd5f72af93ff29ccf4cd` |

`release/publish` 当前严格包含 7 个文件：安装包、Blockmap、`latest.yml`、SHA256SUMS、`LICENSE`、`NOTICE` 和 `sbom.cyclonedx.json`。发布目录中的 6 个载荷与 `release` 根目录逐字节一致，SHA256SUMS 全部通过；`latest.yml` 的 path、size 和 SHA512 与安装包一致。

安装包、`DevHub.exe` 和 Windows Codex Shim 的 PE Certificate Table 均为 `offset=0,size=0`，三者当前均未签名。签名或任何重新打包都会改变相应哈希，必须重新生成 Blockmap、`latest.yml`、SHA256SUMS 和本表。

## 当前自动验证结果

- 完整 Vitest：`238 passed | 7 skipped` 个测试文件，`2081 passed | 17 skipped` 个测试，0 failed。
- 完整 Electron E2E：`87 passed | 1 skipped`，0 failed；Toast 定向回归 10/10，两个历史波动用例回归 20/20。
- 静态与契约：no-emoji（940 files）、Zod source of truth、TypeScript、ESLint、i18n coverage / English leak、no-cloud、no-OCR、NSIS uninstall、theme/density/motion/seasonal 全部通过。
- 供应链：420 个生产许可证条目通过，只有 1 个有文档依据的 manifest exception；CycloneDX SBOM 为 447 components。
- 生产审计：0 critical、0 high、1 moderate；唯一 `GHSA-5v7r-6r5c-r473` 只在 `file-type@16.5.4` 的可执行补丁、锁文件绑定和畸形 ASF 有界回归通过后被精确忽略。
- Native ABI：包内 Electron ABI 148 的真实 SQLite 查询通过；打包后恢复的 Node `v24.16.0` / ABI 137 查询通过。
- 包内容：`app.asar` 有 61901 个列举项，顶层严格白名单通过，开发/测试/证据目录未入包，`LICENSE`、`NOTICE`、SBOM 与根文件逐字节一致，Codex Shim sidecar 和实际执行均通过。
- 生产构建与 Windows `package:win`：通过；最终结构化 package proof 为 `allPassed=true`。
- R9 无窗口证明：正式结果为 10 轮 × 14 proofs = 140/140，`failedRoundCount=0`、`failedProofRunCount=0`；报告是 `artifacts/r9-no-window-proof-suite/2026-06-09-r9-no-window-proof-suite-open-gate-contract-sync-10x.json`，完整日志是 `artifacts/r9-release-validation/2026-07-22-r9-no-window-proof-suite-final-after-node-modules-restore.log`。
- 运行稳定性：第一次 10× 刷新在第 10 轮前遭遇工作区 `node_modules` 被外部并行文件操作整体移除，五个子证明均明确报缺少 Vitest/TypeScript，而不是产品断言失败。随后按 frozen lockfile 恢复依赖，Node ABI 137 的真实 SQLite 查询和受影响子证明 5/5 通过，受控源码仍为 1018 files / `b65c1f76b09f46d11794700e3f158fd82ec0e6f89e9a274dc66bff590cfae248`，再从第 1 轮重跑并得到上述 140/140；失败 sidecar 与失败 workspace 已在成功后精确清除。

关键原始日志：

- `artifacts/r9-release-validation/2026-07-22-full-vitest-final-after-toast-and-e2e-fixes.log`
- `artifacts/r9-release-validation/2026-07-22-electron-e2e-full-final-after-two-flake-fixes.log`
- `artifacts/r9-release-validation/2026-07-22-final-static-security-build.log`
- `artifacts/r9-release-validation/2026-07-22-check-prod-audit-final.log`
- `artifacts/r9-release-validation/2026-07-22-package-win-final-after-toast-root-fix.log`
- `artifacts/r9-release-security/2026-07-22-r9-package-proof.json`

## Gate 1–6 当前关闭状态

| Gate | Owner action | 当前状态 |
| --- | --- | --- |
| `ASSERT_NO_TELEMETRY` | `R9-ACTION-ADMIN-ZERO-EGRESS-CAPTURE` | 原始 WFP/ETW 证据 accepted；独立审查批准关闭 |
| `bench:p4.2-b:acceptance` | `R9-ACTION-CLAUDE-COMPLETION-THEN-30MIN-ORACLE` | Claude completion 与 30 分钟 oracle 两份证据 accepted；独立审查批准关闭 |
| `ASSERT_NO_STARTUP_FALSE_COMPLETE` | `R9-ACTION-AI-CLI-120S-LIVE-MATRIX` | 四 CLI 120 秒 live matrix accepted；独立审查批准关闭 |
| `ASSERT_CONTENT_PROGRESS` | `R9-ACTION-AUTH-BACKED-30S-CONTENT-PROGRESS` | 认证支持的内容进度证据 accepted；独立审查批准关闭 |
| `TASKMGR_SIDE_BY_SIDE_MANUAL_RECORDING` | `R9-ACTION-TASKMGR-SIDE-BY-SIDE-RECORDING` | 并排视觉/终止证据 accepted；独立审查批准关闭 |
| `WINDOWS_TERMINAL_CONPTY_CROSS_VERSION` | `R9-ACTION-WT-CONPTY-CROSS-VERSION-MATRIX` | 两个 Windows host/version 矩阵 accepted；独立审查批准关闭 |

独立审查文件：`artifacts/r9-owner-evidence-submissions/2026-07-22-codex-independent-review-dossier-1-6-wfp.json`。审查者为 `Codex-Independent-R9-Reviewer`，恰好给出六个唯一决定，并明确保留 `PDH_NATURALLY_AFFECTED_HOST_PROOF` 为开放状态。

## 唯一仍开放的产品门禁

- `PDH_NATURALLY_AFFECTED_HOST_PROOF`

该门禁要求另一台真实 Windows 主机天然出现首选 PDH counter family 不可用或 primary sampling failure，再证明 DevHub 使用另一真实 PDH family 完成 fallback。当前机器的正常 PDH characterization 不能替代“天然受影响主机”，也不使用人工破坏 counter 环境的结果冒充该证据。

## 交给用户的 P0 实测清单

### 安装与首次启动

1. 从 `release/publish/DevHub-Setup-1.0.0.exe` 安装，不要从旧的 2026-07-16 文件或临时目录安装。
2. 安装前可运行 `Get-FileHash -Algorithm SHA256`，结果应为 `fc67b1087fbedc13ebcd3b4424b3f30c11ef402ae4110316b74d353115049e1a`。
3. 核对安装目录选择、桌面/开始菜单快捷方式、主窗口、托盘和启动画面；首次启动不应无授权弹出终端。
4. 当前安装包未签名，Windows 会按本机信誉策略显示相应提示；公开发布前应使用可信 Authenticode 证书重建并复核。

### Profile、Tab 与真实 CLI

1. 创建多个 Profile 和 Tab，覆盖带空格及反斜杠的 cwd、命令参数、固定顺序和启动状态。
2. 退出并重新启动 DevHub，核对 Profile、Tab、cwd、参数、顺序和状态恢复。
3. 分别启动 Claude、Codex、Gemini CLI 和 Antigravity，核对认证状态、内容进度、完成/异常分类和 Request Continue 交互。
4. 核对 Windows Terminal 仅在显式授权时出现；后台证明和普通启动不应制造额外可见终端。

### 系统监控、备份与数据安全

1. 将 DevHub 系统监控与 Task Manager 并排核对 CPU、内存、磁盘、网络、进程数量、可用内存和进程终止后的刷新。
2. 创建备份，执行选择性恢复和冲突策略，重启后核对数据一致性。
3. 首轮卸载选择 No，确认 `%APPDATA%\DevHub` 和 `%LOCALAPPDATA%\DevHub` 数据保留；重装后验证恢复。
4. 在独立测试副本中卸载选择 Yes，只允许删除 DevHub 的两个应用数据目录，不得删除用户目录、桌面、文档或任意外置 `DEVHUB_USER_DATA_DIR`。
5. 使用旧版本覆盖安装到 `1.0.0`，确认升级不弹出删除数据提示且现有数据可用。

## 公开发布前的确定步骤

1. 精确审查并提交当前 dirty worktree 中属于 R9 的文件，禁止 `git add .`；当前 HEAD 仍是 `4f2797f9d1c6815ca9afd79b683c6d7d25464aca`，现有安装包不能由该 HEAD 的干净 checkout 单独重建。
2. 从干净 checkout 执行 frozen install、完整测试、生产构建和 Windows 打包；提交会改变 owner `currentRevision.commit`，需刷新 owner intake、10× no-window suite、readiness、contract-sync 和 doc-pointer。
3. 使用可信证书签名安装包、`DevHub.exe` 和 Codex Shim，验证 Authenticode 后重新计算全部哈希和更新元数据。
4. 在至少一台干净 Windows 11 机器完成安装、首次启动、数据保留/删除、覆盖升级和卸载实测；如声明 Windows 10 支持，单独完成 Windows 10 实测。
5. 只从最终 `release/publish` 上传 7 个文件，上传后下载回读并再次验证 size、SHA256、`latest.yml` SHA512 和 SHA256SUMS。
6. 发布页同时提供 AGPL-3.0 源码入口、版本说明、`NOTICE` 和 CycloneDX SBOM。

## 当前可复现与发布边界

- 当前候选由 `r9/0602-impl` 的 dirty worktree 构建；未 commit、未 push、未签名、未上传。
- 当前包适合用户立即进行本机安装生命周期实测；它不是已签名的公开发布终版。
- Gate 1–6 的本机证据和独立审批已经完成，不再按“七项全部未做”描述。
- R9 仍因唯一 PDH 天然受影响主机门禁而保持 active/incomplete；打包成功或用户安装成功都不会把该事实自动改成 complete。

---

## 历史快照边界

> 以下内容是 2026-07-16 的历史发布候选记录，保留用于审计实现演进；其中包大小、哈希、测试数量、七门禁全开和零 accepted submission 等数值均已被上面的 2026-07-22 当前交付状态取代，不得用于当前安装、签名或发布。

日期（历史快照）：2026-07-16

<details>
<summary>展开 2026-07-16 历史记录</summary>

## 交付结论

本轮已完成当前机器上可自动完成的实现检查、完整单元/集成测试、生产构建、Windows x64 NSIS 打包、包内容审计、许可证/SBOM 核验和哈希绑定。交付物可用于人工安装与真实功能测试。

该产物是未签名的本机发布候选，不是已签名的公开发布终版。R9 的七个产品门禁仍然保持打开，不能把本次打包成功解释为 `readyToClaimR9Complete=true`。

## 最终交付物

| 项目 | 值 |
| --- | --- |
| 安装包 | `D:\Desktop\CREATOR ONE\devhub\release\DevHub-Setup-1.0.0.exe` |
| 干净发布目录 | `D:\Desktop\CREATOR ONE\devhub\release\publish` |
| 版本 | `1.0.0` |
| 架构/目标 | Windows x64 / NSIS |
| Electron | `43.1.1` |
| 大小 | `190630022` bytes |
| 安装包 SHA256 | `1ca46090fd14b3644cc7712f2b90240305c20109627070aa9e02edafb1cf5d13` |
| Blockmap | `release/DevHub-Setup-1.0.0.exe.blockmap` |
| Blockmap SHA256 | `c2554ea1a03f1deed8cfd98854a5d66e0a7e4857b84c0c74530cdbe9a2e20f3b` |
| 更新元数据 | `release/latest.yml` |
| `latest.yml` SHA256 | `d4ef7936ff75ed447c7de3b7227981e704427eaf55b4ffcc233b69a4f7db2c55` |
| SHA256 清单 | `release/DevHub-1.0.0-SHA256SUMS.txt` (`287a79ad58bebe323b4c40fcd75edb0ca1e400a7592676392013289ce2515814`) |
| 解包应用 EXE SHA256 | `d54be26e1ec8942655ed228c6e257185b736a687e7b8d1ef21f72f91b7135c1a` |
| `app.asar` SHA256 | `16e66ad974a135e5e7a1bc7951e252f44b09ad48dc9d3bc3369602813756f54b` |
| Windows Codex Shim SHA256 | `b56c68b743c8d801736f18ea8d0e714d28516245d4d219830a9a519e23fa8084` |
| `better_sqlite3.node` SHA256 | `2615b7a3c784a4a90110e5b65c700310242fd40622972afcb3576f4757984b87` |
| node-pty x64 `conpty.node` SHA256 | `ee8f4e6f4dad71939eecfda11de249400e34bfefe4c8b48af13f3b5476f4035b` |

`latest.yml` 的 `path`、`size` 和 SHA512 已与最终安装包逐项比对通过。安装包、`DevHub.exe` 和 Windows Codex Shim 的 PE Certificate Table 均为 `offset=0,size=0`，因此三者当前都未签名。后续一旦签名或重新打包，本表中的文件哈希就会变化，必须重新计算并替换，不能继续使用本表旧值。

## 已完成的本机自动验证

- 完整串行 Vitest：`236 passed | 7 skipped` 个测试文件，`2029 passed | 17 skipped` 个测试；跳过项均为受显式授权保护的可见、实时或外部 bench。
- Native ABI 定向回归：6 个 SQLite/Profile/Tab/Queue 测试文件、94 个测试全部通过。
- 融合状态污染回归：目标命题 10/10 通过，完整 `R8RuntimeService.test.ts` 150/150 通过。
- 生产构建：main、preload、renderer 全部构建成功。
- Windows 打包：正常入口 `pnpm package:win` 成功生成 NSIS、Blockmap 和 `latest.yml`；builder 使用与依赖锁一致的 `node_modules/electron/dist`，不再经过 Windows 上会被文件扫描器锁住的 `.tmp` 目录重命名。
- Native ABI 双向实测：最终包以 `ELECTRON_RUN_AS_NODE=1` 运行 Electron `43.1.1` / ABI `148` 并成功执行 `better-sqlite3` 查询；打包结束后系统 Node `v24.16.0` / ABI `137` 同样成功执行查询，证明 wrapper 已恢复工作树 ABI。
- `release/publish` 只含 7 个发布文件；其中 SHA256 清单覆盖 6 个载荷并已在该目录逐项验证通过。
- R9 无窗口证据聚合器将每个隐藏子验证进程的 `TEMP/TMP/TMPDIR` 限定到可清理的 suite workspace；在系统盘仅剩约 19 MB 的条件下，正式 10 轮仍完成 14×10=140 次验证且零失败。
- Codex Shim 实际执行：退出码 0，stdout/stderr 保真，命名管道收到 3 帧。
- 许可证：420 个生产依赖条目通过；`OFL-1.1` 已进入允许列表并写入 `NOTICE`。
- SBOM：CycloneDX 文件包含 447 个组件；根目录与 `app.asar` 内的 SBOM 已逐字节比对相同。
- 发布契约：无云依赖、无 OCR 依赖、NSIS 卸载数据提示、主题、密度、动效和 R8 外部门禁自测通过。
- R9 无窗口证明：10 轮 x 14 proofs = 140/140，失败轮次和失败 proof 均为 0。
- 最终 `app.asar`：`385187022` bytes、61842 个列举路径、59105 个提取文件；顶层仅保留 `out`、生产 `node_modules`、运行时 `resources`、`package.json`、`LICENSE`、`NOTICE` 和 SBOM。
- 包内容排除：`src`、`artifacts`、`e2e`、`coverage`、`docs`、`scripts`、`prompts`、`test-results`、`playwright-report` 及构建输出中的旧 bench 报告均未入包。
- 包内一致性：`LICENSE`、`NOTICE`、SBOM 与仓库根文件逐字节一致；`file-type@16.5.4` 的 ASF 防无限循环 guard 已在最终 `app.asar` 中确认存在。
- 敏感内容复核：对最终包内可识别文本使用带边界的 `sk-`、`tok-`、AWS、JWT 和 Bearer 模式复核；唯一严格命中是应用脱敏规则自身的说明文字 `Bearer authentication headers`，不是凭据。通用备份扫描器不用于直接判断 PE/PAK/DLL/ASAR，因为把二进制按 UTF-8 扫描会产生随机假阳性。

## 本轮发布加固

1. 将 NSIS 卸载脚本从本机忽略且未纳管的 `build/installer.nsh` 移到可提交的 `resources/installer.nsh`，并同步打包配置与现有安全校验。
2. electron-builder wrapper 现在以有界隐藏子进程执行 builder，并在 builder 成功、非零退出或启动失败后都恢复 `better-sqlite3` 的系统 Node ABI；5 个标准库自测和一次真实非法参数失败路径均证明恢复步骤执行。
3. 打包前仍用 `@electron/rebuild` 只重建直接使用 V8 ABI 的 `better-sqlite3`。node-pty、node-window-manager、win32-displayconfig 等 Node-API/预构建模块不再被 electron-builder 强制源码重编译，因此 `build.npmRebuild=false` 只关闭重复的全树重建，不会跳过 `better-sqlite3` 的 Electron ABI 校验。
4. `build.electronDist=node_modules/electron/dist` 复用锁定版本的已解包 Electron，绕开 Windows 文件扫描器对 `default_app.asar` 造成的 `.tmp` rename `EPERM`；没有修改第三方依赖，也没有加入新依赖。
5. 为 `build.files` 增加运行时白名单，阻止源码、测试、覆盖率和 R9 证据进入安装包。修复前的 `app.asar` 为 3958361636 bytes、97022 项；最终安全升级后的 `app.asar` 为 385187022 bytes、61842 个列举路径。
6. `extraResources` 只复制当前 `${platform}-${arch}` 的 Codex Shim，Windows 包不再携带残留的 macOS/Linux Shim。
7. 固定安装包名称为 `${productName}-Setup-${version}.${ext}`，使本地文件、Blockmap 和 `latest.yml` 路径一致。
8. 将 `OFL-1.1` 加入现有许可证允许列表，并让 `NOTICE`、SBOM 与包内字体许可证保持一致。

## 依赖与运行时安全收尾

1. 将已停止支持的 Electron `28.3.3` 升级到 `43.1.1`，并同步到 electron-builder `26.15.3`、electron-vite `5.0.0`、Vite `7.3.6`、Vitest `4.1.10` 和 `better-sqlite3` `12.11.1`。
2. 使用 pnpm `11.13.1` 的 bulk advisory 路径审计生产树。初始结果为 1 critical、15 high、29 moderate、3 low；最终原始结果只剩 `GHSA-5v7r-6r5c-r473` 一条 moderate。
3. 该 GHSA 的上游修复只存在于与当前 Jimp 链不兼容的 `file-type >=21.3.1`。仓库通过 `patches/file-type@16.5.4.patch` 精确回移上游位置前进 guard；`scripts/verify-file-type-asf-patch.mjs` 同时验证锁文件配置、实际安装源码和 2 秒上限的 55-byte 畸形 ASF 回归。最终包内 guard 也已提取确认。因此有效生产告警为 0，审计忽略只覆盖这一条经过可执行验证的 GHSA。
4. 完整开发依赖树从 1 critical、38 high、25 moderate、6 low 收敛到 0 条未忽略 advisory；输出仍在 metadata 中保留 1 条已验证、已忽略的 moderate，不把它伪装成版本号已升级。
5. pnpm 10 的 frozen install 与 pnpm `11.13.1` 的 frozen-lockfile 供应链策略均通过；最终检查 1270 个锁文件条目。
6. 证据汇总见 `artifacts/r9-release-security/2026-07-16-r9-release-security-summary.json`。其中同时固定了审计前后计数、补丁/锁文件哈希、最终包哈希、PE Certificate Table 和包内容审计结果。

本机 `C:` 当前剩余空间不足 1 GB，直接使用默认 `TEMP` 重打 NSIS 可能出现 `error creating mmap` 或 `ENOSPC`。本次最终候选已通过把 `TEMP/TMP` 临时定向到 `D:` 完成重建；若用户后续签名或重新打包，应先释放系统盘空间，或继续使用具有至少 1 GB 可用空间的短路径临时目录。发布上传应只从 `release/publish` 取文件；两次旧提取失败留下的 `.tmp/resources/default_app.asar` 从未进入发布目录、安装包或校验清单，最终复核时句柄已释放，两棵精确的临时树均已删除。

## 源码可复现边界

当前候选由 `r9/0602-impl` 的 dirty worktree 构建；HEAD 仍是 `4f2797f9d1c6815ca9afd79b683c6d7d25464aca`，发布输入尚未提交。当前 EXE 可以作为本机安装测试候选，但不能宣称可由该 HEAD 的干净 checkout 重建。

公开发布前必须精确审查并提交本轮源文件，禁止 `git add .`；随后从干净 checkout 重新安装 frozen lockfile、构建、打包、签名并重算安装包、Blockmap、`latest.yml`、SBOM 和 SHA256SUMS。提交会改变 owner `currentRevision.commit`，因此还必须刷新 owner intake、no-window suite、readiness 和 doc-pointer 链。

## 交给用户的 P0 实测清单

### 安装、启动和持久化

- 在干净的 Windows 11 标准用户环境安装，核对安装目录选择、桌面快捷方式和开始菜单快捷方式。
- 首次启动确认主窗口、托盘图标和启动画面正常，且没有未经同意弹出终端。
- 创建 Profile，启动 Claude/Codex，创建并固定多个 Tab，重启 DevHub 后核对 Profile、Tab、cwd、参数、顺序和状态恢复。
- 验证直接 cmd 路径包含空格和反斜杠时可以启动，Windows Terminal 路径仍遵守显式可见终端授权。
- 验证备份创建、选择性恢复、冲突策略和重启后的数据一致性。

### R9 真实行为

- 对 Claude、Codex、Gemini CLI、Antigravity 各执行真实认证任务，检查启动阶段不误报完成、内容进度持续更新、完成与异常分类正确。
- 对需要继续输入的场景检查 Request Continue 倒计时、首次确认、白名单和取消路径，不允许后台静默注入。
- 将系统监控与 Windows Task Manager 并排录制，对 CPU、内存、磁盘、网络、进程数量、可用内存和列口径进行人工比对。
- 在管理员会话执行应用范围的 60 秒 `pktmon` 零外联采集并保存原始证据；当前非管理员预检只证明环境状态，不代表该门禁通过。
- 在满足真实认证和样本要求后执行 120 秒 live matrix、Claude completion oracle 和 30 分钟 P4 接受测试。

### 卸载和升级

- 首轮卸载选择 No，确认 `%APPDATA%\DevHub` 和 `%LOCALAPPDATA%\DevHub` 数据保留；重装后确认数据可恢复使用。
- 在独立测试副本中卸载选择 Yes，确认只删除 DevHub 的两个应用数据目录，不删除用户目录、桌面、文档或任意 `DEVHUB_USER_DATA_DIR`。
- 使用旧版本到 `1.0.0` 的覆盖安装测试升级路径，确认更新流程不会弹出删除数据提示。

## 公开发布前仍需完成

1. 使用可信代码签名证书重新打包并验证安装包、`DevHub.exe` 和 Codex Shim 的 Authenticode；当前候选三者均未签名。
2. 在至少一台干净 Windows 11 环境完成上述 P0 安装/卸载/升级实测；如要声明 Windows 10 支持，还需单独实测 Windows 10。
3. 只从 `release/publish` 上传 `DevHub-Setup-1.0.0.exe`、对应 `.blockmap`、`latest.yml`、SHA256SUMS、许可证、`NOTICE` 和 SBOM；上传后再次核对文件大小、SHA256、`latest.yml` SHA512 与下载回读结果。
4. 公开发布页同时提供 AGPL-3.0 源码入口、版本说明、`NOTICE` 和 CycloneDX SBOM。
5. 由用户决定是否补齐下列七个产品门禁；没有对应原始证据和独立 closure review 时不得改写为通过。

## 未关闭的产品门禁

- `ASSERT_NO_TELEMETRY`
- `bench:p4.2-b:acceptance`
- `ASSERT_NO_STARTUP_FALSE_COMPLETE`
- `ASSERT_CONTENT_PROGRESS`
- `TASKMGR_SIDE_BY_SIDE_MANUAL_RECORDING`
- `WINDOWS_TERMINAL_CONPTY_CROSS_VERSION`
- `PDH_NATURALLY_AFFECTED_HOST_PROOF`

当前机器状态仍是 `readyToClaimR9Complete=false`、`openGateCount=7`、`closedMachineGateCount=12`、`acceptedSubmissionCount=0`、`actionsReadyForSubmission=7`、`actionsWithAcceptedEvidence=0`。其中跨 Windows Terminal/ConPTY 版本主机和天然触发 PDH primary failure 的主机，不能由当前机器保证产生；本轮按用户要求跳过并交由外部环境处理。

</details>
