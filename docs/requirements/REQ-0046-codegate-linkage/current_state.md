<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0046 当前状态

- 需求标题：CodeGate 阶段 C 双向联动

## 元数据

- 需求状态：已实现，工程验证完成，真实环境验收待确认
- 治理分级：G2
- 当前版本：2
- 最后更新：2026-12-04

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

## 当前有效设计

| DD | DR | 状态 | 内容 |
|---|---|---|---|
| DD-0046-01 | DR-0046-01 | 已实现 | 连接与凭据 |
| DD-0046-02 | DR-0046-02 | 已实现 | PRD 与用例同步 |
| DD-0046-03 | DR-0046-03 | 已实现 | 助手修订与补例 |
| DD-0046-04 | DR-0046-04 | 已实现 | 报告回传 |
| DD-0046-05 | DR-0046-05 | 已实现 | 工作台界面与验收 |

## 当前有效任务

| TK | DR/DD | 状态 | 内容 |
|---|---|---|---|
| TK-0046-01 | DR-0046-01 / DD-0046-01 | 已实现 | Windows 使用当前用户 DPAPI，其他平台只使用内存凭据。账号或地址变化后重新认证。 |
| TK-0046-02 | DR-0046-02 / DD-0046-02 | 已实现 | 项目内单独记录需求绑定、条目索引、乐观锁与提醒。 |
| TK-0046-03 | DR-0046-03 / DD-0046-03 | 已实现 | 发送旧用例、条目差异和当前确认版资料，沿用草稿检查与人工确认。 项目卡片和影响弹窗共用缺失条目列表，转入后分别显示新增与原地修订数量。 |
| TK-0046-04 | DR-0046-04 / DD-0046-04 | 已实现 | 执行时冻结需求、用例版本与条目关联，上传轻量结构化快照。 |
| TK-0046-05 | DR-0046-05 / DD-0046-05 | 已实现 | 顶栏连接、项目卡片、影响处理、用例徽章和报告详情接入正式工作台。 |

## 当前有效验证项

| VT | DR | 状态 | 内容 | 当前证据 |
|---|---|---|---|---|
| VT-0046-01 | DR-0046-01 | 集成测试通过 | 配置文件只保存地址、账号与周期。401 仅重登一次。 | 命令：node --test --test-reporter=tap workbench/tests/codegate-linkage.test.mjs workbench/tests/api.test.mjs workbench/tests/batches.test.mjs workbench/tests/case-review-lifecycle.test.mjs workbench/tests/case-assistant-manager.test.mjs workbench/tests/report.test.mjs workbench/tests/native-report.test.mjs workbench/tests/native-console-view.test.mjs workbench/tests/report-navigation.test.mjs；退出码：0；测试数量：133；失败数量：0；跳过数量：0；证据：docs/requirements/REQ-0046-codegate-linkage/verification.log |
| VT-0046-02 | DR-0046-02 | 集成测试通过 | 上传 UTF-8 需求快照。按来源片段反推引用。冲突保留双方内容。 | 命令：node --test --test-reporter=tap workbench/tests/codegate-linkage.test.mjs workbench/tests/api.test.mjs workbench/tests/batches.test.mjs workbench/tests/case-review-lifecycle.test.mjs workbench/tests/case-assistant-manager.test.mjs workbench/tests/report.test.mjs workbench/tests/native-report.test.mjs workbench/tests/native-console-view.test.mjs workbench/tests/report-navigation.test.mjs；退出码：0；测试数量：133；失败数量：0；跳过数量：0；证据：docs/requirements/REQ-0046-codegate-linkage/verification.log |
| VT-0046-03 | DR-0046-03 | 集成测试通过 | 原地升版保留历史，补例按目标条目登记，自动同步后恢复对齐。缺失条目排除 PRD-GLOBAL、已删除和已停用用例的覆盖。批量补例按有效步骤引用关联目标条目，无法映射时沿用本轮目标。原地修订保留原条目关联。 | 命令：node --test workbench/tests/codegate-linkage.test.mjs workbench/tests/case-assistant-dsh.test.mjs workbench/tests/case-assistant-manager.test.mjs workbench/tests/case-assistant-view.test.mjs workbench/tests/case-assistant-output.test.mjs workbench/tests/case-assistant-json-recovery.test.mjs；退出码：0；测试数量：121；失败数量：0；跳过数量：0；证据：docs/requirements/REQ-0046-codegate-linkage/assistant-linkage-verification.log |
| VT-0046-04 | DR-0046-04 | 集成测试通过 | 可选择已有批次或新建批次，拒绝混合项目快照并传递旧 PRD 冲突。 | 命令：node --test --test-reporter=tap workbench/tests/codegate-linkage.test.mjs workbench/tests/api.test.mjs workbench/tests/batches.test.mjs workbench/tests/case-review-lifecycle.test.mjs workbench/tests/case-assistant-manager.test.mjs workbench/tests/report.test.mjs workbench/tests/native-report.test.mjs workbench/tests/native-console-view.test.mjs workbench/tests/report-navigation.test.mjs；退出码：0；测试数量：133；失败数量：0；跳过数量：0；证据：docs/requirements/REQ-0046-codegate-linkage/verification.log |
| VT-0046-05 | DR-0046-05 | 集成测试通过 | 4322 真实浏览器测试连接并登录到 Mock 服务，项目卡片可打开。 | 命令：node --test --test-reporter=tap workbench/tests/codegate-linkage.test.mjs workbench/tests/api.test.mjs workbench/tests/batches.test.mjs workbench/tests/case-review-lifecycle.test.mjs workbench/tests/case-assistant-manager.test.mjs workbench/tests/report.test.mjs workbench/tests/native-report.test.mjs workbench/tests/native-console-view.test.mjs workbench/tests/report-navigation.test.mjs；退出码：0；测试数量：133；失败数量：0；跳过数量：0；证据：docs/requirements/REQ-0046-codegate-linkage/verification.log |

## 人工待确认项

- [ ] 真实 Windows 用户配置文件和业务 CodeGate 的连接由实际联调确认。

## 本轮禁止实现内容

- 轮询改写 project.json、将同步元数据混入用例正文、回传时用最新 PRD 补填历史快照。
