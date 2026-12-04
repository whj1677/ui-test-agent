<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0043 设计

## 设计标识

| DD | 关联 DR | 状态 | 方案摘要 | 设计理由 |
|---|---|---|---|---|
| DD-0043-01 | DR-0043-01 | 已落地 | 采用方案 A：每轮独立受管 0.2.0-rc.2 headless 子进程 + 独立每轮 DSH_HOME + stdin 传提示词 | 天然隔离每轮一次性 127.0.0.1 MCP 端点、彻底消除旧 profiles/headless junction 故障，且 100% 沿用现有会话存储与前端交互。 |
| DD-0043-02 | DR-0043-02 | 已落地 | headless-runner 强依赖 workbenchCaseAssistantGuard + 禁用 42 个非助手及 spill 插件 + 原生配置校验器 + session v4 notice source 适配 | 防止 0.2.0-rc.2 静默跳过失效 guard、杜绝 plan-mode/mcp-resources/tool-jobs/command-goal 额外工具或启动告警，并避免 spill-policy 截断大文档 JSON。 |
| DD-0043-03 | DR-0043-03 | 已落地 | 在 dsh-client 本地分类 0.2.0-rc.2 错误码与 lifecycle OS 错误码，并由前端查看原因格式化中文提示 | 在不修改 harness-probe/ 的前提下补齐 QUOTA/CONTEXT_WINDOW_EXCEEDED/INVALID_REQUEST/spawn 错误可见性，同时严守脱敏边界。 |
| DD-0043-04 | DR-0043-04 | 已落地 | 统一增量补丁包（workspace-native-assistant-v1，版本后缀 +native-ca.1，覆盖 27 文件）合并 REQ-0043 + REQ-0042，采用字面量字节替换与原子 journal 回滚 | 单次约 378 KB 补丁即可让已安装 20261118.assistant-transfer 用户同时获得原生 DSH 助手与单项目单实例工作台，避免 500MB 重打包并修复 $' 损坏和中断恢复缺陷。 |

## 接口与数据流

- workbench/server/index.mjs: 安全解析 nativeDshPackage(paths.repoRoot)，显式向 createCaseAssistantClient 注入 binary、nativeVersion、provider='deepseek-official'、model='deepseek-flash'、enabled、homeRoot 与 modelCredentialProvider。
- workbench/server/case-assistant/dsh-client.mjs: --dump-config 原生隔离校验 -> 启动临时 loopback MCP（GET/DELETE 返回 405） -> --profile headless --patch <yml> --json - (stdin) -> 结构化 processEvidence 诊断落盘 -> finally 递归清 0o400 只读属性并删除每轮 DSH_HOME。
- workbench/scripts/incremental-upgrade.mjs & package-workspace-upgrade.py: 支持 workspace-native-assistant-v1 升级包生成、前置校验、原子替换、manifest/release 同步更新、PREPARED/COMMITTED 安全回滚，产出 artifacts/UITestAgent-Patch-NativeCaseAssistant.zip。

## 模块文档影响

- 仅影响用例助手执行引擎、配置隔离校验、前端错误提示与增量升级工具；harness-probe/ 0 改动，历史数据格式零破坏。

## 风险与回滚

- 风险 1：0.2.0-rc.2 附件目录文件带 0o400 只读属性导致 Windows 删除每轮 DSH_HOME 报 EPERM -> 已在 finally 清理前递归清只读属性，并在正式 4322 实测残留目录数 0。
- 风险 2：增量升级补丁仅适配 0.1.1-native.20261118.assistant-transfer 精确基线 -> 升级前强校验版本与 27 文件 SHA-256，且支持运行中 4322 保护及一键回退至原始字节与清单。
