<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0042 验证

## Schema

- schema: ai-engineering-context/req-package-v1

## 验证项

| VT | DR | 确认状态 | 执行状态 | 验证项 | 证据标准 | 当前证据 | 命令 | 退出码 | 测试数量 | 失败数量 | 跳过数量 | 证据路径 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| VT-0042-01 | DR-0042-01 / DR-0042-02 | 用户已确认计划 | 已通过 | 后端单项目工作台存储、首次迁移（含 source_refs[].snapshot_id）、GET 只读优先、revision/epoch 冲突、条件清缓冲、历史只读与 active_design_ids、取消勾选生效、忙态拒重置等单元与接口测试。 | node --test 命令、退出码 0、零跳过及断言覆盖统计 | node --test workbench/tests/workspace-singleton-store.test.mjs 与 25 文件后端回归（283/283 通过，0 失败，0 跳过）。 | - | - | - | - | - | - |
| VT-0042-02 | DR-0042-03 | 用户已确认计划 | 已通过 | 本机文档读取异步状态机、同 request_id 幂等、跨项目/用例导入占锁提示、页面取消等待子进程清理再解锁、提交与取消竞态、离开后自动挂入同 epoch 工作台及重启 committing 对账测试。 | node --test 命令、退出码 0、全量通过日志 | node --test workbench/tests/requirements-local-reads.test.mjs、local-python-reader.test.mjs、python-docx-reader.test.mjs（纳入 283/283 通过）；workbench-window.test.mjs（沙盒外实测 5/5 通过）。 | - | - | - | - | - | - |
| VT-0042-03 | DR-0042-04 / DR-0042-05 | 用户已确认计划 | 已通过 | 前端共享同步器（AI↔旧版切页 await flush 串行）、300ms 内 F5 借 outbox 恢复、发送后清 outbox、双标签同/异字段 409 冲突处理、NATIVE_DSH_BUSY 下只读打开、Markdown/截图原子上传挂载及 binding-revisions 跳转测试。 | node --test 前端/模块测试命令、退出码 0、通过统计 | node --test workbench/tests/workspace-frontend-sync.test.mjs、case-assistant-view.test.mjs、requirements-view.test.mjs 等 22 文件联测（272/272 通过，0 失败，0 跳过）。 | - | - | - | - | - | - |
| VT-0042-04 | DR-0042-01 / DR-0042-02 / DR-0042-03 / DR-0042-04 / DR-0042-05 | 用户已确认计划 | 已通过 | 运行 workbench/tests 下与 case-assistant、requirements、local-python-reader、python-docx-reader、python-xlsx-reader、service-restart 相关的既有回归测试（确认均不另起 4322 工作台）。 | 实际测试命令、退出码与逐文件通过统计（注明本机透明加密环境既有限制） | 25 文件后端回归 283/283 通过 + 22 文件前后端联测 272/272 通过 + workbench-window.test.mjs 5/5 通过 + incremental-upgrade.test.mjs 13/13 通过，均未另起 4322 实例。 | - | - | - | - | - | - |
| VT-0042-05 | DR-0042-01 / DR-0042-02 / DR-0042-03 / DR-0042-04 / DR-0042-05 | 用户已确认计划 | 已通过 | 在唯一正式工作台 http://127.0.0.1:4322/workspace/ 受控重启加载改动，保持原数据与模型配置，通过真实浏览器完成刷新/切页/新标签状态继承、本机选择跨页展示与取消释放锁、读完自动挂载、显式重置保留历史与资料库端到端验收。 | 4322 /api/health 实例指纹、真实浏览器操作验证记录与截图/状态核对 | 正式 4322 受控重启（service-2384d58f -> service-d2e16e94-ee78-44de-b957-b8467460e20b，data_root_sha256 b8914f6d... 不变，workspace-sync.js HTTP 200）。真浏览器在隔离项目 project-8db5b788-64dc-4a10-be87-667e0c771a85 完成 4 阶段全通过：无“新建对话”、输入草稿刷新与 ?view=legacy 双向继承、点击添加本机 Word/Excel 跨页展示并点击“取消本次读取”彻底释锁（reader_owner=FREE, document_reads=0）、重置当前工作台后 epoch 升至 2 且历史对话只读可回看、已上传资料保留，原用户项目 project-79a0af46 零改动。 | - | - | - | - | - | - |

## 本轮命令与环境

- 工作目录：d:\01_项目\ui-test-agent
- 命令：node --test workbench/tests/workspace-singleton-store.test.mjs workbench/tests/requirements-local-reads.test.mjs workbench/tests/workspace-frontend-sync.test.mjs（纳入 25 文件后端 283/283 与 22 文件前后端 272/272 回归）
- 命令：node --test workbench/tests/workbench-window.test.mjs（5/5）
- 命令：workbench/scripts/start-workbench.ps1 -Restart（于原 4322 入口受控重启）
- 命令：正式 4322 真浏览器 4 阶段 UI 验收（隔离项目 project-8db5b788-64dc-4a10-be87-667e0c771a85）
- 环境：唯一正式工作台：http://127.0.0.1:4322/workspace/（实例 service-d2e16e94-ee78-44de-b957-b8467460e20b，数据根 fresh25-b，data_root_sha256 b8914f6d57a0ff5f4fb22290b29e856648d8372a5b17dc22eb471886ce6eaf49）

## 结论

- 全部 5 项验证（VT-0042-01 至 VT-0042-05）已执行并通过；改动已合并编入面向 0.1.1-native.20261118.assistant-transfer 的轻量增量补丁包 artifacts/UITestAgent-Patch-NativeCaseAssistant.zip 并通过克隆目录升级/校验/回退演练。当前保留本地未提交状态（按 AGENTS.md 不自动 commit/push）。
