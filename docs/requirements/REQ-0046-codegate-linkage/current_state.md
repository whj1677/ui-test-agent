<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0046 当前状态

- 需求标题：CodeGate 阶段 C 双向联动

## 元数据

- 需求状态：Batch A 已实现，专项与正式 4322 验证通过，全量回归未通过
- 治理分级：G2
- 当前版本：5
- 最后更新：2026-12-08

## 当前有效用户需求

| UN | 状态 | 内容 |
|---|---|---|
| UN-0046-01 | 用户明确确认 | 本机工作台与 CodeGate 在需求、用例、修订及运行结果之间双向同步。 |

## 当前有效开发需求

| DR | 状态 | 内容 |
|---|---|---|
| DR-0046-01 | 已实现 | Windows 使用当前用户 DPAPI，其他平台只使用内存凭据。账号或地址变化后重新认证。 |
| DR-0046-02 | 已实现 | 项目内单独记录需求绑定、条目索引、乐观锁与提醒。 |
| DR-0046-03 | 已实现 | 发送旧用例、条目差异和当前确认版资料，沿用草稿检查与人工确认。 |
| DR-0046-04 | 已实现 | 执行时冻结需求、用例版本与条目关联，上传轻量结构化快照。 |
| DR-0046-05 | 已实现 | 顶栏连接、项目卡片、影响处理、用例徽章和报告详情接入正式工作台。 |
| DR-0046-06 | 已实现 | DSH 权限独立持久化，默认完全权限。空闲时停止受管 Host 并清理连接，忙时在任务结束后切换。 |

## 当前有效设计

| DD | DR | 状态 | 内容 |
|---|---|---|---|
| DD-0046-01 | DR-0046-01 | 已实现 | 连接与凭据 |
| DD-0046-02 | DR-0046-02 | 已实现 | PRD 与用例同步 |
| DD-0046-03 | DR-0046-03 | 已实现 | 助手修订与补例 |
| DD-0046-04 | DR-0046-04 | 已实现 | 报告回传 |
| DD-0046-05 | DR-0046-05 | 已实现 | 工作台界面与验收 |
| DD-0046-06 | DR-0046-06 | 已实现 | 独立的 DSH 设置与任务级权限 |

## 当前有效任务

| TK | DR/DD | 状态 | 内容 |
|---|---|---|---|
| TK-0046-01 | DR-0046-01 / DD-0046-01 | 已实现 | Windows 使用当前用户 DPAPI，其他平台只使用内存凭据。账号或地址变化后重新认证。 |
| TK-0046-02 | DR-0046-02 / DD-0046-02 | 已实现 | 项目内单独记录需求绑定、条目索引、乐观锁与提醒。 提醒仅跟踪确认版 PRD 更新、待复核用例和同步冲突。缺失条目单独展示，关闭提醒按变更身份去重。 |
| TK-0046-03 | DR-0046-03 / DD-0046-03 | 已实现 | 发送旧用例、条目差异和当前确认版资料，沿用草稿检查与人工确认。 项目卡片和影响弹窗共用缺失条目列表，转入后分别显示新增与原地修订数量。 |
| TK-0046-04 | DR-0046-04 / DD-0046-04 | 已实现 | 执行时冻结需求、用例版本与条目关联，上传轻量结构化快照。 列表、详情、生成响应和实际上传统一检查范围、冻结身份、混版及当前登录与绑定地址。 |
| TK-0046-05 | DR-0046-05 / DD-0046-05 | 已实现 | 顶栏连接、项目卡片、影响处理、用例徽章和报告详情接入正式工作台。 同步菜单收纳于顶栏。固定范围支持生成后直接打开上传弹窗。暗翡翠主题最后加载，保留离线报告纸面。 |
| TK-0046-06 | DR-0046-06 / DD-0046-06 | 已实现 | DSH 权限独立持久化，默认完全权限。空闲时停止受管 Host 并清理连接，忙时在任务结束后切换。 |

## 当前有效验证项

