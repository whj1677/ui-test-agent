<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0044 用户需求

## 原始输入

> 用户反映：1) 读取本机 Word/Excel 老失败（日志实锤为选档弹窗被压在浏览器/IDE 后未点选，120s 触发超时误报为 Python 读取失败）；2) 已有脚本再复跑会卡住且只能选 20 条；3) 要求对工作台做一轮全量扫描并把发现的全部问题一并修复。用户已确认：全量收口本机弹窗与超时 + 复跑 7 类卡死根因 + 放开已有脚本复跑至不限固定条数（单父任务串行执行并带磁盘与回放预算）+ 6 项 P1 + 4 项 P2；本轮先在源码与正式 4322 验证完，暂不出 v2 补丁包。

## 结构化理解

| UN | 状态 | 目标 | 约束 | 成功标准 |
|---|---|---|---|---|
| UN-0044-01 | 已确认 | 根治本机 Word/Excel 选档窗口被遮挡与超时误报，消除已有脚本复跑全链路卡死并放开 20 条上限至按项目全量可复跑脚本，同时一并收口全量扫描发现的 6 项 P1 与 4 项 P2 稳定性/性能缺陷。 | 保持正式 4322 单入口规则与现有 fresh25-b 数据兼容；保持既有回放断言时长与关键单测契约；不自动 commit/push；本轮暂不制作 v2 补丁包；全轮验收 0 真实模型调用。 | 本机选档窗前台可见不遮挡且选档/读取/取消超时明确区分；已有脚本支持超过 20 条及整项目单父任务串行复跑且不卡死、可随时可靠停止并带回放与磁盘预算保护；全部 P1/P2 与 5 组测试集通过。 |
| UN-0044-02 | 已确认 | 以同一个 workspace-stability-v2 离线累计包升级 1118 原版或已安装 +native-ca.1 的工作台，覆盖 REQ-0042、REQ-0043 和 REQ-0044。 | 覆盖指定 76 个运行文件，保留旧增量包兼容性和一键回退流程。不自动提交或推送。 | 两个基线都能通过同一 ZIP 升级、校验、重复执行及回退。两个 Windows 可执行文件保持字节完整。 |

## 已确认事实

- 诊断日志证实 4 次本机 Word/Excel 失败均在 0.35s 到达 LOCAL_SELECTION_FORM_VISIBLE 后静置 120s 超时（REQUIREMENT_LOCAL_PYTHON_TIMEOUT），主因是 local-python-reader.cs 未置顶导致弹窗压在浏览器/IDE 后面且两阶段共用 120s 时钟；另证实 Agent 终端启动的 4322 运行于隔离桌面 WinSta0\exebox-*，用户使用本机交互弹窗时应由用户交互桌面快捷方式启动 4322。
- 全量扫描定位 7 类复跑卡死机制：前端启动失败 phase=unknown 死锁、step-replay 无期限与 recorder.stop 监听器顺序死锁、两处 BACKEND 停止按钮误调 /batches/:id/cancel、reruns.mjs 每次调用全量 manager.console 重扫 SHA、Windows taskkill 无期限导致 STOP_UNCONFIRMED 锁死、普通批次/历史资产缺外层期限、终态双写吞错与关停排空遗漏原生准备态。
- 冻结复跑 20 条上限为前后两端硬校验（model_calls=0），且 /native-dsh/tasks、/reruns、/batches 受默认 16 KiB 请求体隐性截断。
- v2 技术方案已完成两轮双模型务实评审（Codex gpt-6.2-astra/xhigh + Antigravity CLI Gemini 4 Neon/XHigh），全部阻塞项与既有单测契约已收口。
- 唯一正式 4322 源码实例（service-865f087e-90b5-4fe4-9648-ecc69cb9231a，保留原 fresh25-b 数据根指纹 b8914f6d...，真实用户项目 project-79a0af46 零改动）已完成全部 0 模型调用实机与真浏览器端到端验收。

## 推断与待确认

- 待用户人工确认本次全量治理验收结论，并决定是否需要后续制作 v2 增量补丁包及何时提交本地 git commit。
- 用户桌面交互式点选本机 Word/Excel 弹窗时，需由用户交互桌面快捷方式（WinSta0\Default）启动 4322，避免在 Agent 隔离桌面（WinSta0\exebox-*）中弹出不可见窗口。
