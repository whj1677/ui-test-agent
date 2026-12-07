<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0046 验证

## Schema

- schema: ai-engineering-context/req-package-v1

## 验证项

| VT | DR | 确认状态 | 执行状态 | 验证项 | 证据标准 | 当前证据 | 命令 | 退出码 | 测试数量 | 失败数量 | 跳过数量 | 证据路径 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| VT-0046-01 | DR-0046-01 | 用户明确确认 | 集成测试通过 | 配置文件只保存地址、账号与周期。401 仅重登一次。 | 共用同一份 TAP 日志。各行测试数量不累加。 | 命令：node --test --test-reporter=tap workbench/tests/codegate-linkage.test.mjs workbench/tests/api.test.mjs workbench/tests/batches.test.mjs workbench/tests/case-review-lifecycle.test.mjs workbench/tests/case-assistant-manager.test.mjs workbench/tests/report.test.mjs workbench/tests/native-report.test.mjs workbench/tests/native-console-view.test.mjs workbench/tests/report-navigation.test.mjs；退出码：0；测试数量：133；失败数量：0；跳过数量：0；证据：docs/requirements/REQ-0046-codegate-linkage/verification.log | node --test --test-reporter=tap workbench/tests/codegate-linkage.test.mjs workbench/tests/api.test.mjs workbench/tests/batches.test.mjs workbench/tests/case-review-lifecycle.test.mjs workbench/tests/case-assistant-manager.test.mjs workbench/tests/report.test.mjs workbench/tests/native-report.test.mjs workbench/tests/native-console-view.test.mjs workbench/tests/report-navigation.test.mjs | 0 | 133 | 0 | 0 | docs/requirements/REQ-0046-codegate-linkage/verification.log |
| VT-0046-02 | DR-0046-02 | 用户明确确认 | 集成测试通过 | 上传 UTF-8 需求快照。按来源片段反推引用。冲突保留双方内容。 PRD 拉取挂入工作区。单条和批量确认先校验版本，只有 aligned 回执更新本地基准。无待复核和缺口时立即撤去提醒。 | 共用同一份 TAP 日志。各行测试数量不累加。 | 命令：运行 verification_environment.commands 中的 M3/M4 核心套件命令；退出码：0；测试数量：562；失败数量：0；跳过数量：0；证据：docs/requirements/REQ-0046-codegate-linkage/m3-m4-verification.log | 运行 verification_environment.commands 中的 M3/M4 核心套件命令 | 0 | 562 | 0 | 0 | docs/requirements/REQ-0046-codegate-linkage/m3-m4-verification.log |
| VT-0046-03 | DR-0046-03 | 用户明确确认 | 集成测试通过 | 原地升版保留历史，补例按目标条目登记，自动同步后恢复对齐。缺失条目排除 PRD-GLOBAL、已删除和已停用用例的覆盖。批量补例按有效步骤引用关联目标条目，无法映射时沿用本轮目标。原地修订保留原条目关联。 Word 表格按行引用，读取默认 300 段，超过 20 张插图提示截断。一般暂存 5–8 条，差异修订仍限一条。失败轮次保留合格暂存草稿；草稿编辑保留来源。 | 六个指定测试文件合计计数一次。 | 命令：运行 verification_environment.commands 中的 M3/M4 核心套件命令；退出码：0；测试数量：562；失败数量：0；跳过数量：0；证据：docs/requirements/REQ-0046-codegate-linkage/m3-m4-verification.log | 运行 verification_environment.commands 中的 M3/M4 核心套件命令 | 0 | 562 | 0 | 0 | docs/requirements/REQ-0046-codegate-linkage/m3-m4-verification.log |
| VT-0046-04 | DR-0046-04 | 用户明确确认 | 集成测试通过 | 可选择已有批次或新建批次，拒绝混合项目快照并传递旧 PRD 冲突。 前端任务与复跑记录被测版本。与批次共用冻结 PRD 混版检查。同一 PRD 的任务快照支持回传。动作步骤无需实测值；步骤覆盖完整、断言有实测值且有原始媒体时回放降级不改变通过统计。 | 共用同一份 TAP 日志。各行测试数量不累加。 | 命令：运行 verification_environment.commands 中的 M3/M4 核心套件命令；退出码：0；测试数量：562；失败数量：0；跳过数量：0；证据：docs/requirements/REQ-0046-codegate-linkage/m3-m4-verification.log | 运行 verification_environment.commands 中的 M3/M4 核心套件命令 | 0 | 562 | 0 | 0 | docs/requirements/REQ-0046-codegate-linkage/m3-m4-verification.log |
| VT-0046-05 | DR-0046-05 | 用户明确确认 | 集成测试通过 | 4322 真实浏览器测试连接并登录到 Mock 服务，项目卡片可打开。 专用登录会话验证后停留在入口，支持配置的后端 API 与 WebSocket。审批提示内可打开 DSH。1440×900 首屏可见用例，核对人可复用，助手支持按原指令重试。 | 共用同一份 TAP 日志。各行测试数量不累加。 | 命令：运行 verification_environment.commands 中的 M3/M4 核心套件命令；退出码：0；测试数量：562；失败数量：0；跳过数量：0；证据：docs/requirements/REQ-0046-codegate-linkage/m3-m4-verification.log | 运行 verification_environment.commands 中的 M3/M4 核心套件命令 | 0 | 562 | 0 | 0 | docs/requirements/REQ-0046-codegate-linkage/m3-m4-verification.log |

