<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0043 开发需求

## Schema

- schema: ai-engineering-context/req-package-v1

## 开发需求

| DR | 状态 | 开发需求 | 验收标准 | 约束 |
|---|---|---|---|---|
| DR-0043-01 | 已实现 | AI 用例助手切换为受管原生 DSH 0.2.0-rc.2 每轮独立 headless 子进程，使用独立每轮 DSH_HOME、stdin 传入提示词、省略 OpenAI 风格 DEEPSEEK_BASE_URL，并在 finally 块清理每轮目录（Windows 先清 0o400 只读属性）。 | 不依赖旧 harness-probe 二进制或 %LOCALAPPDATA%\ui-test-agent\runtime\dsh\profiles\headless；服务启动解耦 WORKBENCH_HARNESS_PATCH；每轮结束后临时 DSH_HOME 清理干净。 | 保持现有前端 API、历史对话存储、草稿编辑、转入用例库、Excel 导出及 json-recovery 逻辑兼容；不动 harness-probe/。 |
| DR-0043-02 | 已实现 | 在 0.2.0-rc.2 overlay、guard 插件与配置校验中实现强依赖 fail-closed 的 5 工具只读隔离，禁用 spill-policy/spill-local 防止大资料被截断，并适配 0.2.0-rc.2 session format v4 的 notice source 与 command-goal 禁用。 | 42 个非助手插件（含 plan-mode、mcp-resources、tool-jobs、spill-policy、spill-local、command-goal、shell/fs/web/subagent/workflow/telemetry/session-log-deepseek 等）全部禁用；headless-runner 强依赖 workbenchCaseAssistantGuard；agent/created 验证可见工具恰好为精确 5 个 MCP 工具；独立原生配置校验覆盖包名、禁配项、guard URL 与 inject。 | 保留 attachment-local 保障 read_image 图片能力；保留旧 assertControlledDshConfig 不影响其他模块。 |
| DR-0043-03 | 已实现 | 补齐 AI 用例助手结构化诊断证据与 UI 查看原因脱敏中文说明，消除 CASE_ASSISTANT_DSH_FAILED 黑盒。 | dsh-client 本地解析 0.2.0-rc.2 全部 provider_error（含 QUOTA、CONTEXT_WINDOW_EXCEEDED、INVALID_REQUEST、MISSING_CREDENTIAL、HTTP_4xx/5xx）与 probe/run 阶段白名单 OS spawn_error_code，写入 generation.failed 诊断日志及 turn.execution.process；UI 查看原因按脱敏字段展示明确中文原因。 | 严禁落盘或展示 API Key、原始 stderr 或完整提示词。 |
| DR-0043-04 | 已实现 | 泛化轻量增量升级器与打包脚本，生成面向 0.1.1-native.20261118.assistant-transfer 的统一增量补丁包（合并 REQ-0043 与 REQ-0042 共 27 个文件改动，含字面量替换、原子 journal 落盘与中断回滚恢复）。 | 修复 String.replace 对 $' 等特殊字符的破坏；saveJournal 采用同目录临时文件+原子 rename；回滚兼容 PREPARED 与 COMMITTED 中断日志并清理过期锁；升级前置检查 4322 已停止、原生 DSH 0.2.0-rc.2 存在、精确 before_sha256 匹配；升级与回退后 verify-portable.mjs 均通过且版本串 <= 80 字符。 | 不引入新 npm 依赖；不向安装根目录残留未登记文件；完整保留用户项目数据、配置与密钥；保留旧 office-docx-read-v1 兼容。 |

只有状态为 已确认 且验收标准明确的 DR 才能成为正式测试 oracle。
