<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0048 变更记录

| 日期 | 版本 | 类型 | 变更内容 | 影响 | 确认人 |
|---|---:|---|---|---|---|
| 2026-12-15 | 1 | 新增 | 修复 200 条任务失败误显绿色 200、补齐诊断日志与统一统计口径、落地冷启动 5 条探路/缩片重试/2 次超时止损/一键续跑与创建超时幂等恢复，准备 R3 离线增量更新包。 | Native DSH 编排与执行器、控制台与报告统计、测试进度弹窗与前端测试启动页、离线增量更新器。 | 用户已确认全量修复方案、开发计划与增量更新包交付方式。 |
| 2026-12-15 | 2 | 变更 | 响应现场 0.2.0-native.20261214 报 UPGRADE_VERSION_NOT_SUPPORTED，只读提取 dist/UITestAgent-Setup.exe 补齐 error-messages.js 双基线变体，并补齐 batch-scheduler.mjs 对 AUTH/QUOTA/blocked 的立即止损。 | batch-scheduler.mjs、native-batch-recovery-upgrade.md、artifacts/UITestAgent-Patch-NativeBatchRecovery.zip。 | 用户反馈现场版本不匹配后直接修复并重建双基线增量包。 |

历史记录只保留在本文件；已撤销或已替换内容不得继续出现在当前任务、验证和当前 trace 中。
