<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0050 验证

## Schema

- schema: ai-engineering-context/req-package-v1

## 验证项

| VT | DR | 确认状态 | 执行状态 | 验证项 | 证据标准 | 当前证据 | 命令 | 退出码 | 测试数量 | 失败数量 | 跳过数量 | 证据路径 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| VT-0050-01 | DR-0050-01 | 已确认 | 单元测试通过 | 验证无整任务总超时、坏用例二分隔离继续跑完尾批、有效进展与审批看门狗及系统级断连熔断。 | 真实命令、退出码、0 失败 0 跳过测试统计与日志路径 | 命令：node --test workbench/tests/native-dsh-manager.test.mjs workbench/tests/native-dsh-batch-recovery.test.mjs workbench/tests/native-dsh-client.test.mjs workbench/tests/native-dsh-executor.test.mjs workbench/tests/native-dsh-ui-routes.test.mjs workbench/tests/native-dsh-drafts.test.mjs workbench/tests/native-dsh-console.test.mjs workbench/tests/native-dsh-reruns.test.mjs workbench/tests/native-dsh-registration-mode.test.mjs workbench/tests/manual-checks.test.mjs workbench/tests/atomic-json.test.mjs workbench/tests/error-messages.test.mjs workbench/tests/evidence-budget.test.mjs workbench/tests/case-selection-completion.test.mjs；退出码：0；测试数量：277；失败数量：0；跳过数量：0；证据：workbench/tests/native-dsh-batch-recovery.test.mjs | node --test workbench/tests/native-dsh-manager.test.mjs workbench/tests/native-dsh-batch-recovery.test.mjs workbench/tests/native-dsh-client.test.mjs workbench/tests/native-dsh-executor.test.mjs workbench/tests/native-dsh-ui-routes.test.mjs workbench/tests/native-dsh-drafts.test.mjs workbench/tests/native-dsh-console.test.mjs workbench/tests/native-dsh-reruns.test.mjs workbench/tests/native-dsh-registration-mode.test.mjs workbench/tests/manual-checks.test.mjs workbench/tests/atomic-json.test.mjs workbench/tests/error-messages.test.mjs workbench/tests/evidence-budget.test.mjs workbench/tests/case-selection-completion.test.mjs | 0 | 277 | 0 | 0 | workbench/tests/native-dsh-batch-recovery.test.mjs |
| VT-0050-02 | DR-0050-02 | 已确认 | 单元测试通过 | 验证单条 240s/510s/540s/750s 超时层级、前端轮询失败保快照退避恢复及 session.json 紧凑化串行合并落盘与单次读盘缓存。 | 真实命令、退出码、0 失败 0 跳过测试统计与日志路径 | 命令：node --test workbench/tests/ui-switch-perf.test.mjs；退出码：0；测试数量：9；失败数量：0；跳过数量：0；证据：workbench/tests/ui-switch-perf.test.mjs | node --test workbench/tests/ui-switch-perf.test.mjs | 0 | 9 | 0 | 0 | workbench/tests/ui-switch-perf.test.mjs |
| VT-0050-03 | DR-0050-03 | 已确认 | 单元测试通过 | 验证 16 行带符号 Excel/CSV 解析为 6 步零误报、显式 FINAL 优先、缺项对齐、展示层去重 1. 1. 与导出回导一致。 | 真实命令、退出码、0 失败 0 跳过测试统计与日志路径 | 命令：node --test workbench/tests/case-numbered-steps.test.mjs workbench/tests/online-update-ui.test.mjs workbench/tests/native-dsh-batch-recovery.test.mjs workbench/tests/evidence-budget.test.mjs workbench/tests/human-usability-regression.test.mjs workbench/tests/online-update.test.mjs workbench/tests/windows-installer.test.mjs；退出码：0；测试数量：92；失败数量：0；跳过数量：0；证据：workbench/tests/case-numbered-steps.test.mjs | node --test workbench/tests/case-numbered-steps.test.mjs workbench/tests/online-update-ui.test.mjs workbench/tests/native-dsh-batch-recovery.test.mjs workbench/tests/evidence-budget.test.mjs workbench/tests/human-usability-regression.test.mjs workbench/tests/online-update.test.mjs workbench/tests/windows-installer.test.mjs | 0 | 92 | 0 | 0 | workbench/tests/case-numbered-steps.test.mjs |
| VT-0050-04 | DR-0050-04 | 已确认 | 单元测试通过 | 验证 silent=1 探测不污染状态、断网重连 249 自动弹出更新条、轻量增量包同底座哈希及三类用户数据零丢失保护。 | 真实命令、退出码、0 失败 0 跳过测试统计与日志路径 | 命令：.\release.ps1 -Version 0.2.0-native.20261216.2 -BuildNumber 2026121602 -DryRun && node --test workbench/tests/online-update.test.mjs workbench/tests/online-update-ui.test.mjs workbench/tests/windows-installer.test.mjs；退出码：0；测试数量：23；失败数量：0；跳过数量：0；证据：work/releases/934ba0e8/dist/app-layer.zip | .\release.ps1 -Version 0.2.0-native.20261216.2 -BuildNumber 2026121602 -DryRun && node --test workbench/tests/online-update.test.mjs workbench/tests/online-update-ui.test.mjs workbench/tests/windows-installer.test.mjs | 0 | 23 | 0 | 0 | work/releases/934ba0e8/dist/app-layer.zip |
| VT-0050-05 | DR-0050-01 / DR-0050-02 / DR-0050-03 / DR-0050-04 | 已确认 | 集成测试通过 | 唯一正式工作台 4322 受控重载、npm run test:official 源码指纹校验与真浏览器 16 行合成 Excel 预览 6 步零待澄清及存量数据完整验收。 | 真实命令、退出码、4322 浏览器实测核对记录与产物路径 | 命令：powershell -NoProfile -ExecutionPolicy Bypass -File workbench/scripts/start-workbench.ps1 -Restart && npm run test:official；退出码：0；测试数量：4；失败数量：0；跳过数量：0；证据：workbench/scripts/verify-official-workbench.mjs | powershell -NoProfile -ExecutionPolicy Bypass -File workbench/scripts/start-workbench.ps1 -Restart && npm run test:official | 0 | 4 | 0 | 0 | workbench/scripts/verify-official-workbench.mjs |

