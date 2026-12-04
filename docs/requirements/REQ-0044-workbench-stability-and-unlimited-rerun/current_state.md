<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0044 当前状态

- 需求标题：工作台本机选档修复、不限条数复跑与全量稳定性治理

## 元数据

- 需求状态：六阶段已通过工程测试与正式 4322 验收。双基线累计升级器和打包脚本已实现并通过工程验证，待用户确认。
- 治理分级：G2
- 当前版本：3
- 最后更新：2026-12-01

## 当前有效用户需求

| UN | 状态 | 内容 |
|---|---|---|
| UN-0044-01 | 已确认 | 根治本机 Word/Excel 选档窗口被遮挡与超时误报，消除已有脚本复跑全链路卡死并放开 20 条上限至按项目全量可复跑脚本，同时一并收口全量扫描发现的 6 项 P1 与 4 项 P2 稳定性/性能缺陷。 |
| UN-0044-02 | 已确认 | 以同一个 workspace-stability-v2 离线累计包升级 1118 原版或已安装 +native-ca.1 的工作台，覆盖 REQ-0042、REQ-0043 和 REQ-0044。 |

## 当前有效开发需求

| DR | 状态 | 内容 |
|---|---|---|
| DR-0044-01 | 已实现 | 修复本机 Word/Excel 选档窗口置顶与三段独立超时：local-python-reader.cs 保持 TopMost=true（点浏览前后临时切换）并重编 .exe/.build.json；local-python-reader.mjs 改字节游标读完整 trace、拆 5 分钟选档 / 30 秒读取 / 3 秒取消超时，经 lease.reaping 移交后台收割推进工作区终态并覆盖 Excel 导入入口；同步修 C1 拖入 waiting 必结算与助手 >20 来源前置提示。 |
| DR-0044-02 | 已实现 | 建设预编译 Windows Job Supervisor（owned-process.exe，run/mutex 双模式）并根治停止、回执、轮询与关停竞态：修 process-control.mjs 并行停止计时与崩溃恢复；NativeDshManager.stop 先 abort 再写盘；修两处 /batches/:id/cancel 为 /stop 与 4 处页面轮询退避清理；修冻结复跑与普通批次启动失败锁死及只读回执对账（预览改 preview_request_id）；修终态原子写盘、service-shutdown 原生排空与 C4 批次取消零新启动。 |
| DR-0044-03 | 已实现 | 确立 businessVerdictSettled 边界并落地可取消回放子进程与磁盘预算：先完成快照/账号/人工断言业务判定再跑可选 step-replay-worker.mjs（修复 recorder.stop 监听器死锁、120s 预估跳过、150s 总期限、64 MiB 停录）；ContinuousRecording/window-recorder 内置 192 MiB 自停；父进程起跑前查 1 GiB+256 MiB、运行中每 1 秒查单条总增量 256 MiB 与 1 GiB 卷余量；历史资产 executor 补父期限与 10 秒 FINALIZING。 |
| DR-0044-04 | 已实现 | 放开已有冻结脚本复跑 20 条上限至按项目全量单父任务串行执行：路由放宽至 8 MiB（原生生成 256 KiB）并支持 scope:'project'；重构 reruns.mjs 去掉全量 manager.console 重扫并按 (projectId, environmentId, accountId) 去重预检 + 8 路并发哈希；落地零读盘内存进度接口 GET /native-dsh/tasks/:id?view=progress（保留 manual_checks 与终态回退）并将前端轮询切换至轻量接口，优化 projectResults 为 O(N)。 |
| DR-0044-05 | 已实现 | 收口剩余 4 项 P1（C2/C3/C5/C6）与全部 4 项 P2（D1–D4）：C2 手动回滚先落 ROLLING_BACK 且坚持两阶段零写入预检；C3 抽出 service-activity.mjs 统一忙闲判定；C5 DSH 轮询加 5 分钟无进度超时（豁免审批/受控执行/人工检查）+ 总期限 + 独立 15s 取消超时；C6 host-lock.mjs 接入 owned-process.exe mutex（处理 AbandonedMutexException）；D1 Range 流式校验 + racy-clean 缓存；D2 终态刷新顶栏（不覆写复跑卡）+ 单遍分组；D3 下载通知 500ms 超时且弹窗时跳过；D4 completions Map 容量淘汰 64。 |
| DR-0044-06 | 已实现 | 支持重复传入 --baseline 生成工作台累计补丁，在两个受支持基线上安装或替换 76 个运行文件，并恢复原安装的文件与清单。 |

## 当前有效设计