| VT | DR | 状态 | 内容 | 当前证据 |
|---|---|---|---|---|
| VT-0046-01 | DR-0046-01 | 集成测试通过 | 配置文件只保存地址、账号与周期。401 仅重登一次。 | 命令：node --test --test-reporter=tap workbench/tests/codegate-linkage.test.mjs workbench/tests/api.test.mjs workbench/tests/batches.test.mjs workbench/tests/case-review-lifecycle.test.mjs workbench/tests/case-assistant-manager.test.mjs workbench/tests/report.test.mjs workbench/tests/native-report.test.mjs workbench/tests/native-console-view.test.mjs workbench/tests/report-navigation.test.mjs；退出码：0；测试数量：133；失败数量：0；跳过数量：0；证据：docs/requirements/REQ-0046-codegate-linkage/verification.log |
| VT-0046-02 | DR-0046-02 | 集成测试通过 | 上传 UTF-8 需求快照。按来源片段反推引用。冲突保留双方内容。 PRD 拉取挂入工作区。单条和批量确认先校验版本，只有 aligned 回执更新本地基准。 提醒仅跟踪确认版 PRD 更新、待复核用例和同步冲突。缺失条目单独展示，关闭提醒按变更身份去重。 | 命令：node --test --test-concurrency=1 --test-reporter=tap workbench/tests/codegate-linkage.test.mjs workbench/tests/native-dsh-client.test.mjs workbench/tests/native-dsh-runtime.test.mjs workbench/tests/native-dsh-manager.test.mjs workbench/tests/native-dsh-reruns.test.mjs workbench/tests/report-navigation.test.mjs workbench/tests/native-dsh-ui-routes.test.mjs；退出码：0；测试数量：208；失败数量：0；跳过数量：0；证据：docs/requirements/REQ-0046-codegate-linkage/batch-a-verification.log |
| VT-0046-03 | DR-0046-03 | 集成测试通过 | 原地升版保留历史，补例按目标条目登记，自动同步后恢复对齐。缺失条目排除 PRD-GLOBAL、已删除和已停用用例的覆盖。批量补例按有效步骤引用关联目标条目，无法映射时沿用本轮目标。原地修订保留原条目关联。 Word 表格按行引用，读取默认 300 段，超过 20 张插图提示截断。一般暂存 5–8 条，差异修订仍限一条。失败轮次保留合格暂存草稿；草稿编辑保留来源。 | 命令：运行 verification_environment.commands 中的 M3/M4 核心套件命令；退出码：0；测试数量：562；失败数量：0；跳过数量：0；证据：docs/requirements/REQ-0046-codegate-linkage/m3-m4-verification.log |
| VT-0046-04 | DR-0046-04 | 集成测试通过 | 可选择已有批次或新建批次，拒绝混合项目快照并传递旧 PRD 冲突。 前端任务与复跑记录被测版本。与批次共用冻结 PRD 混版检查。同一 PRD 的任务快照支持回传。动作步骤无需实测值；步骤覆盖完整、断言有实测值且有原始媒体时回放降级不改变通过统计。 列表、详情、生成响应和实际上传统一检查范围、冻结身份、混版及当前登录与绑定地址。 | 命令：node --test --test-concurrency=1 --test-reporter=tap workbench/tests/codegate-linkage.test.mjs workbench/tests/native-dsh-client.test.mjs workbench/tests/native-dsh-runtime.test.mjs workbench/tests/native-dsh-manager.test.mjs workbench/tests/native-dsh-reruns.test.mjs workbench/tests/report-navigation.test.mjs workbench/tests/native-dsh-ui-routes.test.mjs；退出码：0；测试数量：208；失败数量：0；跳过数量：0；证据：docs/requirements/REQ-0046-codegate-linkage/batch-a-verification.log |
| VT-0046-05 | DR-0046-05 | 集成测试通过 | 4322 真实浏览器测试连接并登录到 Mock 服务，项目卡片可打开。 专用登录会话验证后停留在入口，支持配置的后端 API 与 WebSocket。审批提示内可打开 DSH。1440×900 首屏可见用例，核对人可复用，助手支持按原指令重试。 同步菜单收纳于顶栏。固定范围支持生成后直接打开上传弹窗。暗翡翠主题最后加载，保留离线报告纸面。 | 命令：node --test --test-concurrency=1 --test-reporter=tap workbench/tests/codegate-linkage.test.mjs workbench/tests/native-dsh-client.test.mjs workbench/tests/native-dsh-runtime.test.mjs workbench/tests/native-dsh-manager.test.mjs workbench/tests/native-dsh-reruns.test.mjs workbench/tests/report-navigation.test.mjs workbench/tests/native-dsh-ui-routes.test.mjs；退出码：0；测试数量：208；失败数量：0；跳过数量：0；证据：docs/requirements/REQ-0046-codegate-linkage/batch-a-verification.log |
| VT-0046-06 | DR-0046-06 | 集成测试通过 | 按实际 Host 区分三种状态，派发前用官方命令对齐历史会话并回读。任何失败均阻断派发。 | 命令：node --test --test-concurrency=1 --test-reporter=tap workbench/tests/codegate-linkage.test.mjs workbench/tests/native-dsh-client.test.mjs workbench/tests/native-dsh-runtime.test.mjs workbench/tests/native-dsh-manager.test.mjs workbench/tests/native-dsh-reruns.test.mjs workbench/tests/report-navigation.test.mjs workbench/tests/native-dsh-ui-routes.test.mjs；退出码：0；测试数量：208；失败数量：0；跳过数量：0；证据：docs/requirements/REQ-0046-codegate-linkage/batch-a-verification.log |
| VT-0046-07 | DR-0046-03 / DR-0046-05 / DR-0046-06 | 集成测试通过 | 同一 PRD 下的重新预审、本地编辑或提交前并发更新均可拦截过期草稿，拒绝时保留用例库内容和版本。核对任务用例范围、报告行内上传、DSH 权限提示和 PRD 缺口展示。 | 命令：node --test --test-reporter=tap workbench/tests/codegate-linkage.test.mjs workbench/tests/frontend-ux-fixes.test.mjs workbench/tests/workspace-merged-view.test.mjs workbench/tests/native-dsh-runtime.test.mjs workbench/tests/project-test-progress.test.mjs workbench/tests/report-navigation.test.mjs workbench/tests/case-assistant-manager.test.mjs workbench/tests/case-review-lifecycle.test.mjs；退出码：0；测试数量：160；失败数量：0；跳过数量：0；证据：docs/requirements/REQ-0046-codegate-linkage/review-polish-verification.log |

## 人工待确认项

- [ ] 真实 Windows 用户配置文件和业务 CodeGate 的连接由实际联调确认。

## 本轮禁止实现内容

- 轮询改写 project.json、将同步元数据混入用例正文、回传时用最新 PRD 补填历史快照。
