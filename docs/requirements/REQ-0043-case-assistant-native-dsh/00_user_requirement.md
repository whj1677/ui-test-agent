<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0043 用户需求

## 原始输入

> 用户安装好后在使用AI助手的时候报错 CASE_ASSISTANT_DSH_FAILED，他别的功能是正常的，看看怎么修复最好不重新打包；随后用户确认：把AI用例助手改成原生的DSH，保留现有页面交互与全部功能不变，保持5工具只读隔离边界，仅迁移AI用例助手不动旧harness-probe，并与接手的REQ-0042（单项目单实例工作台与本机读取状态继承）及python-local-snapshot修复合并打包为面向桌面安装包版本（0.1.1-native.20261118.assistant-transfer）的同一份轻量增量升级补丁包。

## 结构化理解

| UN | 状态 | 目标 | 约束 | 成功标准 |
|---|---|---|---|---|
| UN-0043-01 | 已确认 | 将 AI 用例助手底层执行引擎从旧版 harness-probe（@deepseek-ai/dsh@0.1.6-alpha.2）迁移至内置原生 DSH（@deepseek-ai/dsh@0.2.0-rc.2），补齐结构化失败诊断，并与 REQ-0042 统一产出面向 0.1.1-native.20261118.assistant-transfer 的免重打包轻量增量升级补丁包。 | 前端交互与历史对话/草稿完全兼容；严格维持仅 5 个用例助手 MCP 工具的只读隔离边界；不引入新 npm 依赖；不动 harness-probe 及其他历史模块；遵循正式 4322 单入口规则；不自动 commit/push。 | 正式 4322 工作台通过原生 DSH 0.2.0-rc.2 运行 AI 用例助手且仅暴露精确 5 个受控工具；报错能展示脱敏中文诊断明细；增量补丁包在 0.1.1-native.20261118.assistant-transfer 克隆目录完成升级、verify-portable 校验与回退全通过。 |

## 已确认事实

- 桌面安装包 UITestAgent-Setup.exe（2026-11-18）对应已安装版本 0.1.1-native.20261118.assistant-transfer，包内已自带 workbench/native/node_modules/@deepseek-ai/dsh@0.2.0-rc.2（含 dsh-base、dsh-headless、dsh-mcp-client、dsh-llm-deepseek-api-key、@img/sharp-win32-x64）。
- 0.2.0-rc.2 实测需同步禁用 command-goal（总计 42 个非助手插件）且 session format v4 要求自定义 notice source 使用 producer-owned kind（plugin:workbench-case-assistant-guard），已落地并通过全部离线与实模验证。
- 旧增量升级器 String.replace 对 mcp-session.mjs 中的字面量 $' 存在特殊替换陷阱，已修复为函数回调 () => after，并在 0.1.1-native.20261118.assistant-transfer 真实克隆目录验证升级、幂等重跑、verify-portable 与回退全通过。
- 正式 4322 工作台在受控重启后已用 1 轮已授权真实 DeepSeek 模型请求跑通原生 DSH 0.2.0-rc.2 多模态（Markdown + PNG）生成、草稿保存、转入用例库、Excel 导出及每轮隔离 DSH_HOME 清理。

## 推断与待确认

- 增量补丁包已在本机基于 0.1.1-native.20261118.assistant-transfer 完整克隆目录演练通过；在终端客户机器实际双击运行 升级测试工作台.exe 待交付后由客户侧确认。
