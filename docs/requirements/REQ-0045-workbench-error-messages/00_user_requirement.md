<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0045 用户需求

## 原始输入

> Task (Phase 1 of REQ-0045): Build the central zero-dependency Chinese error message engine (`workbench/web-v2/error-messages.js`), update `workbench/web-v2/api.js` & `styles.css`, wire server support in `workbench/server/app.mjs`, `workbench/server/native-dsh/console.mjs`, and `workbench/server/report-snapshots.mjs` (including structured JSON report download compatible with `d:\01_项目\AIcode\backend\reports.py`), and add `workbench/tests/error-messages.test.mjs`.
> Phase 3：实现 Track 2 全部切页与加载优化，新增 ui-switch-perf.test.mjs，并验证受影响的服务端与前端套件零失败、零跳过。
> Phase 4：实现 Track 3 的十项交互修复，新增 VT-0045-04 专项测试，执行受影响工程回归，保留正式 4322 实例。

## 结构化理解

| UN | 状态 | 目标 | 约束 | 成功标准 |
|---|---|---|---|---|
| UN-0045-01 | 已确认 | 完成 Phase 1 的中文错误消息引擎、任务磁盘错误详情和 AIcode 可读的结构化报告下载。 | 保留既有 HTTP 错误契约，使用正式 4322 工作台进行功能验收，避免额外依赖和无关改动。 | 发现的服务端和探针错误码全部有中文提示，磁盘预算可追溯，结构化报告可被 AIcode 导入，相关测试零失败、零跳过。 |
| UN-0045-02 | 已确认 | 减少进入和切换项目页面时的探活、重复读取和冻结文件校验。 | 运行准入与报告创建实时核验；本阶段保留正式 4322 实例。 | 三个只读目录在探测挂起时各于 100 毫秒内返回；两条预检路径按请求去重；历史计数只在核验后展示。 |
| UN-0045-03 | 已确认 | 切页时结束旧任务轮询，保留人工核对输入和列表操作位置，使进行中的测试可直接停止。 | 本阶段不重启正式工作台。 | 十项交互专项和受影响回归通过，零失败、零跳过。 |
| UN-0045-04 | 已确认 | Phase 6A：用一个增量包支持 1118 原版、原生助手版和稳定性 v2 版直接升级与回退。 | 保留 v1/v2 升级器兼容性，本阶段不重启正式 4322。 | 105 个运行文件的清单一致，三基线检查、升级、重复运行和回退验证零失败、零跳过。 |

## 已确认事实

- 正式入口固定为 http://127.0.0.1:4322/workspace/。
- AIcode 的 parse_report 支持 workbench/report-snapshot-v1，读取快照范围、统计和逐例记录。

## 推断与待确认

- 无未决阻塞项；已完成三基线增量补丁实装与正式 4322 全量实机验收，待用户最终签收。
