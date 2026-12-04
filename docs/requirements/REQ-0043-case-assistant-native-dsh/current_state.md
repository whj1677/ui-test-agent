<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0043 当前状态

- 需求标题：AI用例助手迁移至原生DSH与统一轻量增量升级

## 元数据

- 需求状态：已完成实现与正式4322验收（待用户人工确认与提交）
- 治理分级：G2
- 当前版本：2
- 最后更新：2026-11-30

## 当前有效用户需求

| UN | 状态 | 内容 |
|---|---|---|
| UN-0043-01 | 已确认 | 将 AI 用例助手底层执行引擎从旧版 harness-probe（@deepseek-ai/dsh@0.1.6-alpha.2）迁移至内置原生 DSH（@deepseek-ai/dsh@0.2.0-rc.2），补齐结构化失败诊断，并与 REQ-0042 统一产出面向 0.1.1-native.20261118.assistant-transfer 的免重打包轻量增量升级补丁包。 |

## 当前有效开发需求

| DR | 状态 | 内容 |
|---|---|---|
| DR-0043-01 | 已实现 | AI 用例助手切换为受管原生 DSH 0.2.0-rc.2 每轮独立 headless 子进程，使用独立每轮 DSH_HOME、stdin 传入提示词、省略 OpenAI 风格 DEEPSEEK_BASE_URL，并在 finally 块清理每轮目录（Windows 先清 0o400 只读属性）。 |
| DR-0043-02 | 已实现 | 在 0.2.0-rc.2 overlay、guard 插件与配置校验中实现强依赖 fail-closed 的 5 工具只读隔离，禁用 spill-policy/spill-local 防止大资料被截断，并适配 0.2.0-rc.2 session format v4 的 notice source 与 command-goal 禁用。 |
| DR-0043-03 | 已实现 | 补齐 AI 用例助手结构化诊断证据与 UI 查看原因脱敏中文说明，消除 CASE_ASSISTANT_DSH_FAILED 黑盒。 |
| DR-0043-04 | 已实现 | 泛化轻量增量升级器与打包脚本，生成面向 0.1.1-native.20261118.assistant-transfer 的统一增量补丁包（合并 REQ-0043 与 REQ-0042 共 27 个文件改动，含字面量替换、原子 journal 落盘与中断回滚恢复）。 |

## 当前有效设计

| DD | DR | 状态 | 内容 |
|---|---|---|---|
| DD-0043-01 | DR-0043-01 | 已落地 | 采用方案 A：每轮独立受管 0.2.0-rc.2 headless 子进程 + 独立每轮 DSH_HOME + stdin 传提示词 |
| DD-0043-02 | DR-0043-02 | 已落地 | headless-runner 强依赖 workbenchCaseAssistantGuard + 禁用 42 个非助手及 spill 插件 + 原生配置校验器 + session v4 notice source 适配 |
| DD-0043-03 | DR-0043-03 | 已落地 | 在 dsh-client 本地分类 0.2.0-rc.2 错误码与 lifecycle OS 错误码，并由前端查看原因格式化中文提示 |
| DD-0043-04 | DR-0043-04 | 已落地 | 统一增量补丁包（workspace-native-assistant-v1，版本后缀 +native-ca.1，覆盖 27 文件）合并 REQ-0043 + REQ-0042，采用字面量字节替换与原子 journal 回滚 |

## 当前有效任务

| TK | DR/DD | 状态 | 内容 |
|---|---|---|---|
| TK-0043-01 | DR-0043-01 / DR-0043-02 / DD-0043-01 / DD-0043-02 | 已完成 | 实现原生 DSH 0.2.0-rc.2 用例助手 overlay（42 禁用项）、guard 强依赖、MCP 405 处理、json-recovery v4 适配、原生配置隔离校验、独立每轮 DSH_HOME 与 index.mjs 启动解耦。 |
| TK-0043-02 | DR-0043-03 / DD-0043-03 | 已完成 | 补齐 dsh-client 本地 0.2.0-rc.2 错误码与 lifecycle OS 错误码诊断采集，并在 case-assistant.js 展示脱敏中文失败原因。 |
| TK-0043-03 | DR-0043-04 / DD-0043-04 | 已完成 | 升级 incremental-upgrade.mjs（字面量替换、原子 saveJournal、PREPARED/COMMITTED 中断回滚、workspace-native-assistant-v1 支持）、upgrade-bootstrap.cs 与 package-workspace-upgrade.py，在合入 REQ-0042 后生成并演练面向 20261118.assistant-transfer 的统一轻量增量补丁包。 |

