<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0048 验证

## Schema

- schema: ai-engineering-context/req-package-v1

## 验证项

| VT | DR | 确认状态 | 执行状态 | 验证项 | 证据标准 | 当前证据 | 命令 | 退出码 | 测试数量 | 失败数量 | 跳过数量 | 证据路径 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| VT-0048-01 | DR-0048-01 / DR-0048-02 / DR-0048-03 | 已确认 | 单元测试通过 | 前后端联合自动化回归测试（18 个测试文件，覆盖分片恢复、熔断、诊断日志、统一统计、弹窗异步核验、续跑与幂等恢复、ui-switch-perf 零额外读盘防线）。 | 真实 node --test 输出、退出码 0、失败与跳过为 0。 | 命令：node --test --test-concurrency=4 workbench/tests/native-dsh-batch-recovery.test.mjs workbench/tests/native-dsh-client.test.mjs workbench/tests/native-dsh-manager.test.mjs workbench/tests/native-dsh-executor.test.mjs workbench/tests/native-dsh-log-safety.test.mjs workbench/tests/native-dsh-console.test.mjs workbench/tests/native-task-report-classification.test.mjs workbench/tests/native-report.test.mjs workbench/tests/native-dsh-drafts.test.mjs workbench/tests/native-dsh-reruns.test.mjs workbench/tests/project-test-progress.test.mjs workbench/tests/test-history.test.mjs workbench/tests/native-console-view.test.mjs workbench/tests/native-dsh-ui-routes.test.mjs workbench/tests/error-messages.test.mjs workbench/tests/batch-view.test.mjs workbench/tests/ui-switch-perf.test.mjs workbench/tests/report.test.mjs；退出码：0；测试数量：302；失败数量：0；跳过数量：0；证据：workbench/qa/20261215-native-batch-recovery/regression.log | node --test --test-concurrency=4 workbench/tests/native-dsh-batch-recovery.test.mjs workbench/tests/native-dsh-client.test.mjs workbench/tests/native-dsh-manager.test.mjs workbench/tests/native-dsh-executor.test.mjs workbench/tests/native-dsh-log-safety.test.mjs workbench/tests/native-dsh-console.test.mjs workbench/tests/native-task-report-classification.test.mjs workbench/tests/native-report.test.mjs workbench/tests/native-dsh-drafts.test.mjs workbench/tests/native-dsh-reruns.test.mjs workbench/tests/project-test-progress.test.mjs workbench/tests/test-history.test.mjs workbench/tests/native-console-view.test.mjs workbench/tests/native-dsh-ui-routes.test.mjs workbench/tests/error-messages.test.mjs workbench/tests/batch-view.test.mjs workbench/tests/ui-switch-perf.test.mjs workbench/tests/report.test.mjs | 0 | 302 | 0 | 0 | workbench/qa/20261215-native-batch-recovery/regression.log |
| VT-0048-02 | DR-0048-01 / DR-0048-03 | 已确认 | 集成测试通过 | 唯一正式 4322 工作台（http://127.0.0.1:4322/workspace/）受控重启加载新源码后的只读真实浏览器验收（弹窗色彩、单任务 task_id= 200 异步回填、跳转关闭遮罩、历史失败任务一键续跑预选与横幅）。 | 新服务实例指纹与原配置/数据指纹一致，真浏览器 0 控制台报错、0 接口报错与实际截图。 | service-1b636aa8-fe55-45de-b8d4-474676f6f1df（409 源码文件，原配置与数据根指纹不变）；真浏览器验收 0 console error / 0 pageerror，完成 is-partial / is-unverified -> is-done 切换、console?view=summary&task_id= 200 回填、关闭弹窗跳转测试记录与历史失败任务 2/10 条续跑预选验证。 | - | - | - | - | - | - |
| VT-0048-03 | DR-0048-04 | 已确认 | 集成测试通过 | 离线增量更新包脚本单测与基于真实 R3 基线的构建、校验、升级、清单验证及逐字节回退演练。 | incremental-upgrade.test.mjs 全通过，且真实 R3 基线克隆副本完成升级→verify-portable→回退核验。 | 命令：node --test workbench/tests/incremental-upgrade.test.mjs；退出码：0；测试数量：25；失败数量：0；跳过数量：0；证据：workbench/qa/20261215-native-batch-recovery/upgrade-tests.log | node --test workbench/tests/incremental-upgrade.test.mjs | 0 | 25 | 0 | 0 | workbench/qa/20261215-native-batch-recovery/upgrade-tests.log |

## 本轮命令与环境

- 工作目录：d:\01_项目\ui-test-agent
- 命令：node --test --test-concurrency=4 workbench/tests/native-dsh-batch-recovery.test.mjs ... (18 files, 302 passed)
- 命令：node --test workbench/tests/incremental-upgrade.test.mjs (25 passed)
- 命令：pwsh -File workbench/scripts/start-workbench.ps1 -Restart
- 环境：Windows x64，Node.js v22.19.0，唯一正式入口 http://127.0.0.1:4322/workspace/。

## 结论

- 302+1 项前后端回归与 25 项增量升级器回归全部通过（0 失败 0 跳过）；正式 4322 工作台只读真浏览器验收通过；已基于验证后的 0.2.0-native.20261214（54,644 文件）与 0.2.0-native.20261214.3（57,421 文件）双基线构建离线增量包 artifacts/UITestAgent-Patch-NativeBatchRecovery.zip（212,094 B，SHA-256 c03103c06d699e8df4d71b43db5b9442aa419573b13cd7ec3dc3a0cedb31ed1f），并在两条基线上均完成预检、升级、清单校验、模块导入冒烟、幂等复跑与逐字节回退演练（见 workbench/qa/20261215-native-batch-recovery/patch-rehearsal-dual.log）。
