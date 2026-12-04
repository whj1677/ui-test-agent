<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0042 设计

## 设计标识

| DD | 关联 DR | 状态 | 方案摘要 | 设计理由 |
|---|---|---|---|---|
| DD-0042-01 | DR-0042-01 | 已落地 | 每项目单一份 workspace.json 作为工作台态唯一事实源，配合 epoch/revision 与最外层 workspaceQueue 串行原子落盘。 | 不改动既有 conversation/designs/sources 磁盘布局即可平滑兼容 fresh25-b 存量数据，且以单一锁顺序消除 AB-BA 死锁。 |
| DD-0042-02 | DR-0042-02 | 已落地 | 入口改为 GET /workspace 纯只读优先（未初始化返回 initialized=false 内存投影），仅按需调 POST /workspace/open 落盘，409/503 降级只读展示。 | 规避 app.mjs 在自动化测试运行期间对所有非 GET 请求的 NATIVE_DSH_BUSY 拦截，保证测试运行中仍可随时查看工作台。 |
| DD-0042-03 | DR-0042-02 | 已落地 | 后端维护 active_design_ids 统一判定旧版可写设计（覆盖普通设计、case-revisions、binding-revisions、batch_plan），并在提交/保存时按指纹条件清理编辑缓冲。 | 既保证历史只读边界，又不打断用例修订、协议冲突修订和分批生成主链路，且避免多标签并发显式保存误清较新自动保存。 |
| DD-0042-04 | DR-0042-03 | 已落地 | 复用现有 local-python-reader.exe，在 Node 层将布尔锁升级为单一占用对象并计入 documentReads，取消等待进程清理后再解锁，重启按 committing 补挂。 | 最小改动闭环取消、跨项目提示、优雅停机与崩溃恢复，避免无必要重编与重签 C# 二进制。 |
| DD-0042-05 | DR-0042-04 / DR-0042-05 | 已落地 | 前端抽出共享项目同步器（切页前 await flush()）+ localStorage 待确认 outbox；AI 助手 Markdown/截图通过自定义请求头原子上传并挂入已选资料。 | 消除双视图快速切换竞态与 F5 300ms 防抖窗口丢字，同时免去第二套临时附件二进制存储。 |

## 接口与数据流

- GET/POST /api/case-library/projects/:projectId/workspace(/open)、PATCH .../workspace/draft（512 KiB）、POST .../workspace/reset
- POST /api/case-library/projects/:projectId/requirements/local-reads、GET .../local-reads/current、POST .../local-reads/:readId/cancel
- POST /api/case-library/projects/:projectId/requirements/sources 支持 x-workspace-attach / x-workspace-epoch / x-workspace-request-id 原子入库并挂载
- POST .../case-assistant/conversations 幂等返回当前唯一对话；POST .../messages 按本轮勾选冻结快照并按指纹条件清空输入缓冲
- POST .../requirements/designs 支持 batch_plan 登记；case-revisions / binding-revisions（含幂等命中）自动登记进 active_design_ids

## 模块文档影响

- workbench/server/requirements/（新增 workspace-store.mjs，调整 store.mjs、local-python-reader.mjs、python-docx-reader.mjs、python-xlsx-reader.mjs、manager.mjs）与 workbench/server/requirements-routes.mjs
- workbench/server/case-assistant/（调整 manager.mjs、store.mjs）与 workbench/server/（index.mjs、app.mjs、cases/manager.mjs、workbench-window.mjs）
- workbench/web-v2/（新增 workspace-sync.js，调整 api.js、requirements-api.js、app.js、case-assistant.js、requirements.js、requirements.css）

## 风险与回滚

- 风险 1：原生选择窗取消后在当前本机正式 4322 实测锁彻底释放；跨机透明加密 WPS/Word 实机读取未另机复测。
- 风险 2：多标签并发同字段冲突保留“保留当前/使用最新”明确选择，不静默覆盖用户输入。
- 回滚：workspace.json 为新增独立状态文件，不改写既有 conversation/designs/sources 原格式；增量补丁包支持一键回退至 0.1.1-native.20261118.assistant-transfer。
