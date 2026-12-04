<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0044 任务

| TK | 关联 DR/DD | 状态 | 任务 | 验证入口 |
|---|---|---|---|---|
| TK-0044-01 | DR-0044-01 / DR-0044-02 / DD-0044-01 / DD-0044-02 | 已实现 | 实现并编译 owned-process.exe，完成 Track A（local-python-reader.cs 置顶重编、三段超时、字节游标 trace、lease.reaping 移交覆盖 Excel 导入）与 C1 拖入等待修复及助手 >20 来源提示。 | VT-0044-01 |
| TK-0044-02 | DR-0044-02 / DD-0044-02 | 已实现 | 落地 Track B 核心停止、回执对账与轮询修复（process-control 接入 owned-process、NativeDshManager 先 abort 后写盘、修复两处 /cancel URL 与 4 处轮询退避、启动失败解锁与只读回执接口、终态原子落盘、关停排空与 C4 批次取消零启动）。 | VT-0044-02 / VT-0044-03 |
| TK-0044-03 | DR-0044-03 / DD-0044-03 | 已实现 | 落地业务结论与可选回放解耦（businessVerdictSettled、step-replay-worker.mjs、recorder.stop 死锁修复、evidence-budget.mjs 生产者自检与父进程磁盘/总量熔断、历史资产父期限与 10s FINALIZING）。 | VT-0044-02 |
| TK-0044-04 | DR-0044-04 / DD-0044-04 | 已实现 | 放开冻结复跑 20 条上限（8 MiB + scope:'project' + 256 KiB 原生生成），消除 reruns.mjs 全项目重扫并实现预检去重、8 路并发哈希、内存 ?view=progress 与 O(N) projectResults。 | VT-0044-03 |
| TK-0044-05 | DR-0044-05 / DD-0044-05 | 已实现 | 完成剩余 P1（C2/C3/C5/C6）与全部 P2（D1–D4）修复，跑通全量单元/集成测试并在唯一正式 4322 工作台完成 0 模型调用实机与真浏览器端到端验收。 | VT-0044-04 / VT-0044-05 |
| TK-0044-06 | DR-0044-06 / DD-0044-06 | 已实现 | 扩展离线升级器和打包脚本，更新升级说明，补齐二进制、双基线和篡改回归测试。 | VT-0044-06 |

任务状态必须反映真实进度；需求未确认时不得标记为已完成。
