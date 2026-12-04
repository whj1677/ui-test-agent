<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0043 任务

| TK | 关联 DR/DD | 状态 | 任务 | 验证入口 |
|---|---|---|---|---|
| TK-0043-01 | DR-0043-01 / DR-0043-02 / DD-0043-01 / DD-0043-02 | 已完成 | 实现原生 DSH 0.2.0-rc.2 用例助手 overlay（42 禁用项）、guard 强依赖、MCP 405 处理、json-recovery v4 适配、原生配置隔离校验、独立每轮 DSH_HOME 与 index.mjs 启动解耦。 | VT-0043-01 / VT-0043-02 |
| TK-0043-02 | DR-0043-03 / DD-0043-03 | 已完成 | 补齐 dsh-client 本地 0.2.0-rc.2 错误码与 lifecycle OS 错误码诊断采集，并在 case-assistant.js 展示脱敏中文失败原因。 | VT-0043-01 / VT-0043-04 |
| TK-0043-03 | DR-0043-04 / DD-0043-04 | 已完成 | 升级 incremental-upgrade.mjs（字面量替换、原子 saveJournal、PREPARED/COMMITTED 中断回滚、workspace-native-assistant-v1 支持）、upgrade-bootstrap.cs 与 package-workspace-upgrade.py，在合入 REQ-0042 后生成并演练面向 20261118.assistant-transfer 的统一轻量增量补丁包。 | VT-0043-03 |

任务状态必须反映真实进度；需求未确认时不得标记为已完成。
