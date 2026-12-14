<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0047 当前状态

- 需求标题：用例导入支持多步操作共用最终预期

## 元数据

- 需求状态：已实现，工程回归与正式 4322 合成用例验证通过
- 治理分级：G2
- 当前版本：1
- 最后更新：2026-12-14

## 当前有效用户需求

| UN | 状态 | 内容 |
|---|---|---|
| UN-0047-01 | 已确认 | 导入多步操作时只写最终预期即可，不必为中间操作逐一补结果。 |

## 当前有效开发需求

| DR | 状态 | 内容 |
|---|---|---|
| DR-0047-01 | 已实现 | 普通 Excel 和 CSV 按用例识别一条最终预期，保留原有按行对应方式。 |
| DR-0047-02 | 已实现 | 让测试人员能在预览前选择对应方式，在预览和内容核对时看清哪些操作共用最终预期。 |
| DR-0047-03 | 已实现 | 支持最终结果本身跨多行的用例。 |
| DR-0047-04 | 已实现 | 保持用例导出、回导和现有项目的兼容性。 |

## 当前有效设计

| DD | DR | 状态 | 内容 |
|---|---|---|---|
| DD-0047-01 | DR-0047-01 | 已实现 | 自动模式识别单行或仅填在末个动作位置的预期。将完整操作和最终预期存为同一个检查点，原表字段独立保留。 |
| DD-0047-02 | DR-0047-02 | 已实现 | 用工作表级选择器控制解析，在预览、正文、编辑和核对时并排展示操作与最终预期。 |
| DD-0047-03 | DR-0047-03 | 已实现 | 预览冻结请求的 expected_mode。明确映射的最终预期列在自动模式下按整格解析，逐步模式优先遵循用户选择。 |
| DD-0047-04 | DR-0047-04 | 已实现 | 仅新分组的根来源记录 FINAL。导出单组用例直接写原动作和预期，旧快照仍沿用原编号规则。 |

## 当前有效任务

| TK | DR/DD | 状态 | 内容 |
|---|---|---|---|
| TK-0047-01 | DR-0047-01 / DD-0047-01 | 已完成 | 实现工作表解析、导入预览参数、检查点保存及边界回归。 |
| TK-0047-02 | DR-0047-02 / DD-0047-02 | 已完成 | 更新导入流程、正文查看与编辑、批量核对和下载模板，验证真实 Excel 入口。 |
| TK-0047-03 | DR-0047-03 / DD-0047-03 | 已完成 | 验证多行 CSV 的自动、逐步、最终三种解释及重新预览、保存、刷新后的文本。 |
| TK-0047-04 | DR-0047-04 / DD-0047-04 | 已完成 | 验证 Excel 与 JSON 往返、原项目内容以及配置和数据根保持。 |

## 当前有效验证项

| VT | DR | 状态 | 内容 | 当前证据 |
|---|---|---|---|---|
| VT-0047-01 | DR-0047-01 | 集成测试通过 | 验证混合表格、保真、确认状态、重复与冲突、模板、界面及建例输入。 | 命令：node --test --test-concurrency=1 --test-reporter=tap workbench/tests/case-python-xlsx.test.mjs workbench/tests/case-content-review.test.mjs workbench/tests/case-upload-snapshot.test.mjs workbench/tests/requirements-export.test.mjs workbench/tests/case-import-source-isolation.test.mjs workbench/tests/project-case-build-input.test.mjs workbench/tests/case-script-package.test.mjs workbench/tests/case-import-view.test.mjs workbench/tests/case-review-lifecycle.test.mjs workbench/tests/case-editor-return.test.mjs workbench/tests/case-return-context.test.mjs workbench/tests/ui-current-seven-regression.test.mjs workbench/tests/error-messages.test.mjs；退出码：0；测试数量：111；失败数量：0；跳过数量：0；证据：workbench/qa/20261214-final-expected/regression.log |
| VT-0047-02 | DR-0047-02 | 集成测试通过 | 在正式 4322 通过浏览器下载模板，经本机窗口读取两条合成用例，切换映射并完成入库、编辑查看、核对和刷新。 | 命令：node workbench/qa/20261214-final-expected/official.mjs native；退出码：0；测试数量：1；失败数量：0；跳过数量：0；证据：workbench/qa/20261214-final-expected/native.log |
| VT-0047-03 | DR-0047-03 | 集成测试通过 | 在正式 4322 验证三步操作与两行最终结果能完整导入并确认。 | 命令：node workbench/qa/20261214-final-expected/official.mjs multiline；退出码：0；测试数量：1；失败数量：0；跳过数量：0；证据：workbench/qa/20261214-final-expected/multiline.log |
| VT-0047-04 | DR-0047-04 | 集成测试通过 | 正式 4322 读回用例并导出两种格式，两种回导预览均为两条重复、零新增、零待澄清。 | 命令：node workbench/qa/20261214-final-expected/official.mjs verify；退出码：0；测试数量：1；失败数量：0；跳过数量：0；证据：workbench/qa/20261214-final-expected/verify.log |

## 人工待确认项

- [ ] 用户原始文件的实际列名、换行布局及业务含义可在使用时核对。

## 本轮禁止实现内容

- 不得伪造中间结果、沿用历史实际结果作预期、自动确认缺失内容或悄悄改写已存用例。
