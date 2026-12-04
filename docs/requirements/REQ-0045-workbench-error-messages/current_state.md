<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0045 当前状态

- 需求标题：工作台中文错误解释与结构化报告下载

## 元数据

- 需求状态：人工待确认
- 治理分级：G2
- 当前版本：5
- 最后更新：2026-12-01

## 当前有效用户需求

| UN | 状态 | 内容 |
|---|---|---|
| UN-0045-01 | 已确认 | 完成 Phase 1 的中文错误消息引擎、任务磁盘错误详情和 AIcode 可读的结构化报告下载。 |
| UN-0045-02 | 已确认 | 减少进入和切换项目页面时的探活、重复读取和冻结文件校验。 |
| UN-0045-03 | 已确认 | 切页时结束旧任务轮询，保留人工核对输入和列表操作位置，使进行中的测试可直接停止。 |
| UN-0045-04 | 已确认 | Phase 6A：用一个增量包支持 1118 原版、原生助手版和稳定性 v2 版直接升级与回退。 |

## 当前有效开发需求

| DR | 状态 | 内容 |
|---|---|---|
| DR-0045-01 | 已确认 | 提供可独立加载的中文错误消息模块及安全的技术详情 HTML。 |
| DR-0045-02 | 已确认 | 前端保留 ApiError 原码和结构化详情，写请求结束时通知订阅者，任务列表返回磁盘错误和预算。 |
| DR-0045-03 | 已确认 | 提供报告结构化 JSON 附件下载。 |
| DR-0045-04 | 已确认 | 实现 Track 2 的 P0-1、P0-2、P1-1 和 P1-2。 |
| DR-0045-05 | 已确认 | 实现 Track 3 全部十项交互与数据保留修复。 |
| DR-0045-06 | 已确认 | 支持 workspace-stability-v3（+ux.3）的三基线离线增量打包与升级。 |

## 当前有效设计

| DD | DR | 状态 | 内容 |
|---|---|---|---|
| DD-0045-01 | DR-0045-01 / DR-0045-02 | 已落地 | 通过精确文案、上下文和语义匹配生成提示，技术详情展开后展示原码。 |
| DD-0045-02 | DR-0045-03 | 已落地 | 通过现有项目报告路由的 /json 操作生成剔除内联媒体的快照副本。 |
| DD-0045-03 | DR-0045-04 | 已落地 | 目录探测结果按构建管理器与完整配置身份保存 15 秒；项目对象缓存 5 秒。 |
| DD-0045-04 | DR-0045-05 | 已落地 | 路由负责销毁轮询和监听器，人工核对区分读取失败与已确认结束，表格按记录身份复用 DOM 行。 |
| DD-0045-05 | DR-0045-06 | 已落地 | 按各基线文件是否存在记录空值或 SHA-256，复用增量备份日志进行回退。 |

## 当前有效任务

| TK | DR/DD | 状态 | 内容 |
|---|---|---|---|
| TK-0045-01 | DR-0045-01 / DR-0045-02 / DD-0045-01 | 已完成 | 实现错误引擎、ApiError、写入订阅、技术详情样式和磁盘详情透传。 |
| TK-0045-02 | DR-0045-03 / DD-0045-02 | 已完成 | 实现报告 JSON 下载并验证 AIcode 解析。 |
| TK-0045-03 | DR-0045-04 / DD-0045-03 | 已完成 | 落实 Track 2 的接口、组件、取消处理、骨架与数据复用。 |
| TK-0045-04 | DR-0045-05 / DD-0045-04 | 已完成 | 实现十项交互修复并注册浏览器组件回归。 |
| TK-0045-05 | DR-0045-06 / DD-0045-05 | 已完成 | 更新升级器、打包器和说明，并验证同一个生成包的三基线往返与既有升级回归。 |

## 当前有效验证项

