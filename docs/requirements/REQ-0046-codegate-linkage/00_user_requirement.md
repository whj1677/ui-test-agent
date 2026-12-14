<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0046 用户需求

## 原始输入

> 任务目标：在 `d:\01_项目\ui-test-agent\workbench` 实施「形态 B 全链路联动」的 **阶段 C（本机测试 Agent 与 CodeGate 双向联动、PRD 变更 30 秒监测、用例统一托管同步、携 Diff 修订/补例、执行时冻结报告一键回传）**，并编写完整自动化单测与集成测试验证。 2026-12-07 追加 M3、M4，要求实现并验证原生任务报告回传、PRD 无需修改确认、执行证据与登录、助手草稿和高频界面。 2026-12-08 冻结 Batch A，实施受管 DSH 权限配置与历史会话对齐、精确提醒与报告上传资格、顶栏与报告上传入口、暗翡翠主题。

## 结构化理解

| UN | 状态 | 目标 | 约束 | 成功标准 |
|---|---|---|---|---|
| UN-0046-01 | 用户明确确认 | 本机工作台与 CodeGate 在需求、用例、修订及运行结果之间双向同步。 | 复用正式 4322，保留现有工作区与未提交改动，凭据隔离，后台监测使用独立文件。 Batch A 只改四个模块，沿用正式 4322 数据和配置。 | C1–C4 接入正式工作台，通过 Mock 契约、存储不变式、助手、报告及相关回归验证。 |

## 已确认事实

- CodeGate 提供 prd-package、prd-watch、test-cases/sync、batches、reports 和 acceptance 接口。
- WindowsCredential.exe 的替换写入使用 --file、--stdin 和 --replace。

## 推断与待确认

- 报告缺少执行当时的绑定时，需要在绑定后重新执行。