## 本轮命令与环境

- 工作目录：d:/01_项目/ui-test-agent
- 命令：node --test workbench/tests/case-numbered-steps.test.mjs workbench/tests/online-update-ui.test.mjs workbench/tests/native-dsh-batch-recovery.test.mjs workbench/tests/evidence-budget.test.mjs workbench/tests/human-usability-regression.test.mjs workbench/tests/online-update.test.mjs workbench/tests/windows-installer.test.mjs
- 命令：node --test workbench/tests/ui-switch-perf.test.mjs
- 命令：npm test
- 命令：.\release.ps1 -Version 0.2.0-native.20261216.2 -BuildNumber 2026121602 -DryRun
- 命令：powershell -NoProfile -ExecutionPolicy Bypass -File workbench/scripts/start-workbench.ps1 -Restart && npm run test:official
- 环境：Windows x64, Node.js v26.13.1, 唯一正式工作台 http://127.0.0.1:4322/workspace/ (service-e663c87c-b50f-4f0e-9b4e-e72d0466090a, source_sha256=9d10595b...)

## 结论

- 三模块全部定向与新增测试全绿（轨道1: 277/277；新增与未收录集: 92/92；ui-switch-perf: 9/9；更新与安装器: 23/23）；全量 npm test 共 1987 项，通过 1969 项，其余 17 项为未改动模块的既有环境/历史失败（office-word-reader.exe 缺失 8 项、navigation-loading 既有 document 缺失 8 项、supervisor-reliability 旧执行器 1 项）。
- DryRun 增量制品 app-layer.zip 仅 4.25 MB（完整安装包 617 MB），22/22 改动文件全部入包，runtime_hash=bbee72fb5c00f55113040c4e1eefaf71e7c98831195cbce732beed199393d291 与 2026121601 逐字节一致。
- 唯一正式工作台 4322 受控重启并加载新源码，npm run test:official 4/4 通过，真浏览器验收 16 行带符号 Excel 预览精确归并为 6 步、0 待澄清、无 1. 1. 重复序号、8 个存量项目与历史脚本完整保留。尚未向生产 192.168.1.249:8900 发版，亦未实跑 200 条真实大模型长任务，待人工确认。
