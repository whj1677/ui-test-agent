<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0048 开发需求

## Schema

- schema: ai-engineering-context/req-package-v1

## 开发需求

| DR | 状态 | 开发需求 | 验收标准 | 约束 |
|---|---|---|---|---|
| DR-0048-01 | 已实现 | 分离测试进度弹窗与状态条的生命周期色彩和全部通过绿色门禁，增加客观覆盖概览、单任务异步核验回填与明确失败原因，跳转导航前自动关闭弹窗。 | 失败/超时为红色，部分完成/取消/中断为橙色，待核验为中性灰，仅核验全部通过为绿色；progressSummary 保持零额外读盘与 results_unverified 契约；弹窗打开及运行转终态自动请求 console?view=summary&task_id= 回填且轮询不覆盖。 | 不破坏 ui-switch-perf.test.mjs 零额外读盘及未核验隐藏数字契约，不在未核验时伪造 0 通过或全部通过。 |
| DR-0048-02 | 已实现 | 补齐 DSH turn/end 真实原因枚举与安全错误码、执行器用途与测试发现/超时分类诊断日志，统一进度、控制台、测试记录与报告的统计口径与不回退规则。 | dsh/turn/end 不再将 error/blocked/max-tokens/aborted 洗成 null；Playwright 单测 timedOut 准确判 TIMED_OUT/TEST_TIMEOUT；ERROR 在所有视图统一计失败；最新记录损坏或不可核验时严禁回退采用历史旧 PASSED；历史业务执行保护确保已入业务用例不被纳入续跑。 | 保留 result.error === NATIVE_DSH_TURN_FAILED 既有契约，诊断字段名不含 token 避免被脱敏规则误伤。 |
| DR-0048-03 | 已实现 | 实现纯 Node.js 自适应分片调度（无 page-facts.md 冷启动首批 5 条）、批后基于最新 active.task 覆盖率核验、可恢复轮次失败缩片重试、空闲超时与任务总时限取消解耦、单条跨用途连续 2 次超时止损及一键续跑未执行用例。 | 冷启动 41 条按 5/20/16、热启动按 20/20/1；单轮空闲超时可重试不中止整任务；总截止时间不随缩片延长；递增 batch_number 不覆盖 page-facts 归档；单条连续 2 次 TIMED_OUT 抛 NATIVE_DSH_CASE_TIMEOUT_LIMIT；一键续跑清空旧选区并按版本+哈希严格匹配，兼容补丁前历史失败任务。 | 仅限 DSH_GENERATION_SELF_TEST 续跑，严禁将 FROZEN_SCRIPT_RERUN 导向调用模型入口；不自动重跑已通过或已进入业务的用例。 |
| DR-0048-04 | 已实现 | 放宽创建任务前端超时至 60s 并通过既有 GET /native-dsh/requests/:requestId 幂等回执自动恢复，后端补充创建阶段耗时与 HTTP 中断日志；基于 0.2.0-native.20261214.3 构建离线增量更新包并完成升级与逐字节回退演练。 | 创建请求超时后按原 requestId 最多短轮询 3 次（FOUND 接管、STARTING 续等、NOT_FOUND 即停）；后端记录 create.phases 与 request.aborted；增量包仅含本次 2 新增+20 修改文件，基于实装 CRLF 原始字节计算 before_sha256，校验→升级→verify-portable→回退全部通过。 | 增量包禁止包含 runtime/ 或 node_modules/，不得带入工作区无关改动，重建覆盖固定路径。 |

只有状态为 已确认 且验收标准明确的 DR 才能成为正式测试 oracle。
