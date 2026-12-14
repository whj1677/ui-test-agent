<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0047 验证

## Schema

- schema: ai-engineering-context/req-package-v1

## 验证项

| VT | DR | 确认状态 | 执行状态 | 验证项 | 证据标准 | 当前证据 | 命令 | 退出码 | 测试数量 | 失败数量 | 跳过数量 | 证据路径 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| VT-0047-01 | DR-0047-01 | 已确认 | 集成测试通过 | 验证混合表格、保真、确认状态、重复与冲突、模板、界面及建例输入。 | 真实 TAP 汇总，失败及跳过均为零。 | 命令：node --test --test-concurrency=1 --test-reporter=tap workbench/tests/case-python-xlsx.test.mjs workbench/tests/case-content-review.test.mjs workbench/tests/case-upload-snapshot.test.mjs workbench/tests/requirements-export.test.mjs workbench/tests/case-import-source-isolation.test.mjs workbench/tests/project-case-build-input.test.mjs workbench/tests/case-script-package.test.mjs workbench/tests/case-import-view.test.mjs workbench/tests/case-review-lifecycle.test.mjs workbench/tests/case-editor-return.test.mjs workbench/tests/case-return-context.test.mjs workbench/tests/ui-current-seven-regression.test.mjs workbench/tests/error-messages.test.mjs；退出码：0；测试数量：111；失败数量：0；跳过数量：0；证据：workbench/qa/20261214-final-expected/regression.log | node --test --test-concurrency=1 --test-reporter=tap workbench/tests/case-python-xlsx.test.mjs workbench/tests/case-content-review.test.mjs workbench/tests/case-upload-snapshot.test.mjs workbench/tests/requirements-export.test.mjs workbench/tests/case-import-source-isolation.test.mjs workbench/tests/project-case-build-input.test.mjs workbench/tests/case-script-package.test.mjs workbench/tests/case-import-view.test.mjs workbench/tests/case-review-lifecycle.test.mjs workbench/tests/case-editor-return.test.mjs workbench/tests/case-return-context.test.mjs workbench/tests/ui-current-seven-regression.test.mjs workbench/tests/error-messages.test.mjs | 0 | 111 | 0 | 0 | workbench/qa/20261214-final-expected/regression.log |
| VT-0047-02 | DR-0047-02 | 已确认 | 集成测试通过 | 在正式 4322 通过浏览器下载模板，经本机窗口读取两条合成用例，切换映射并完成入库、编辑查看、核对和刷新。 | 正式入口的独立场景完成全部断言，保留运行日志和项目内容核对结果。 | 命令：node workbench/qa/20261214-final-expected/official.mjs native；退出码：0；测试数量：1；失败数量：0；跳过数量：0；证据：workbench/qa/20261214-final-expected/native.log | node workbench/qa/20261214-final-expected/official.mjs native | 0 | 1 | 0 | 0 | workbench/qa/20261214-final-expected/native.log |
| VT-0047-03 | DR-0047-03 | 已确认 | 集成测试通过 | 在正式 4322 验证三步操作与两行最终结果能完整导入并确认。 | 正式入口的独立场景完成全部断言，保留运行日志和项目内容核对结果。 | 命令：node workbench/qa/20261214-final-expected/official.mjs multiline；退出码：0；测试数量：1；失败数量：0；跳过数量：0；证据：workbench/qa/20261214-final-expected/multiline.log | node workbench/qa/20261214-final-expected/official.mjs multiline | 0 | 1 | 0 | 0 | workbench/qa/20261214-final-expected/multiline.log |
| VT-0047-04 | DR-0047-04 | 已确认 | 集成测试通过 | 正式 4322 读回用例并导出两种格式，两种回导预览均为两条重复、零新增、零待澄清。 | 正式入口的独立场景完成全部断言，保留运行日志和项目内容核对结果。 | 命令：node workbench/qa/20261214-final-expected/official.mjs verify；退出码：0；测试数量：1；失败数量：0；跳过数量：0；证据：workbench/qa/20261214-final-expected/verify.log | node workbench/qa/20261214-final-expected/official.mjs verify | 0 | 1 | 0 | 0 | workbench/qa/20261214-final-expected/verify.log |

## 本轮命令与环境

- 工作目录：项目根目录
- 命令：node --test --test-concurrency=1 --test-reporter=tap workbench/tests/case-python-xlsx.test.mjs workbench/tests/case-content-review.test.mjs workbench/tests/case-upload-snapshot.test.mjs workbench/tests/requirements-export.test.mjs workbench/tests/case-import-source-isolation.test.mjs workbench/tests/project-case-build-input.test.mjs workbench/tests/case-script-package.test.mjs workbench/tests/case-import-view.test.mjs workbench/tests/case-review-lifecycle.test.mjs workbench/tests/case-editor-return.test.mjs workbench/tests/case-return-context.test.mjs workbench/tests/ui-current-seven-regression.test.mjs workbench/tests/error-messages.test.mjs
- 命令：node workbench/qa/20261214-final-expected/official.mjs prepare
- 命令：node workbench/qa/20261214-final-expected/official.mjs native
- 命令：node workbench/qa/20261214-final-expected/official.mjs csv
- 命令：node workbench/qa/20261214-final-expected/official.mjs multiline
- 命令：node workbench/qa/20261214-final-expected/official.mjs verify
- 命令：node workbench/scripts/verify-official-workbench.mjs --output workbench/qa/20261214-final-expected/official-service.json
- 环境：Windows，Node.js v26.13.1，Python 3.12.10，Microsoft Edge，唯一正式入口 http://127.0.0.1:4322/workspace/。

## 结论

- 111 项工程检查通过，0 失败、0 跳过。正式工作台合成 Excel、CSV、内容确认、编辑查看、刷新、回导和归档后重启均完成。
- 本次不调用模型，不执行被测系统业务，不打包发布。原始反馈表未提供，未验证实际业务文件。
