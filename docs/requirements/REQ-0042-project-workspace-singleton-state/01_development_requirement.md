<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0042 开发需求

## Schema

- schema: ai-engineering-context/req-package-v1

## 开发需求

| DR | 状态 | 开发需求 | 验收标准 | 约束 |
|---|---|---|---|---|
| DR-0042-01 | 已实现 | 建立每项目唯一的 requirements/<project_id>/workspace.json 持久化模型（含 schema、revision、epoch、conversation_id、current_design_id、active_design_ids、selected_source_ids、assistant、legacy、local_read），支持存量项目首次迁移（合并对话 source_ids 与旧版设计 source_refs[].snapshot_id）与项目级最外层串行写队列。 | 单项目存在且仅存在一份 workspace.json；存量仅有旧版设计的项目升级后资料勾选不丢失；同项目并发写入串行原子落盘无死锁，revision/epoch 冲突准确返回 409。 | 保持既有 conversation/designs/sources/bindings 目录结构、原 ID 和 publicConversation 脱敏过滤不变；workspaceQueue 恒在 storeQueue 外层。 |
| DR-0042-02 | 已实现 | 提供 GET /workspace（只读优先）、POST /workspace/open、PATCH /workspace/draft（512 KiB 上限）与 POST /workspace/reset 接口；统一 AI 助手单对话幂等、取消勾选生效、历史只读，统一旧版 active_design_ids（覆盖普通设计、case-revisions、binding-revisions 与 batch_plan）可写判定，并在提交/保存时按指纹条件清理草稿缓冲、资料上传经自定义请求头原子挂载。 | 自动化测试运行期间（NATIVE_DSH_BUSY）页面通过 GET /workspace 正常只读打开；非当前历史对话/设计写接口返回 409 WORKSPACE_HISTORY_READ_ONLY；修订稿与当前分批项可正常编辑确认；发送或显式保存不误删另一标签已自动保存的新缓冲；运行中或 CONFIRMING 时重置返回 409 WORKSPACE_TASK_BUSY。 | 不减弱既有本机同源校验、模型授权与预算检查；客户端不可通过 draft PATCH 直接修改指针、active_design_ids 或任务状态。 |
| DR-0042-03 | 已实现 | 将本机文档读取锁升级为单一占用对象并提供 POST /requirements/local-reads、GET /requirements/local-reads/current、POST /requirements/local-reads/:readId/cancel 异步闭环，统一纳入 documentReads 计数，后台读完自动挂入同 epoch 工作台，取消等子进程退出清理后再解锁，重启按 committing 标记对账。 | 切页/刷新后重进可查回 WAITING_SELECTION / READING / CANCELLING / COMPLETED / CANCELLED / FAILED / INTERRUPTED；跨项目与用例导入占锁返回明确 reader_owner 且不泄露对方 ID；页面取消后原生窗与子进程退出并释放锁，立即允许重新选择；离开后选完文件自动挂回本项目 selected_source_ids。 | 兼容既有同步 /sources/local、/sources/office 与用例导入 /uploads/local 共用同一锁；取消类错误码统一归类为 CANCELLED。 |
| DR-0042-04 | 已实现 | 抽出前端项目级共享工作台同步器（await flush() 串行切页、localStorage 待确认 outbox + pagehide keepalive、409 异字段自动合并/同字段轻选择），将 AI 用例助手接入单实例工作台与共享本机读取横幅，移除“新建对话”与 ?new，Markdown/截图选中即原子上传挂载，并提供显式“重置当前工作台”。 | AI 用例助手输入/勾选/未保存编辑在 300ms 内立即 F5 或切页重进仍可恢复；发送成功后清除本地 outbox 不回填；页面展示本机读取阶段横幅及取消按钮；旧对话深链只读查看并可一键返回当前工作台。 | renderRequirements 正式接入 installProjectPage / activeProjectDispose；api.js 透传结构化错误字段；app.mjs 静态白名单注册 /workspace/workspace-sync.js。 |
| DR-0042-05 | 已实现 | 将旧版需求分析（?view=legacy）统一接入同一项目工作台同步器、共享已选资料、共享本机读取横幅与显式重置，恢复阶段/范围/上传元数据/未保存编辑缓冲与分批计划暂停点，并修复 binding-revisions 跳转缺少 view=legacy。 | 在 AI 助手与旧版需求分析之间快速切换无 PATCH/GET 竞态，已选资料与本机读取横幅实时共享；旧版未保存编辑、分批计划和修订稿均可跨刷新恢复；点击重置同步清空两页工作态且保留历史与资料库。 | 页面加载恢复分批计划本身不自动触发新的模型调用。 |

只有状态为 已确认 且验收标准明确的 DR 才能成为正式测试 oracle。
