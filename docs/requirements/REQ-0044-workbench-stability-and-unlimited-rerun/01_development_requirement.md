<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0044 开发需求

## Schema

- schema: ai-engineering-context/req-package-v1

## 开发需求

| DR | 状态 | 开发需求 | 验收标准 | 约束 |
|---|---|---|---|---|
| DR-0044-01 | 已实现 | 修复本机 Word/Excel 选档窗口置顶与三段独立超时：local-python-reader.cs 保持 TopMost=true（点浏览前后临时切换）并重编 .exe/.build.json；local-python-reader.mjs 改字节游标读完整 trace、拆 5 分钟选档 / 30 秒读取 / 3 秒取消超时，经 lease.reaping 移交后台收割推进工作区终态并覆盖 Excel 导入入口；同步修 C1 拖入 waiting 必结算与助手 >20 来源前置提示。 | 选档窗前台可见且浏览框不被遮挡；选档超时与读取超时文案与错误码分离；3 秒未确认退出后不并开第二窗，后台确认退出后自动解除 workspace 阻塞；drag-drop 刷新失败不卡死。 | 兼容 mock reader 单测与正常提交后释放 lease 时序。 |
| DR-0044-02 | 已实现 | 建设预编译 Windows Job Supervisor（owned-process.exe，run/mutex 双模式）并根治停止、回执、轮询与关停竞态：修 process-control.mjs 并行停止计时与崩溃恢复；NativeDshManager.stop 先 abort 再写盘；修两处 /batches/:id/cancel 为 /stop 与 4 处页面轮询退避清理；修冻结复跑与普通批次启动失败锁死及只读回执对账（预览改 preview_request_id）；修终态原子写盘、service-shutdown 原生排空与 C4 批次取消零新启动。 | 停止请求写盘失败仍中止子进程且下一条零启动；owned-process.exe 透传 stdin/stdout/stderr 与根退出码并清零孤儿进程；两处 BACKEND 停止按钮返回 200；启动拒绝解锁、超时可按原 request_id 对账。 | 不使用运行时 PowerShell Add-Type；旧无包装记录保持保守 STOP_UNCONFIRMED。 |
| DR-0044-03 | 已实现 | 确立 businessVerdictSettled 边界并落地可取消回放子进程与磁盘预算：先完成快照/账号/人工断言业务判定再跑可选 step-replay-worker.mjs（修复 recorder.stop 监听器死锁、120s 预估跳过、150s 总期限、64 MiB 停录）；ContinuousRecording/window-recorder 内置 192 MiB 自停；父进程起跑前查 1 GiB+256 MiB、运行中每 1 秒查单条总增量 256 MiB 与 1 GiB 卷余量；历史资产 executor 补父期限与 10 秒 FINALIZING。 | 回放超时/取消保留原 PASSED/FAILED 业务结论并记证据 INCOMPLETE；既有失败断言 >=1.75s 与 3s 章节跳转测试通过；低磁盘/超量触发有序降级或停止。 | 保留单步 1.2s/1.8s 画面停留时间与 collectArtifacts 符号链接校验。 |
| DR-0044-04 | 已实现 | 放开已有冻结脚本复跑 20 条上限至按项目全量单父任务串行执行：路由放宽至 8 MiB（原生生成 256 KiB）并支持 scope:'project'；重构 reruns.mjs 去掉全量 manager.console 重扫并按 (projectId, environmentId, accountId) 去重预检 + 8 路并发哈希；落地零读盘内存进度接口 GET /native-dsh/tasks/:id?view=progress（保留 manual_checks 与终态回退）并将前端轮询切换至轻量接口，优化 projectResults 为 O(N)。 | 支持 1/20/21/500+ 条与 scope:'project' 预检及单父任务串行运行；console?view=summary 篡改检测单测保持通过；运行中人工核对操作按钮完整可用；500 条共用账号预检不重复探活。 | 保留单执行槽、model_calls=0 与每条起跑前 O(1) 来源重验。 |
| DR-0044-05 | 已实现 | 收口剩余 4 项 P1（C2/C3/C5/C6）与全部 4 项 P2（D1–D4）：C2 手动回滚先落 ROLLING_BACK 且坚持两阶段零写入预检；C3 抽出 service-activity.mjs 统一忙闲判定；C5 DSH 轮询加 5 分钟无进度超时（豁免审批/受控执行/人工检查）+ 总期限 + 独立 15s 取消超时；C6 host-lock.mjs 接入 owned-process.exe mutex（处理 AbandonedMutexException）；D1 Range 流式校验 + racy-clean 缓存；D2 终态刷新顶栏（不覆写复跑卡）+ 单遍分组；D3 下载通知 500ms 超时且弹窗时跳过；D4 completions Map 容量淘汰 64。 | 全部 P1/P2 专项单测与既有契约测试（incremental-upgrade、media、workbench-window、runtime-reliability、project-workflow-view）全通过。 | media.test.mjs Range 单测改为直调处理函数，避免另起端口。 |
| DR-0044-06 | 已实现 | 支持重复传入 --baseline 生成工作台累计补丁，在两个受支持基线上安装或替换 76 个运行文件，并恢复原安装的文件与清单。 | 按清单验证旧字节，按 SHA-256 和大小验证 ZIP 中的二进制及其他目标文件，篡改包在写盘前拒绝，内容相同的文件保留校验记录且不重写。 | ZIP 不含 runtime 或 node_modules，保留 office-docx-read-v1 和 workspace-native-assistant-v1 行为。 |

只有状态为 已确认 且验收标准明确的 DR 才能成为正式测试 oracle。
