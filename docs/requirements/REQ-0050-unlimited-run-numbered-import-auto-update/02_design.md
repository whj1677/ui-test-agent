<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0050 设计

## 设计标识

| DD | 关联 DR | 状态 | 方案摘要 | 设计理由 |
|---|---|---|---|---|
| DD-0050-01 | DR-0050-01 | 已确认 | 移除整任务绝对 deadline，改用「5 分钟静默 + 15 分钟有效进展 + 15 分钟审批」三层局部看门狗与「单条隔离 + 系统级断连熔断」调度器。 | 双模型两轮评审收敛方案，兼顾 200 条无限总时长跑完与防死循环/防 502 空转 800 轮。 |
| DD-0050-02 | DR-0050-02 | 已确认 | 保持 native-dsh.js 完整数据契约不变，在 NativeDshManager 落内存读缓存 + 历史终态投影缓存 + 串行合并刷盘与定向 compact JSON；桥接 HTTP 统一使用 node:http。 | 避免盲切 ?view=progress 破坏进度与审批按钮，规避 Undici 300s 断连并保证回滚兼容。 |
| DD-0050-03 | DR-0050-03 | 已确认 | 在 excel.mjs 实施显式 FINAL 最高优先级 + 基准缩进顶层序号分组，在已白名单的 case-content-view.js 提供展示层去重函数 stripLeadingStepNumber。 | 不改动存储正文与 content_sha256，不新增静态白名单文件，零破坏既有脚本包与导出回导。 |
| DD-0050-04 | DR-0050-04 | 已确认 | 复用 REQ-0049 分层增量更新器，补齐服务端 silent=1 探测、前端自动重连提示条及 native-entry.mjs 跨布局旧数据备份迁移护栏。 | 零新增依赖保证底座哈希一致走 app-layer.zip，避免几百 MB 全量包并保障脚本/用例/测试数据不丢失。 |

## 接口与数据流

- Native DSH: manager.mjs <-> batch-scheduler.mjs <-> client.mjs <-> executor.mjs / drafts.mjs / manual-channel.mjs <-> atomic-json.mjs (compact) <-> web-v2/native-dsh.js
- Excel/CSV Import: excel.mjs (parseWorksheet -> FINAL > top-level numbered grouping > alignment) -> web-v2/case-content-view.js / app.js / case-review.js / native-console-view.js
- 249 Online Update: web-v2/update.js (online/visibility/30s silent poll + banner) -> POST /api/update/check?silent=1 -> update-manager.mjs -> WorkbenchUpdater.exe (app-layer.zip)

## 模块文档影响

- 不改动公共运行依赖与端口；涉及 native-dsh、cases/excel、online-update 三模块行为变更，由本 REQ 完整追踪。

## 风险与回滚

- session.json 保持原路径与完整 Schema，仅启用紧凑序列化与合并刷盘，回滚旧版可无损读取。
- 步骤展示去重仅作用于渲染层不改存储文本，回滚旧版或复用旧导出工作簿无哈希冲突。
- 跨布局老版本迁移只复制不删原目录，失败显式阻断，零数据删除风险。
