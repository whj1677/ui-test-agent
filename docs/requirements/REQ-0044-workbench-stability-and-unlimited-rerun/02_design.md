<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0044 设计

## 设计标识

| DD | 关联 DR | 状态 | 方案摘要 | 设计理由 |
|---|---|---|---|---|
| DD-0044-01 | DR-0044-01 | 已确认 | 选档窗常驻 TopMost（点浏览临时关闭）+ 字节游标 Trace + lease.reaping 显式移交后台收割协程 | 同时解决弹窗被浏览器与拖拽资源管理器遮挡，且在 3 秒取消回执、mock 单测与工作区提交原子性之间无冲突。 |
| DD-0044-02 | DR-0044-02 / DR-0044-05 | 已确认 | 预编译单一 C# Helper（owned-process.exe，run/mutex 双模式）+ Win32 Stop Event + --meta 旁路文件 | 规避 PowerShell Add-Type 企业拦截与 Job 句柄短命缺陷，零污染透传子进程 stdio 并可靠捕获 AbandonedMutexException。 |
| DD-0044-03 | DR-0044-03 | 已确认 | businessVerdictSettled 边界 + step-replay-worker 独立子进程 + 生产者内自检叠加父进程 1 秒磁盘与目录总量熔断 | 确保可选证据回放既可彻底强杀又不覆写已确定的业务结论，同时弥补无跨进程中途停录通道的缺口。 |
| DD-0044-04 | DR-0044-04 | 已确认 | 固定 8 MiB + scope:'project' + 预检去重 + 保留 summary 校验并将高频轮询迁移至内存 ?view=progress | 以最小复杂度支持任意规模项目复跑且兼容 native-dsh-console 篡改检测与人工核对 UI 契约。 |
| DD-0044-05 | DR-0044-05 | 已确认 | C2 两阶段 ROLLING_BACK 预检 + D1 racy-clean 缓存 + D3 500ms 弹窗跳过通知 + D4 64 容量淘汰 | 全部 P1/P2 修复与既有单元测试契约（零写入回滚、瞬时覆写 409、确定性下载通知与即时 completions 读取）零冲突。 |
| DD-0044-06 | DR-0044-06 | 已确认 | 每个文件只打包一份目标字节，变体以旧 SHA-256 或空值匹配基线，复用原有事务日志与回滚。 | 同时支持缺失文件、二进制替换和已匹配目标的文件，旧包继续使用原文本补丁。 |

## 接口与数据流

- GET /api/case-library/projects/:id/native-dsh/tasks/:taskId?view=progress（内存态轻量进度含待确认 manual_check 与终态回退）
- GET /api/case-library/projects/:id/native-dsh/requests/:requestId 与 GET .../batches/requests/:requestId（只读启动回执对账，含 STARTING/FOUND/NOT_FOUND）
- POST .../native-dsh/reruns/preflight、POST .../native-dsh/reruns、POST .../batches/preflight、POST .../batches 放宽至 8 MiB 并支持 scope:'project' 与 preview_request_id；POST .../native-dsh/tasks 放宽至 256 KiB
- frontend backend.js / app.js 统一调用 POST /api/case-library/projects/:id/batches/:batchId/stop
- owned-process.exe run --stop-event <name> --meta <path> -- <cmd...> / owned-process.exe mutex --name <name>

## 模块文档影响

- 新增：workbench/server/windows/owned-process.{cs,exe,build.json,mjs}、workbench/scripts/build-owned-process.mjs、workbench/server/build/{step-replay-worker.mjs,evidence-budget.mjs}、workbench/server/{service-activity.mjs,request-receipts.mjs,track-completion.mjs}、workbench/web-v2/record-polling.js、workbench/tests/{owned-process.test.mjs,evidence-budget.test.mjs,service-activity.test.mjs,fixtures/local-reader-process.mjs}
- 修改：harness-probe/src/process-control.mjs 及 workbench/{server,web-v2,scripts,tests} 相关文件（详见方案 v2 清单）

## 风险与回滚

- 风险 1：重编 local-python-reader.exe 与新增 owned-process.exe 依赖本机 .NET Framework64 v4.0.30319 csc.exe -> 已完成重编并核验产物（owned-process.exe 10,752 B，local-python-reader.exe 28,672 B）；后续若制作便携包或 v2 补丁包需同步将 owned-process.exe/.build.json 纳入清单。
- 风险 2：本机交互桌面隔离（WinSta0\exebox-*）会导致 Agent 终端拉起的 4322 所弹 WinForms 选档窗不可见 -> 已实测同桌面 Win32 TopMost 样式正常（visible=True, ws_ex_topmost=True），用户日常使用应经桌面快捷方式在交互桌面启动 4322。
- 回滚：全量改动增量兼容现有 fresh25-b 数据结构，未自动 commit，可直接按 git 回退任意文件。