## 当前有效验证项

| VT | DR | 状态 | 内容 | 当前证据 |
|---|---|---|---|---|
| VT-0043-01 | DR-0043-01 / DR-0043-02 / DR-0043-03 | 已通过 | 用例助手原生 DSH 0.2.0-rc.2 单测与集成测试（配置组合与 dump-config 校验、guard 强依赖与精确 5 工具白名单、spill 禁用大输出不截断、stdin 传参、每轮 DSH_HOME 含只读文件清理、json-recovery 兼容、QUOTA/AUTH/spawn 诊断采集与脱敏 UI 文案）。 | node --test workbench/tests/case-assistant-*.test.mjs workbench/tests/dsh-skill-isolation.test.mjs（7 文件 117/117 通过，0 失败，0 跳过）。 |
| VT-0043-02 | DR-0043-01 / DR-0043-02 | 已通过 | 既有旧 harness 隔离与回归测试（dsh-skill-isolation.test.mjs、case-assistant-manager/output/source-support/view 等），确认不动 harness-probe 且历史对话/草稿/旧建例链路无回归。 | dsh-skill-isolation.test.mjs 与全部 case-assistant/requirements 回归通过（117/117 及合并后 283/283 后端 + 272/272 前后端），git status 确认 harness-probe/ 0 改动。 |
| VT-0043-03 | DR-0043-04 | 已通过 | 统一轻量增量补丁包单测与临时克隆目录端到端演练（从 0.1.1-native.20261118.assistant-transfer 克隆目录执行：升级检查 -> 应用升级 -> verify-portable.mjs 通过 -> 模拟 PREPARED 中断回滚恢复 -> 正常回退 -> verify-portable.mjs 通过，验证 $' 字符零损坏与原数据保留）。 | node --test workbench/tests/incremental-upgrade.test.mjs（13/13 通过，含旧 office-docx-read-v1 7 项与新 PREPARED/COMMITTED/stale-lock/literal-$' 6 项）。产出 artifacts/UITestAgent-Patch-NativeCaseAssistant.zip（386,908 字节，SHA-256 ec6ba039c9569681d575a52b4b1cfd0e4c94d848f9004450f069f38e4b4049bf）。在 0.1.1-native.20261118.assistant-transfer 完整克隆目录演练全通过：运行中拦截 UPGRADE_WORKBENCH_RUNNING -> check READY_TO_UPGRADE (27 files) -> UPGRADED (+native-ca.1) -> mcp-session.mjs 字面量 $' 完好 -> verify-portable 通过（54,673 文件） -> 幂等重跑 ALREADY_CURRENT -> ROLLED_BACK (27 files) -> verify-portable 恢复原始 54,671 文件与原 source_sha256。 |
| VT-0043-04 | DR-0043-01 / DR-0043-02 / DR-0043-03 | 已通过 | 正式工作台 http://127.0.0.1:4322/workspace/ 重启加载与端到端实测（含原生 DSH 用例助手可用态、隔离启动与真实发送/图片读取、草稿编辑、转入用例库、Excel 导出及与 REQ-0042 合并后的全流程回归）。 | 正式 4322 受控重启为 service-d2e16e94-ee78-44de-b957-b8467460e20b（原 fresh25-b 数据根指纹不变，case_assistant/native_dsh 均 available）。在隔离项目 project-8db5b788-64dc-4a10-be87-667e0c771a85 执行 1 轮已授权真实 DeepSeek 对话（turn-3d3265ac-6fde-4799-bea0-57b49755e1c3）：status=COMPLETED、engine=dsh-native、native_dsh_version=0.2.0-rc.2、耗时 46.6s、exit_code=0、context_read=true、source_segments_read=2、images_read=1（order-approval-ui.png）、生成 2 条 UI/BACKEND 用例；草稿保存（rev 0->1）、转入项目用例库（case-43a98c9d-...）、UI/BACKEND Excel 导出（10,625B / 10,498B 有效 xlsx）及每轮 DSH_HOME 清理（0 残留）全通过。 |

## 人工待确认项

- [ ] 无阻塞项；待用户在目标安装机验证 升级测试工作台.exe 实装体验，以及确认是否执行本地 git commit。

## 本轮禁止实现内容

- 不修改 harness-probe/；不触碰用户真实 %LOCALAPPDATA%\UITestAgent 安装目录与真实项目 project-79a0af46；不自动 commit/push。
