<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0050 开发需求

## Schema

- schema: ai-engineering-context/req-package-v1

## 开发需求

| DR | 状态 | 开发需求 | 验收标准 | 约束 |
|---|---|---|---|---|
| DR-0050-01 | 已确认 | 移除 Native DSH Manager 与 Client 双层整任务总截止时间；新增 15 分钟有效进展看门狗、15 分钟独立审批等待上限与 3 次轮询瞬态重试；取消全局 MAX_TASK_RECOVERIES 硬限，单条耗尽隔离推进尾批并补精准系统级断连熔断与批前/批内 LOW_DISK、环境变更即时阻断。 | 跨过原 300 分钟总门槛持续跑完；单坏用例 20->10->5->3->2->1 不误触发全局熔断；持续 502/503 或 3 条不同单条耗尽、AUTH/QUOTA/PERMISSION、LOW_DISK、环境变更正确止损。 | 保留历史 NATIVE_DSH_TASK_DEADLINE_EXCEEDED 文案与 timeout_minutes 请求指纹兼容。 |
| DR-0050-02 | 已确认 | 统一单条执行超时层级（Playwright 240s / globalTimeout 510s+B / 子进程 540s+B / node:http execute.mjs 750s+B & manual-channel 330s，录屏钳制 <= 3600s）；修复 native-dsh.js 轮询遇错清空 data 停刷并实现 4s->8s->15s 退避自动恢复；实现 session.json 内存读缓存、定向紧凑序列化及串行事件合并刷盘。 | 240s 脚本不被 180s 外层强杀；超过 300s 回执不触发 Undici 断连；轮询连败保快照自动恢复且首会话审批按钮正常；session.json 体积减半且事件不丢失、不覆写 runs/drafts。 | 不破坏 atomic-json.test.mjs 既有 2 空格默认行为及既有 session.json 读侧/回滚兼容。 |
| DR-0050-03 | 已确认 | Excel/CSV 导入确立「显式 FINAL > 顶层步骤序号识别 > 5 场景对齐」三层优先级，屏蔽小数/日期/句首误伤，将 •/-/* 等符号行与无序号续行并入当前顶层步骤；前端展示层统一去重 1. 1. 并保留换行。 | 16 行带符号用例（XLSX+CSV）精确解析为 6 步且 0 误报；缺预期仅报缺失号其余仍对齐；显式 FINAL 覆盖两列编号；预览/详情/核对/运行视图无 1. 1. 重复且存储原文与导出回导哈希不变。 | 两列无序号时 100% 兼容 REQ-0041/REQ-0047 原行为。 |
| DR-0050-04 | 已确认 | 服务端支持 POST /api/update/check?silent=1（带请求序保护，连不上 249 不污染状态，AVAILABLE/活跃态跳过）；前端离网重连 249（online/切回前台/30s 静默探测）自动弹出非阻塞更新条（「立即更新」走 isDirty() 校验与进度弹窗）；确保同底座走轻量 app-layer.zip 增量更新及三类用户资产零丢失与跨布局老数据保护。 | 静默探测不覆盖 AVAILABLE 或污染离线态；重连后自动弹出更新条显示轻量增量包与数据保留提示；新增改动不改变 runtime_hash；三类用户数据目录在升级/跨布局迁移中 100% 保留。 | 零新增第三方依赖；正式验收严格遵守唯一 4322 工作台规则。 |

只有状态为 已确认 且验收标准明确的 DR 才能成为正式测试 oracle。