| DD | DR | 状态 | 内容 |
|---|---|---|---|
| DD-0044-01 | DR-0044-01 | 已确认 | 选档窗常驻 TopMost（点浏览临时关闭）+ 字节游标 Trace + lease.reaping 显式移交后台收割协程 |
| DD-0044-02 | DR-0044-02 / DR-0044-05 | 已确认 | 预编译单一 C# Helper（owned-process.exe，run/mutex 双模式）+ Win32 Stop Event + --meta 旁路文件 |
| DD-0044-03 | DR-0044-03 | 已确认 | businessVerdictSettled 边界 + step-replay-worker 独立子进程 + 生产者内自检叠加父进程 1 秒磁盘与目录总量熔断 |
| DD-0044-04 | DR-0044-04 | 已确认 | 固定 8 MiB + scope:'project' + 预检去重 + 保留 summary 校验并将高频轮询迁移至内存 ?view=progress |
| DD-0044-05 | DR-0044-05 | 已确认 | C2 两阶段 ROLLING_BACK 预检 + D1 racy-clean 缓存 + D3 500ms 弹窗跳过通知 + D4 64 容量淘汰 |
| DD-0044-06 | DR-0044-06 | 已确认 | 每个文件只打包一份目标字节，变体以旧 SHA-256 或空值匹配基线，复用原有事务日志与回滚。 |

## 当前有效任务

| TK | DR/DD | 状态 | 内容 |
|---|---|---|---|
| TK-0044-01 | DR-0044-01 / DR-0044-02 / DD-0044-01 / DD-0044-02 | 已实现 | 实现并编译 owned-process.exe，完成 Track A（local-python-reader.cs 置顶重编、三段超时、字节游标 trace、lease.reaping 移交覆盖 Excel 导入）与 C1 拖入等待修复及助手 >20 来源提示。 |
| TK-0044-02 | DR-0044-02 / DD-0044-02 | 已实现 | 落地 Track B 核心停止、回执对账与轮询修复（process-control 接入 owned-process、NativeDshManager 先 abort 后写盘、修复两处 /cancel URL 与 4 处轮询退避、启动失败解锁与只读回执接口、终态原子落盘、关停排空与 C4 批次取消零启动）。 |
| TK-0044-03 | DR-0044-03 / DD-0044-03 | 已实现 | 落地业务结论与可选回放解耦（businessVerdictSettled、step-replay-worker.mjs、recorder.stop 死锁修复、evidence-budget.mjs 生产者自检与父进程磁盘/总量熔断、历史资产父期限与 10s FINALIZING）。 |
| TK-0044-04 | DR-0044-04 / DD-0044-04 | 已实现 | 放开冻结复跑 20 条上限（8 MiB + scope:'project' + 256 KiB 原生生成），消除 reruns.mjs 全项目重扫并实现预检去重、8 路并发哈希、内存 ?view=progress 与 O(N) projectResults。 |
| TK-0044-05 | DR-0044-05 / DD-0044-05 | 已实现 | 完成剩余 P1（C2/C3/C5/C6）与全部 P2（D1–D4）修复，跑通全量单元/集成测试并在唯一正式 4322 工作台完成 0 模型调用实机与真浏览器端到端验收。 |
| TK-0044-06 | DR-0044-06 / DD-0044-06 | 已实现 | 扩展离线升级器和打包脚本，更新升级说明，补齐二进制、双基线和篡改回归测试。 |

## 当前有效验证项

