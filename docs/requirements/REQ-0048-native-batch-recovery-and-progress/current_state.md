<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0048 当前状态

- 需求标题：Native DSH 大批量恢复、进度展示修正与增量更新

## 元数据

- 需求状态：已实现，工程回归、正式 4322 真浏览器验收及双基线（20261214 / 20261214.3）增量更新包演练全部通过
- 治理分级：G2
- 当前版本：2
- 最后更新：2026-12-15

## 当前有效用户需求

| UN | 状态 | 内容 |
|---|---|---|
| UN-0048-01 | 已确认 | 消除 200 条失败任务误显示绿色通过的 UI 误导，补齐诊断日志与统一统计口径，增强 Native DSH 大批量冷启动分片、缩片重试、连续超时止损与一键续跑能力，修复创建超时幂等恢复，并基于上个版本构建离线增量更新包。 |

## 当前有效开发需求

| DR | 状态 | 内容 |
|---|---|---|
| DR-0048-01 | 已实现 | 分离测试进度弹窗与状态条的生命周期色彩和全部通过绿色门禁，增加客观覆盖概览、单任务异步核验回填与明确失败原因，跳转导航前自动关闭弹窗。 |
| DR-0048-02 | 已实现 | 补齐 DSH turn/end 真实原因枚举与安全错误码、执行器用途与测试发现/超时分类诊断日志，统一进度、控制台、测试记录与报告的统计口径与不回退规则。 |
| DR-0048-03 | 已实现 | 实现纯 Node.js 自适应分片调度（无 page-facts.md 冷启动首批 5 条）、批后基于最新 active.task 覆盖率核验、可恢复轮次失败缩片重试、空闲超时与任务总时限取消解耦、单条跨用途连续 2 次超时止损及一键续跑未执行用例。 |
| DR-0048-04 | 已实现 | 放宽创建任务前端超时至 60s 并通过既有 GET /native-dsh/requests/:requestId 幂等回执自动恢复，后端补充创建阶段耗时与 HTTP 中断日志；基于 0.2.0-native.20261214.3 构建离线增量更新包并完成升级与逐字节回退演练。 |

## 当前有效设计

| DD | DR | 状态 | 内容 |
|---|---|---|---|
| DD-0048-01 | DR-0048-01 / DR-0048-02 | 已实现 | 新增共享单一事实源 workbench/server/native-dsh/summary.mjs，并在 manager.mjs 并发合并键与 console.mjs 中接入 task_id 单任务范围过滤。 |
| DD-0048-02 | DR-0048-03 | 已实现 | 新增纯逻辑模块 workbench/server/native-dsh/batch-scheduler.mjs，并在 client.mjs 将 onTimeout 改为透传 code，仅总截止时间中止任务级 AbortController。 |
| DD-0048-03 | DR-0048-01 / DR-0048-03 | 已实现 | 弹窗维护生命周期级 verifiedCache（关闭即清、失败不缓存），在打开及运行转终态自动异步核验并注入每次轮询 paint；续跑入口保留 URL resume_task、先清空旧选区再严格按版本与 SHA-256 勾选。 |
| DD-0048-04 | DR-0048-04 | 已实现 | 在 incremental-upgrade.mjs 注册 native-batch-recovery-v1（+batch-fix.1，24 项精确白名单与 supportsNewEdits），并新增 package-batch-recovery-upgrade.py 按实装基线原始字节计算哈希打包。 |

## 当前有效任务

| TK | DR/DD | 状态 | 内容 |
|---|---|---|---|
| TK-0048-01 | DR-0048-02 / DR-0048-03 / DD-0048-01 / DD-0048-02 | 已完成 | 实现后端共享统计、诊断日志补齐、单测超时与连续 2 次熔断、自适应分片与缩片恢复调度、单任务控制台过滤与创建阶段诊断。 |
| TK-0048-02 | DR-0048-01 / DR-0048-03 / DR-0048-04 / DD-0048-01 / DD-0048-03 | 已完成 | 实现前端进度条与弹窗色彩门禁、异步核验回填、明确中文错误文案、一键续跑选区隔离及 60s 创建超时幂等回执恢复。 |
| TK-0048-03 | DR-0048-04 / DD-0048-04 | 已完成 | 实现 native-batch-recovery-v1 升级器白名单、打包脚本与说明文档，并基于提取校验后的真实 R3 基线完成增量包构建与升级/回退演练。 |

## 当前有效验证项

| VT | DR | 状态 | 内容 | 当前证据 |
|---|---|---|---|---|
| VT-0048-01 | DR-0048-01 / DR-0048-02 / DR-0048-03 | 单元测试通过 | 前后端联合自动化回归测试（18 个测试文件，覆盖分片恢复、熔断、诊断日志、统一统计、弹窗异步核验、续跑与幂等恢复、ui-switch-perf 零额外读盘防线）。 | 命令：node --test --test-concurrency=4 workbench/tests/native-dsh-batch-recovery.test.mjs workbench/tests/native-dsh-client.test.mjs workbench/tests/native-dsh-manager.test.mjs workbench/tests/native-dsh-executor.test.mjs workbench/tests/native-dsh-log-safety.test.mjs workbench/tests/native-dsh-console.test.mjs workbench/tests/native-task-report-classification.test.mjs workbench/tests/native-report.test.mjs workbench/tests/native-dsh-drafts.test.mjs workbench/tests/native-dsh-reruns.test.mjs workbench/tests/project-test-progress.test.mjs workbench/tests/test-history.test.mjs workbench/tests/native-console-view.test.mjs workbench/tests/native-dsh-ui-routes.test.mjs workbench/tests/error-messages.test.mjs workbench/tests/batch-view.test.mjs workbench/tests/ui-switch-perf.test.mjs workbench/tests/report.test.mjs；退出码：0；测试数量：302；失败数量：0；跳过数量：0；证据：workbench/qa/20261215-native-batch-recovery/regression.log |
| VT-0048-02 | DR-0048-01 / DR-0048-03 | 集成测试通过 | 唯一正式 4322 工作台（http://127.0.0.1:4322/workspace/）受控重启加载新源码后的只读真实浏览器验收（弹窗色彩、单任务 task_id= 200 异步回填、跳转关闭遮罩、历史失败任务一键续跑预选与横幅）。 | service-1b636aa8-fe55-45de-b8d4-474676f6f1df（409 源码文件，原配置与数据根指纹不变）；真浏览器验收 0 console error / 0 pageerror，完成 is-partial / is-unverified -> is-done 切换、console?view=summary&task_id= 200 回填、关闭弹窗跳转测试记录与历史失败任务 2/10 条续跑预选验证。 |
| VT-0048-03 | DR-0048-04 | 集成测试通过 | 离线增量更新包脚本单测与基于真实 R3 基线的构建、校验、升级、清单验证及逐字节回退演练。 | 命令：node --test workbench/tests/incremental-upgrade.test.mjs；退出码：0；测试数量：25；失败数量：0；跳过数量：0；证据：workbench/qa/20261215-native-batch-recovery/upgrade-tests.log |

## 人工待确认项

- [ ] 无未决阻塞项。

## 本轮禁止实现内容

- 严禁在未核验正式结果前显示绿色通过，严禁重跑已通过或已进入业务执行的用例，严禁在增量包中携带 runtime/ 或 node_modules/。