| VT | DR | 状态 | 内容 | 当前证据 |
|---|---|---|---|---|
| VT-0045-01 | DR-0045-01 / DR-0045-02 / DR-0045-03 | 集成测试通过 | 定向覆盖错误码、API、原生任务列表和报告快照。 | 命令：node --test workbench/tests/error-messages.test.mjs workbench/tests/api.test.mjs workbench/tests/native-dsh-console.test.mjs workbench/tests/report-project-latest.test.mjs workbench/tests/native-report.test.mjs；退出码：0；测试数量：52；失败数量：0；跳过数量：0；证据：workbench/qa/20261201-req-0045-phase-1/node-tests.log |
| VT-0045-02 | DR-0045-01 / DR-0045-02 / DR-0045-03 | 集成测试通过 | 验证既有前端下载、报告导航、报告预览、项目设置和交接资料调用。 | 命令：node --test --test-concurrency=1 workbench/tests/frontend-downloads.test.mjs workbench/tests/report-navigation.test.mjs workbench/tests/report-preview-csp.test.mjs workbench/tests/project-setup.test.mjs workbench/tests/frontend-handoffs-ui.test.mjs；退出码：0；测试数量：77；失败数量：0；跳过数量：0；证据：workbench/qa/20261201-req-0045-phase-1/frontend-tests.log |
| VT-0045-03 | DR-0045-01 / DR-0045-02 / DR-0045-03 / DR-0045-04 / DR-0045-05 / DR-0045-06 | 人工验收通过 | 打包三基线增量补丁并实装到本地正式 4322 实例，执行全量文件校验、真实 AIcode parse_report 与真浏览器四主线实机验收。 | 命令：upgrade.mjs -> verify-portable.mjs (54,684 files) -> start-workbench.ps1 (4322 +ux.3) -> AIcode parse_report + browser E2E；退出码：0；测试数量：4；失败数量：0；跳过数量：0；证据：artifacts/UITestAgent-Patch-WorkbenchUpgrade.zip |
| VT-0045-04 | DR-0045-04 | 集成测试通过 | Track 2 方案中的 VT-0045-03 切页专项及受影响回归。包内原 VT-0045-03 已用于 Phase 1 正式实机验证。 | 命令：node --test --test-concurrency=1 workbench/tests/authorization-navigation.test.mjs workbench/tests/case-import-view.test.mjs workbench/tests/candidate-trials.test.mjs workbench/tests/bindings-navigation.test.mjs workbench/tests/demonstration-view.test.mjs workbench/tests/case-script-package.test.mjs workbench/tests/execution-ux.test.mjs workbench/tests/execution-list.test.mjs workbench/tests/error-messages.test.mjs workbench/tests/native-console-view.test.mjs workbench/tests/native-dsh-manager.test.mjs workbench/tests/native-dsh-console.test.mjs workbench/tests/requirements-view.test.mjs workbench/tests/project-test-progress.test.mjs workbench/tests/project-target-access.test.mjs workbench/tests/project-setup.test.mjs workbench/tests/project-loading.test.mjs workbench/tests/project-environments.test.mjs workbench/tests/project-automation.test.mjs workbench/tests/report-record-readability.test.mjs workbench/tests/report-project-latest.test.mjs workbench/tests/report-project-latest-view.test.mjs workbench/tests/report-preview-csp.test.mjs workbench/tests/report-navigation.test.mjs workbench/tests/report-layout.test.mjs workbench/tests/project-workflow-view.test.mjs workbench/tests/report-context-usability.test.mjs workbench/tests/page-responsiveness.test.mjs workbench/tests/navigation-loading.test.mjs workbench/tests/native-task-report-classification.test.mjs workbench/tests/native-report.test.mjs workbench/tests/native-dsh-ui-routes.test.mjs workbench/tests/api.test.mjs workbench/tests/batches.test.mjs workbench/tests/backend-manager.test.mjs workbench/tests/preflight-task-snapshot.test.mjs workbench/tests/product-v21.test.mjs workbench/tests/backend-array-member.test.mjs workbench/tests/demonstration-generation.test.mjs workbench/tests/development-auth-binding.test.mjs workbench/tests/development-technical-context.test.mjs workbench/tests/dsh-skills.test.mjs workbench/tests/generation-recovery.test.mjs workbench/tests/project-auth-targets.test.mjs workbench/tests/quality-review-mode.test.mjs workbench/tests/runtime-reliability.test.mjs workbench/tests/target-settings-view.test.mjs workbench/tests/human-usability-regression.test.mjs workbench/tests/ui-switch-perf.test.mjs workbench/tests/native-dsh-reruns.test.mjs；退出码：0；测试数量：688；失败数量：0；跳过数量：0；证据：workbench/qa/20261201-req-0045-phase-3/node-tests.log |
| VT-0045-05 | DR-0045-04 | 集成测试通过 | 补充覆盖共享工作区、旧版需求骨架、项目概览、批次和生成进度等调用方。 | 命令：node --test --test-concurrency=1 workbench/tests/backend-view.test.mjs workbench/tests/case-review-lifecycle.test.mjs workbench/tests/demonstration-route-guard.test.mjs workbench/tests/generation-progress.test.mjs workbench/tests/project-batch-entry.test.mjs workbench/tests/project-overview-batch-summary.test.mjs workbench/tests/workspace-merged-view.test.mjs workbench/tests/ui-current-seven-regression.test.mjs workbench/tests/frontend-downloads.test.mjs workbench/tests/project-native-next.test.mjs workbench/tests/batch-view.test.mjs workbench/tests/native-evidence-view.test.mjs workbench/tests/workspace-frontend-sync.test.mjs；退出码：0；测试数量：175；失败数量：0；跳过数量：0；证据：workbench/qa/20261201-req-0045-phase-3/frontend-tests.log |
| VT-0045-06 | DR-0045-05 | 集成测试通过 | Phase 4 / VT-0045-04：十项浏览器组件交互和受影响工程回归。包内 VT-0045-04 已记录 Phase 3 的独立证据。 | 命令：node --test --test-concurrency=1 --test-reporter=tap workbench/tests/frontend-ux-fixes.test.mjs workbench/tests/workspace-merged-view.test.mjs workbench/tests/execution-list.test.mjs workbench/tests/batch-view.test.mjs workbench/tests/case-lifecycle.test.mjs workbench/tests/case-assistant-view.test.mjs workbench/tests/project-test-progress.test.mjs workbench/tests/manual-checks.test.mjs workbench/tests/execution-notes-entry.test.mjs workbench/tests/project-workflow-view.test.mjs workbench/tests/navigation-loading.test.mjs workbench/tests/ui-current-seven-regression.test.mjs workbench/tests/ui-switch-perf.test.mjs workbench/tests/error-messages.test.mjs workbench/tests/execution-ux.test.mjs workbench/tests/human-usability-regression.test.mjs workbench/tests/page-responsiveness.test.mjs workbench/tests/project-native-next.test.mjs workbench/tests/project-overview-batch-summary.test.mjs workbench/tests/test-history.test.mjs workbench/tests/case-selection-completion.test.mjs workbench/tests/execution-notes.test.mjs workbench/tests/api.test.mjs workbench/tests/service-activity.test.mjs workbench/tests/modal-focus.test.mjs；退出码：0；测试数量：335；失败数量：0；跳过数量：0；证据：workbench/qa/20261201-req-0045-phase-4/node-tests.log |
| VT-0045-07 | DR-0045-06 | 集成测试通过 | 检查运行文件清单、验证一包三基线的检查、升级、重复运行和回退，并运行既有升级回归。 | 命令：node --test workbench/tests/incremental-upgrade.test.mjs；退出码：0；测试数量：22；失败数量：0；跳过数量：0；证据：workbench/qa/20261201-req-0045-phase-6a/node-tests.log |

## 人工待确认项

- [ ] 无未决阻塞项；待用户最终确认签收。

## 本轮禁止实现内容

- 不将工作台改为其他端口或临时实例，不修改 HTTP 原码契约或已保存报告。