## 本轮命令与环境

- 工作目录：D:\01_项目\ui-test-agent
- 命令：node --test --test-reporter=tap workbench/tests/codegate-linkage.test.mjs workbench/tests/api.test.mjs workbench/tests/batches.test.mjs workbench/tests/case-review-lifecycle.test.mjs workbench/tests/case-assistant-manager.test.mjs workbench/tests/report.test.mjs workbench/tests/native-report.test.mjs workbench/tests/native-console-view.test.mjs workbench/tests/report-navigation.test.mjs
- 命令：node --test --test-concurrency=1 --test-reporter=tap workbench/tests/auth-browser-page.test.mjs workbench/tests/auth-concurrency.test.mjs workbench/tests/auth-login-preflight.test.mjs workbench/tests/auth-session-request-policy.test.mjs workbench/tests/auth-session.test.mjs workbench/tests/case-assistant-dsh.test.mjs workbench/tests/case-assistant-json-recovery.test.mjs workbench/tests/case-assistant-manager.test.mjs workbench/tests/case-assistant-output.test.mjs workbench/tests/case-assistant-source-support.test.mjs workbench/tests/case-assistant-view.test.mjs workbench/tests/case-review-lifecycle.test.mjs workbench/tests/codegate-linkage.test.mjs workbench/tests/native-console-view.test.mjs workbench/tests/native-dsh-browser-bridge.test.mjs workbench/tests/native-dsh-client.test.mjs workbench/tests/native-dsh-console.test.mjs workbench/tests/native-dsh-drafts.test.mjs workbench/tests/native-dsh-evidence.test.mjs workbench/tests/native-dsh-executor.test.mjs workbench/tests/native-dsh-host-lock.test.mjs workbench/tests/native-dsh-log-safety.test.mjs workbench/tests/native-dsh-manager.test.mjs workbench/tests/native-dsh-registration-mode.test.mjs workbench/tests/native-dsh-reruns.test.mjs workbench/tests/native-dsh-runtime.test.mjs workbench/tests/native-dsh-transcript.test.mjs workbench/tests/native-dsh-ui-routes.test.mjs workbench/tests/native-dsh-workspace-runtime.test.mjs workbench/tests/native-report.test.mjs workbench/tests/native-task-report-classification.test.mjs workbench/tests/project-test-progress.test.mjs workbench/tests/python-docx-reader.test.mjs workbench/tests/report-context-usability.test.mjs workbench/tests/report-layout.test.mjs workbench/tests/report-navigation.test.mjs workbench/tests/report-preview-csp.test.mjs workbench/tests/report-project-latest-view.test.mjs workbench/tests/report-project-latest.test.mjs workbench/tests/report-record-readability.test.mjs workbench/tests/requirements-documents.test.mjs
- 命令：node --test --test-concurrency=1 workbench/tests/report.test.mjs workbench/tests/office-reader.test.mjs workbench/tests/project-auth-targets.test.mjs workbench/tests/project-target-access.test.mjs workbench/tests/development-auth-binding.test.mjs workbench/tests/requirements-embedded-images.test.mjs workbench/tests/requirements-images.test.mjs
- 命令：cd workbench && npm run test:official
- 环境：Windows，Node.js 26，CODEGATE_TEST_OFFICIAL=1。Mock CodeGate HTTP 服务使用回环地址；工作台仅在 4322 监听。

## 结论

- 133 项通过，0 失败、0 跳过。
- 当前进程的 Windows CurrentUser DPAPI 系统探针失败。原生凭据拒绝保存且无密码落盘已验证，真实用户配置文件下的加解密成功往返待验证。
- 正式浏览器验证范围为连接设置、Mock 登录和项目联动入口。助手生成使用受控模型替身，业务服务使用 Mock CodeGate。
- 状态同步成功。仓库级证据采集和上下文检查受既有 delivery_scope.json 所选旧需求及其缺失基线阻塞，未通过正式交付门禁。
- 2026-12-07，M3/M4 核心及相关套件 41 个文件、562 项全部通过。另 7 个文件补测报告、Office、项目授权与资料图片，61 项全部通过。合计 623 项，0 失败、0 跳过。单独运行 CodeGate 的 17 项已计入核心套件。
- 正式 4322 实例通过 4 项只读检查。Edge 在 1440×900 下首条用例底部为 889.83 px。原生单用例报告正确预选对应运行；已绑定项目的影响弹窗可打开。通过正式前端与模拟响应验证旧 PRD 禁确认、批量按钮数量及横幅消隐。CodeGate 写入与模型异常通过受控替身验证。
