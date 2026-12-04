<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0042 当前状态

- 需求标题：单项目单实例工作台与本机读取状态继承

## 元数据

- 需求状态：已完成实现与正式4322验收（待用户人工确认与提交）
- 治理分级：G2
- 当前版本：2
- 最后更新：2026-11-30

## 当前有效用户需求

| UN | 状态 | 内容 |
|---|---|---|
| UN-0042-01 | 已确认 | 将同一项目的 AI 用例助手与旧版需求分析统一为单项目唯一工作台实例，后端全量持久化工作台态，并使本机 Word/Excel 选择与读取支持跨页恢复、页面取消及读完自动挂载。 |

## 当前有效开发需求

| DR | 状态 | 内容 |
|---|---|---|
| DR-0042-01 | 已实现 | 建立每项目唯一的 requirements/<project_id>/workspace.json 持久化模型（含 schema、revision、epoch、conversation_id、current_design_id、active_design_ids、selected_source_ids、assistant、legacy、local_read），支持存量项目首次迁移（合并对话 source_ids 与旧版设计 source_refs[].snapshot_id）与项目级最外层串行写队列。 |
| DR-0042-02 | 已实现 | 提供 GET /workspace（只读优先）、POST /workspace/open、PATCH /workspace/draft（512 KiB 上限）与 POST /workspace/reset 接口；统一 AI 助手单对话幂等、取消勾选生效、历史只读，统一旧版 active_design_ids（覆盖普通设计、case-revisions、binding-revisions 与 batch_plan）可写判定，并在提交/保存时按指纹条件清理草稿缓冲、资料上传经自定义请求头原子挂载。 |
| DR-0042-03 | 已实现 | 将本机文档读取锁升级为单一占用对象并提供 POST /requirements/local-reads、GET /requirements/local-reads/current、POST /requirements/local-reads/:readId/cancel 异步闭环，统一纳入 documentReads 计数，后台读完自动挂入同 epoch 工作台，取消等子进程退出清理后再解锁，重启按 committing 标记对账。 |
| DR-0042-04 | 已实现 | 抽出前端项目级共享工作台同步器（await flush() 串行切页、localStorage 待确认 outbox + pagehide keepalive、409 异字段自动合并/同字段轻选择），将 AI 用例助手接入单实例工作台与共享本机读取横幅，移除“新建对话”与 ?new，Markdown/截图选中即原子上传挂载，并提供显式“重置当前工作台”。 |
| DR-0042-05 | 已实现 | 将旧版需求分析（?view=legacy）统一接入同一项目工作台同步器、共享已选资料、共享本机读取横幅与显式重置，恢复阶段/范围/上传元数据/未保存编辑缓冲与分批计划暂停点，并修复 binding-revisions 跳转缺少 view=legacy。 |

## 当前有效设计

| DD | DR | 状态 | 内容 |
|---|---|---|---|
| DD-0042-01 | DR-0042-01 | 已落地 | 每项目单一份 workspace.json 作为工作台态唯一事实源，配合 epoch/revision 与最外层 workspaceQueue 串行原子落盘。 |
| DD-0042-02 | DR-0042-02 | 已落地 | 入口改为 GET /workspace 纯只读优先（未初始化返回 initialized=false 内存投影），仅按需调 POST /workspace/open 落盘，409/503 降级只读展示。 |
| DD-0042-03 | DR-0042-02 | 已落地 | 后端维护 active_design_ids 统一判定旧版可写设计（覆盖普通设计、case-revisions、binding-revisions、batch_plan），并在提交/保存时按指纹条件清理编辑缓冲。 |
| DD-0042-04 | DR-0042-03 | 已落地 | 复用现有 local-python-reader.exe，在 Node 层将布尔锁升级为单一占用对象并计入 documentReads，取消等待进程清理后再解锁，重启按 committing 补挂。 |
| DD-0042-05 | DR-0042-04 / DR-0042-05 | 已落地 | 前端抽出共享项目同步器（切页前 await flush()）+ localStorage 待确认 outbox；AI 助手 Markdown/截图通过自定义请求头原子上传并挂入已选资料。 |

## 当前有效任务

