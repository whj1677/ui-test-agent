<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0046 设计

## 设计标识

| DD | 关联 DR | 状态 | 方案摘要 | 设计理由 |
|---|---|---|---|---|
| DD-0046-01 | DR-0046-01 | 已实现 | 连接与凭据 | 默认 30 秒。认证失败和不可用凭据通过本地接口返回。 |
| DD-0046-02 | DR-0046-02 | 已实现 | PRD 与用例同步 | 定时检查只写 Sidecar，拉取产生的本地变更静默处理。 |
| DD-0046-03 | DR-0046-03 | 已实现 | 助手修订与补例 | 工作区单例对话保留当前轮次来源，确认时核对版本。 聊天展示中文摘要，read_context 提供结构化联动资料，read_source 每页最多 80 段。预审草稿入库前读取 CodeGate 当前指纹，写入时在用例库串行队列内复核本地摘要，修订和新增一并提交。 |
| DD-0046-04 | DR-0046-04 | 已实现 | 报告回传 | 回传路径只使用落盘的执行身份，覆盖审查按批次查询。 |
| DD-0046-05 | DR-0046-05 | 已实现 | 工作台界面与验收 | 本次正式浏览器检查保留既有工作台配置和项目内容。 |
| DD-0046-06 | DR-0046-06 | 已实现 | 独立的 DSH 设置与任务级权限 | 复用任务管理器的串行队列。使用 commands/execute 和 session/projections 检查会话实际权限。 |

## 接口与数据流

- CodeGate 客户端 → 本机 RequirementsStore 与项目 Sidecar → 用例库及助手草稿。
- 运行与批次落盘冻结身份 → 报告快照 → multipart 上传 → 批次覆盖审查。

## 模块文档影响

- 新增 workbench/server/codegate-client.mjs、codegate-sync.mjs、codegate-routes.mjs。
- 新增 workbench/web-v2/codegate.js、codegate.css 及 workbench/tests/codegate-linkage.test.mjs。
- 修改 workbench/server/app.mjs、index.mjs、service-shutdown.mjs、cases/manager.mjs、case-assistant/manager.mjs。
- 修改 workbench/server/batches.mjs、store.mjs、build/store.mjs、execution-records.mjs、native-dsh/manager.mjs、native-dsh/console.mjs、report-snapshots.mjs。
- 修改 workbench/web-v2/index.html、app.js、case-review.js、native-console-view.js、reports.js 及 workbench/scripts/test-manifest.json。
- 更新 docs/requirements/README.md 并新增本需求事实源、派生视图及 verification.log。
- Batch A 修改受管 native-dsh 的 runtime、manager、client 和 reruns，新增 dsh-settings.mjs。设置与报告共用工作台 API。新增 theme-emerald.css，更新模型设置、DSH、CodeGate、报告、后端样式加载和对应测试。

## 风险与回滚

- 地址变更要求重绑，乐观锁冲突经人工选择解决。可关闭自动同步或退出连接。已保存本地用例版本与运行快照继续保留。
