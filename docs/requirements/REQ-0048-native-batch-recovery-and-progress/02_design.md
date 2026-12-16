<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0048 设计

## 设计标识

| DD | 关联 DR | 状态 | 方案摘要 | 设计理由 |
|---|---|---|---|---|
| DD-0048-01 | DR-0048-01 / DR-0048-02 | 已实现 | 新增共享单一事实源 workbench/server/native-dsh/summary.mjs，并在 manager.mjs 并发合并键与 console.mjs 中接入 task_id 单任务范围过滤。 | 统一多端计数口径并杜绝最新损坏记录回退旧 PASSED 与全尝试历史重复业务执行，同时彻底避免弹窗与测试记录页并发串用 Promise。 |
| DD-0048-02 | DR-0048-03 | 已实现 | 新增纯逻辑模块 workbench/server/native-dsh/batch-scheduler.mjs，并在 client.mjs 将 onTimeout 改为透传 code，仅总截止时间中止任务级 AbortController。 | 解耦确定性外环分片/恢复与 LLM 内环，修复单轮空闲超时误杀整任务信号及形参过期快照问题，并保证固定总截止时间与单调递增 batch_number。 |
| DD-0048-03 | DR-0048-01 / DR-0048-03 | 已实现 | 弹窗维护生命周期级 verifiedCache（关闭即清、失败不缓存），在打开及运行转终态自动异步核验并注入每次轮询 paint；续跑入口保留 URL resume_task、先清空旧选区再严格按版本与 SHA-256 勾选。 | 消除终态轮询覆盖核验数字、重开漏检篡改、同项目跳转不关模态框与旧 200 条选区残留误提交。 |
| DD-0048-04 | DR-0048-04 | 已实现 | 在 incremental-upgrade.mjs 注册 native-batch-recovery-v1（+batch-fix.1，24 项精确白名单与 supportsNewEdits），并新增 package-batch-recovery-upgrade.py 按实装基线原始字节计算哈希打包。 | 复用既有事务备份、清单校验与原子回退机制，避免 Windows CRLF/LF 哈希失配导致现场升级被拒。 |

## 接口与数据流

- GET /api/case-library/projects/:projectId/native-dsh/tasks?view=summary 与 /tasks/:taskId?view=progress 保持只读 session.json 与 results_unverified: true，新增 execution_overview、turn_reason_kind、turn_error_code、remaining_case_ids、resumable、recovery_summary、software_version。
- GET /api/case-library/projects/:projectId/native-dsh/console?view=summary&task_id=:taskId 支持按单任务过滤并在 tasks[] 中输出统一权威 summary 与 remaining_case_ids。
- 前端创建超时复用既有 GET /api/case-library/projects/:projectId/native-dsh/requests/:requestId（HTTP 200 FOUND/STARTING/NOT_FOUND）恢复，续跑复用 #/projects/:id/native-dsh?resume_task=:taskId。

## 模块文档影响

- 新增增量升级说明 workbench/docs/native-batch-recovery-upgrade.md；其他模块文档暂未随本轮调整。

## 风险与回滚

- 离线增量包采用逐文件事务备份与 journal 日志，支持通过 --rollback --id native-batch-recovery-v1 逐字节恢复至原基线版本（0.2.0-native.20261214 或 0.2.0-native.20261214.3）并删除新增文件，不触动用户配置、模型密钥与项目数据。
- 未自动执行 git commit/push/tag；补丁演练在只读提取的离线基线上完成，未运行任何安装程序。