| TK | DR/DD | 状态 | 内容 |
|---|---|---|---|
| TK-0042-01 | DR-0042-01 / DD-0042-01 | 已完成 | 实现后端项目工作台存储与首次迁移模块（workspace-store.mjs）并在 index.mjs 注入最外层 workspaceQueue。 |
| TK-0042-02 | DR-0042-03 / DD-0042-04 | 已完成 | 升级 local-python-reader.mjs 单占用对象、补齐 python-docx-reader.mjs / python-xlsx-reader.mjs 退出等待，在 requirements/manager.mjs、cases/manager.mjs、workbench-window.mjs 打通异步读取、取消释放、后台自动挂载与重启对账。 |
| TK-0042-03 | DR-0042-02 / DD-0042-02 / DD-0042-03 | 已完成 | 在 requirements-routes.mjs、app.mjs、case-assistant/manager.mjs 与 requirements/manager.mjs 实现工作台 API、512 KiB 限额、历史只读与 active_design_ids 判定、条件指纹清缓冲及上传请求头原子挂载。 |
| TK-0042-04 | DR-0042-04 / DD-0042-05 | 已完成 | 实现前端共享工作台同步器（workspace-sync.js）与共享本机读取横幅，扩展 api.js/requirements-api.js/app.js 及 app.mjs 静态白名单，并将 AI 用例助手（case-assistant.js）改造为单实例工作台与显式重置。 |
| TK-0042-05 | DR-0042-05 / DD-0042-05 | 已完成 | 将旧版需求分析（requirements.js）接入统一工作台同步器、读取横幅、分批计划恢复与重置，补齐全套测试并在正式 4322 重启验收。 |

## 当前有效验证项

| VT | DR | 状态 | 内容 | 当前证据 |
|---|---|---|---|---|
| VT-0042-01 | DR-0042-01 / DR-0042-02 | 已通过 | 后端单项目工作台存储、首次迁移（含 source_refs[].snapshot_id）、GET 只读优先、revision/epoch 冲突、条件清缓冲、历史只读与 active_design_ids、取消勾选生效、忙态拒重置等单元与接口测试。 | node --test workbench/tests/workspace-singleton-store.test.mjs 与 25 文件后端回归（283/283 通过，0 失败，0 跳过）。 |
| VT-0042-02 | DR-0042-03 | 已通过 | 本机文档读取异步状态机、同 request_id 幂等、跨项目/用例导入占锁提示、页面取消等待子进程清理再解锁、提交与取消竞态、离开后自动挂入同 epoch 工作台及重启 committing 对账测试。 | node --test workbench/tests/requirements-local-reads.test.mjs、local-python-reader.test.mjs、python-docx-reader.test.mjs（纳入 283/283 通过）；workbench-window.test.mjs（沙盒外实测 5/5 通过）。 |
| VT-0042-03 | DR-0042-04 / DR-0042-05 | 已通过 | 前端共享同步器（AI↔旧版切页 await flush 串行）、300ms 内 F5 借 outbox 恢复、发送后清 outbox、双标签同/异字段 409 冲突处理、NATIVE_DSH_BUSY 下只读打开、Markdown/截图原子上传挂载及 binding-revisions 跳转测试。 | node --test workbench/tests/workspace-frontend-sync.test.mjs、case-assistant-view.test.mjs、requirements-view.test.mjs 等 22 文件联测（272/272 通过，0 失败，0 跳过）。 |
| VT-0042-04 | DR-0042-01 / DR-0042-02 / DR-0042-03 / DR-0042-04 / DR-0042-05 | 已通过 | 运行 workbench/tests 下与 case-assistant、requirements、local-python-reader、python-docx-reader、python-xlsx-reader、service-restart 相关的既有回归测试（确认均不另起 4322 工作台）。 | 25 文件后端回归 283/283 通过 + 22 文件前后端联测 272/272 通过 + workbench-window.test.mjs 5/5 通过 + incremental-upgrade.test.mjs 13/13 通过，均未另起 4322 实例。 |
| VT-0042-05 | DR-0042-01 / DR-0042-02 / DR-0042-03 / DR-0042-04 / DR-0042-05 | 已通过 | 在唯一正式工作台 http://127.0.0.1:4322/workspace/ 受控重启加载改动，保持原数据与模型配置，通过真实浏览器完成刷新/切页/新标签状态继承、本机选择跨页展示与取消释放锁、读完自动挂载、显式重置保留历史与资料库端到端验收。 | 正式 4322 受控重启（service-2384d58f -> service-d2e16e94-ee78-44de-b957-b8467460e20b，data_root_sha256 b8914f6d... 不变，workspace-sync.js HTTP 200）。真浏览器在隔离项目 project-8db5b788-64dc-4a10-be87-667e0c771a85 完成 4 阶段全通过：无“新建对话”、输入草稿刷新与 ?view=legacy 双向继承、点击添加本机 Word/Excel 跨页展示并点击“取消本次读取”彻底释锁（reader_owner=FREE, document_reads=0）、重置当前工作台后 epoch 升至 2 且历史对话只读可回看、已上传资料保留，原用户项目 project-79a0af46 零改动。 |

## 人工待确认项

- [ ] 无阻塞项；按 AGENTS.md 约定当前未自动 git commit/push，待用户确认后续是否提交。

## 本轮禁止实现内容

- 不得另起端口或影子工作台替代 4322；不得自动 commit/push；不得改动用户真实项目 project-79a0af46-b2cd-4e12-9e4d-2abc2182861b。
