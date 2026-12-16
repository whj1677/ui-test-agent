<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0050 当前状态

- 需求标题：取消整任务超时、按步骤序号导入与249自动增量更新

## 元数据

- 需求状态：已实现，待人工确认
- 治理分级：G3
- 当前版本：2
- 最后更新：2026-12-16

## 当前有效用户需求

| UN | 状态 | 内容 |
|---|---|---|
| UN-0050-01 | 已确认 | 取消原生 AI 测试 Agent 整任务总超时以跑完全部 200 条用例并治理长跑隐患；Excel/CSV 用例导入仅按顶层测试步骤序号识别与对齐并消除重复编号展示；客户端连接 249 时自动探测并弹出轻量增量更新提示条，升级重启后程序正常工作且脚本、用例、测试数据零丢失。 |

## 当前有效开发需求

| DR | 状态 | 内容 |
|---|---|---|
| DR-0050-01 | 已确认 | 移除 Native DSH Manager 与 Client 双层整任务总截止时间；新增 15 分钟有效进展看门狗、15 分钟独立审批等待上限与 3 次轮询瞬态重试；取消全局 MAX_TASK_RECOVERIES 硬限，单条耗尽隔离推进尾批并补精准系统级断连熔断与批前/批内 LOW_DISK、环境变更即时阻断。 |
| DR-0050-02 | 已确认 | 统一单条执行超时层级（Playwright 240s / globalTimeout 510s+B / 子进程 540s+B / node:http execute.mjs 750s+B & manual-channel 330s，录屏钳制 <= 3600s）；修复 native-dsh.js 轮询遇错清空 data 停刷并实现 4s->8s->15s 退避自动恢复；实现 session.json 内存读缓存、定向紧凑序列化及串行事件合并刷盘。 |
| DR-0050-03 | 已确认 | Excel/CSV 导入确立「显式 FINAL > 顶层步骤序号识别 > 5 场景对齐」三层优先级，屏蔽小数/日期/句首误伤，将 •/-/* 等符号行与无序号续行并入当前顶层步骤；前端展示层统一去重 1. 1. 并保留换行。 |
| DR-0050-04 | 已确认 | 服务端支持 POST /api/update/check?silent=1（带请求序保护，连不上 249 不污染状态，AVAILABLE/活跃态跳过）；前端离网重连 249（online/切回前台/30s 静默探测）自动弹出非阻塞更新条（「立即更新」走 isDirty() 校验与进度弹窗）；确保同底座走轻量 app-layer.zip 增量更新及三类用户资产零丢失与跨布局老数据保护。 |

## 当前有效设计

| DD | DR | 状态 | 内容 |
|---|---|---|---|
| DD-0050-01 | DR-0050-01 | 已确认 | 移除整任务绝对 deadline，改用「5 分钟静默 + 15 分钟有效进展 + 15 分钟审批」三层局部看门狗与「单条隔离 + 系统级断连熔断」调度器。 |
| DD-0050-02 | DR-0050-02 | 已确认 | 保持 native-dsh.js 完整数据契约不变，在 NativeDshManager 落内存读缓存 + 历史终态投影缓存 + 串行合并刷盘与定向 compact JSON；桥接 HTTP 统一使用 node:http。 |
| DD-0050-03 | DR-0050-03 | 已确认 | 在 excel.mjs 实施显式 FINAL 最高优先级 + 基准缩进顶层序号分组，在已白名单的 case-content-view.js 提供展示层去重函数 stripLeadingStepNumber。 |
| DD-0050-04 | DR-0050-04 | 已确认 | 复用 REQ-0049 分层增量更新器，补齐服务端 silent=1 探测、前端自动重连提示条及 native-entry.mjs 跨布局旧数据备份迁移护栏。 |

## 当前有效任务

| TK | DR/DD | 状态 | 内容 |
|---|---|---|---|
| TK-0050-01 | DR-0050-01 / DR-0050-02 / DD-0050-01 / DD-0050-02 | 已实现 | 实现取消整任务超时、有效进展/审批看门狗、单坏用例隔离与系统级熔断、单条超时对齐、前端轮询保快照与 session.json 缓存/紧凑合并写盘。 |
| TK-0050-02 | DR-0050-03 / DD-0050-03 | 已实现 | 实现 Excel/CSV 显式 FINAL 优先与顶层步骤序号识别对齐，及全渲染点 1. 1. 展示层去重与多行保留。 |
| TK-0050-03 | DR-0050-04 / DD-0050-04 | 已实现 | 实现服务端静默更新探测、前端连上 249 自动弹出轻量增量更新提示条及跨布局用户数据零丢失迁移保护。 |
| TK-0050-04 | DR-0050-01 / DR-0050-02 / DR-0050-03 / DR-0050-04 / DD-0050-01 / DD-0050-02 / DD-0050-03 / DD-0050-04 | 已实现 | 完成全量工程回归、release.ps1 -DryRun 轻量增量包底座哈希验证及唯一正式工作台 4322 实测验收。 |

## 当前有效验证项

| VT | DR | 状态 | 内容 | 当前证据 |
|---|---|---|---|---|
| VT-0050-01 | DR-0050-01 | 单元测试通过 | 验证无整任务总超时、坏用例二分隔离继续跑完尾批、有效进展与审批看门狗及系统级断连熔断。 | 命令：node --test workbench/tests/native-dsh-manager.test.mjs workbench/tests/native-dsh-batch-recovery.test.mjs workbench/tests/native-dsh-client.test.mjs workbench/tests/native-dsh-executor.test.mjs workbench/tests/native-dsh-ui-routes.test.mjs workbench/tests/native-dsh-drafts.test.mjs workbench/tests/native-dsh-console.test.mjs workbench/tests/native-dsh-reruns.test.mjs workbench/tests/native-dsh-registration-mode.test.mjs workbench/tests/manual-checks.test.mjs workbench/tests/atomic-json.test.mjs workbench/tests/error-messages.test.mjs workbench/tests/evidence-budget.test.mjs workbench/tests/case-selection-completion.test.mjs；退出码：0；测试数量：277；失败数量：0；跳过数量：0；证据：workbench/tests/native-dsh-batch-recovery.test.mjs |
| VT-0050-02 | DR-0050-02 | 单元测试通过 | 验证单条 240s/510s/540s/750s 超时层级、前端轮询失败保快照退避恢复及 session.json 紧凑化串行合并落盘与单次读盘缓存。 | 命令：node --test workbench/tests/ui-switch-perf.test.mjs；退出码：0；测试数量：9；失败数量：0；跳过数量：0；证据：workbench/tests/ui-switch-perf.test.mjs |
| VT-0050-03 | DR-0050-03 | 单元测试通过 | 验证 16 行带符号 Excel/CSV 解析为 6 步零误报、显式 FINAL 优先、缺项对齐、展示层去重 1. 1. 与导出回导一致。 | 命令：node --test workbench/tests/case-numbered-steps.test.mjs workbench/tests/online-update-ui.test.mjs workbench/tests/native-dsh-batch-recovery.test.mjs workbench/tests/evidence-budget.test.mjs workbench/tests/human-usability-regression.test.mjs workbench/tests/online-update.test.mjs workbench/tests/windows-installer.test.mjs；退出码：0；测试数量：92；失败数量：0；跳过数量：0；证据：workbench/tests/case-numbered-steps.test.mjs |
| VT-0050-04 | DR-0050-04 | 单元测试通过 | 验证 silent=1 探测不污染状态、断网重连 249 自动弹出更新条、轻量增量包同底座哈希及三类用户数据零丢失保护。 | 命令：.\release.ps1 -Version 0.2.0-native.20261216.2 -BuildNumber 2026121602 -DryRun && node --test workbench/tests/online-update.test.mjs workbench/tests/online-update-ui.test.mjs workbench/tests/windows-installer.test.mjs；退出码：0；测试数量：23；失败数量：0；跳过数量：0；证据：work/releases/934ba0e8/dist/app-layer.zip |
| VT-0050-05 | DR-0050-01 / DR-0050-02 / DR-0050-03 / DR-0050-04 | 集成测试通过 | 唯一正式工作台 4322 受控重载、npm run test:official 源码指纹校验与真浏览器 16 行合成 Excel 预览 6 步零待澄清及存量数据完整验收。 | 命令：powershell -NoProfile -ExecutionPolicy Bypass -File workbench/scripts/start-workbench.ps1 -Restart && npm run test:official；退出码：0；测试数量：4；失败数量：0；跳过数量：0；证据：workbench/scripts/verify-official-workbench.mjs |

## 人工待确认项

- [ ] 待用户确认是否使用 AGENT_RELEASE_TOKEN 正式发版至 http://192.168.1.249:8900（本地演练制品已就绪于 work/releases/934ba0e8/dist）。

## 本轮禁止实现内容

- 不得新增第三方运行依赖破坏 runtime_hash 导致增量更新退化为全量包。
- 不得修改 step.action / step.expected 存储原文破坏 content_sha256 与旧导出工作簿校验。
- 不得另起影子工作台替代唯一正式工作台 4322；不得自动 commit/push/发布到生产 249。