| VT | DR | 状态 | 内容 | 当前证据 |
|---|---|---|---|---|
| VT-0044-01 | DR-0044-01 | 通过 | Track A + C1 单元测试（选档 5 分钟与读取 30 秒超时分离、>100 行 trace 不丢 SELECTION_COMPLETE、3 秒 STOP_UNCONFIRMED 后台收割更新 workspace 终态并拦截 Excel 导入与需求页、拖入刷新失败仍结算 waiting、助手 >20 来源提示）。 | 命令：node --test workbench/tests/owned-process.test.mjs workbench/tests/local-python-reader.test.mjs workbench/tests/requirements-local-python.test.mjs workbench/tests/requirements-local-reads.test.mjs workbench/tests/workspace-frontend-sync.test.mjs workbench/tests/case-upload-snapshot.test.mjs workbench/tests/case-assistant-view.test.mjs；退出码：0；测试数量：93；失败数量：0；跳过数量：0；证据：docs/requirements/REQ-0044-workbench-stability-and-unlimited-rerun/VT-0044-01.txt |
| VT-0044-02 | DR-0044-02 / DR-0044-03 | 通过 | Windows 进程树托管、停止确认、回放子进程与磁盘预算测试（owned-process.exe 透传 stdio 与退出码/清零孤儿/Stop Event、step-replay recorder.stop 修复与 120s 跳过、回放超时取消保业务结论、>=1.75s 与 3s 章节既有测试、64/192/256 MiB 与 1 GiB 故障注入、历史资产父期限与 10s FINALIZING）。 | Phase 2 扩展回归 348/348（见 TK-0044-02-tests.txt）+ 定向复验 71/71；Phase 3（evidence-budget / step-replay-browser.integration / native-dsh-evidence / native-dsh-executor / native-dsh-reruns / window-recorder / executor / candidate-trials / batches）129/129，全部退出码 0、0 失败、0 跳过。 |
| VT-0044-03 | DR-0044-02 / DR-0044-04 | 通过 | 不限条数复跑、回执对账、停止 URL 与 C4 测试（1/20/21/500+ 条与 scope:'project'、>16 KiB 至 8 MiB / 256 KiB 请求体边界、预检账号环境去重、单条开跑零全量 console 扫描、console?view=summary 篡改仍报 SOURCE_FILE_MISMATCH、?view=progress 含 manual_checks、启动拒绝解锁与超时回执、Native stop 写盘失败仍中止、batches 取消零新启动、两处 BACKEND 停止调 /stop 与轮询退避）。 | Phase 2 扩展回归 348/348（见 TK-0044-02-tests.txt）；Phase 4（native-dsh-reruns / native-dsh-console / native-dsh-manager / native-evidence-view / project-test-progress / batch-view / batches / manual-checks / execution-ux / backend-view）244/244，含 501 条单父任务串行与 8 MiB / 256 KiB +1B 边界校验，退出码 0、0 失败、0 跳过。 |
| VT-0044-04 | DR-0044-05 | 通过 | C2/C3/C5/C6 与 D1–D4 回归测试（ROLLING_BACK 重试与篡改零写入、service-activity 统一忙闲、DSH 5 分钟无进度超时与人工/受控执行豁免及 15s 独立取消超时、host-lock mutex AbandonedMutexException 恢复、Range 流式 + 小文件即时篡改 409、终态刷新不覆写复跑卡、弹窗下下载关闭不卡死、completions 64 容量淘汰）。 | Phase 5 宿主机直跑 10 个测试文件（incremental-upgrade / service-activity / native-dsh-client / native-dsh-host-lock / media / project-workflow-view / workbench-window / runtime-reliability / native-dsh-manager / service-restart）173/173，退出码 0、0 失败、0 跳过。 |
| VT-0044-05 | DR-0044-01 / DR-0044-02 / DR-0044-03 / DR-0044-04 / DR-0044-05 | 通过 | 唯一正式 4322 工作台实机与真浏览器端到端验收（0 模型调用）：真实打开本机 Word/Excel 选档窗核验置顶与取消释锁；隔离项目可控冻结脚本验证单条、>20 条（25 条）与整项目（scope:'project'）复跑、证据子阶段、切页恢复、终态解锁顶栏与主动停止；两处 BACKEND 入口实测停止（HTTP 200 /stop 与 C4 零新启动）；视频 HTTP 206 Range 播放与 verify-official-workbench 忙闲校验。 | 正式 4322（service-865f087e，原 fresh25-b 指纹 b8914f6d...，真实项目 project-79a0af46 零改动 revision=1/cases=0）在隔离项目 project-58c194a0 完成全量 0 模型验收：① 本机选档窗同桌面 Win32 实测 visible=True/ws_ex_topmost=True，读取期间 verify-official-workbench 报 busy=true([preparing,requirements.document_reads])，取消后 CANCELLED/FREE/busy=false；② 单条复跑 native-fb1b3065 COMPLETED(1/1 PASSED/COMPLETE/model_calls=0/receipt=FOUND) 且视频 HTTP 206 Range 两次通过；③ 25 条整项目（scope:'project'）复跑 native-db1b7d9f COMPLETED(25/25 PASSED/COMPLETE/model_calls=0/371s)，运行中 busy=true([native_dsh.active_task_id])，跨 /batches 切页恢复、终态自动解锁（D2）及真浏览器 <video> HTTP 206 播放（D1）全部通过；④ 前端 3 条复跑主动停止 native-0b8c526c POST /stop HTTP 202 -> CANCELLED；⑤ 两处后端停止按钮（#backend-cancel-batch / #stop-backend-batch，batch-598938fe 与 batch-4dd83a94）均发送 POST /batches/:id/stop HTTP 200 -> CANCELLED 且 BE-STOP-002 保持 NOT_RUN/BATCH_CANCELLED；⑥ 收尾 verify-official-workbench.mjs exit 0（active=false, busy=false, confirmable=true）。 |
| VT-0044-06 | DR-0044-06 | 通过 | 原包回归、可执行文件安装与原子回退、同一 ZIP 双基线安装与回退，以及篡改拒绝。 | 命令：node --test workbench/tests/incremental-upgrade.test.mjs；退出码：0；测试数量：17；失败数量：0；跳过数量：0；证据：docs/requirements/REQ-0044-workbench-stability-and-unlimited-rerun/VT-0044-06.txt |

## 人工待确认项

- [ ] 待用户人工确认全量修复与 4322 验收结论。

## 本轮禁止实现内容

- 不得另起端口或影子工作台替代 4322，不得自动 commit/push。
