<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0043 验证

## Schema

- schema: ai-engineering-context/req-package-v1

## 验证项

| VT | DR | 确认状态 | 执行状态 | 验证项 | 证据标准 | 当前证据 | 命令 | 退出码 | 测试数量 | 失败数量 | 跳过数量 | 证据路径 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| VT-0043-01 | DR-0043-01 / DR-0043-02 / DR-0043-03 | 用户已确认计划 | 已通过 | 用例助手原生 DSH 0.2.0-rc.2 单测与集成测试（配置组合与 dump-config 校验、guard 强依赖与精确 5 工具白名单、spill 禁用大输出不截断、stdin 传参、每轮 DSH_HOME 含只读文件清理、json-recovery 兼容、QUOTA/AUTH/spawn 诊断采集与脱敏 UI 文案）。 | 真实 node --test 命令、退出码 0、通过数与失败数。 | node --test workbench/tests/case-assistant-*.test.mjs workbench/tests/dsh-skill-isolation.test.mjs（7 文件 117/117 通过，0 失败，0 跳过）。 | - | - | - | - | - | - |
| VT-0043-02 | DR-0043-01 / DR-0043-02 | 用户已确认计划 | 已通过 | 既有旧 harness 隔离与回归测试（dsh-skill-isolation.test.mjs、case-assistant-manager/output/source-support/view 等），确认不动 harness-probe 且历史对话/草稿/旧建例链路无回归。 | 真实 node --test 命令、退出码 0 与通过统计。 | dsh-skill-isolation.test.mjs 与全部 case-assistant/requirements 回归通过（117/117 及合并后 283/283 后端 + 272/272 前后端），git status 确认 harness-probe/ 0 改动。 | - | - | - | - | - | - |
| VT-0043-03 | DR-0043-04 | 用户已确认计划 | 已通过 | 统一轻量增量补丁包单测与临时克隆目录端到端演练（从 0.1.1-native.20261118.assistant-transfer 克隆目录执行：升级检查 -> 应用升级 -> verify-portable.mjs 通过 -> 模拟 PREPARED 中断回滚恢复 -> 正常回退 -> verify-portable.mjs 通过，验证 $' 字符零损坏与原数据保留）。 | 真实命令、退出码 0、补丁 ZIP 路径与体积、verify-portable JSON 输出。 | node --test workbench/tests/incremental-upgrade.test.mjs（13/13 通过，含旧 office-docx-read-v1 7 项与新 PREPARED/COMMITTED/stale-lock/literal-$' 6 项）。产出 artifacts/UITestAgent-Patch-NativeCaseAssistant.zip（386,908 字节，SHA-256 ec6ba039c9569681d575a52b4b1cfd0e4c94d848f9004450f069f38e4b4049bf）。在 0.1.1-native.20261118.assistant-transfer 完整克隆目录演练全通过：运行中拦截 UPGRADE_WORKBENCH_RUNNING -> check READY_TO_UPGRADE (27 files) -> UPGRADED (+native-ca.1) -> mcp-session.mjs 字面量 $' 完好 -> verify-portable 通过（54,673 文件） -> 幂等重跑 ALREADY_CURRENT -> ROLLED_BACK (27 files) -> verify-portable 恢复原始 54,671 文件与原 source_sha256。 | - | - | - | - | - | - |
| VT-0043-04 | DR-0043-01 / DR-0043-02 / DR-0043-03 | 用户已确认计划 | 已通过 | 正式工作台 http://127.0.0.1:4322/workspace/ 重启加载与端到端实测（含原生 DSH 用例助手可用态、隔离启动与真实发送/图片读取、草稿编辑、转入用例库、Excel 导出及与 REQ-0042 合并后的全流程回归）。 | 正式 4322 /api/health 状态、真实模型轮次记录与真浏览器交互验证记录，保留原 fresh25-b 数据与配置。 | 正式 4322 受控重启为 service-d2e16e94-ee78-44de-b957-b8467460e20b（原 fresh25-b 数据根指纹不变，case_assistant/native_dsh 均 available）。在隔离项目 project-8db5b788-64dc-4a10-be87-667e0c771a85 执行 1 轮已授权真实 DeepSeek 对话（turn-3d3265ac-6fde-4799-bea0-57b49755e1c3）：status=COMPLETED、engine=dsh-native、native_dsh_version=0.2.0-rc.2、耗时 46.6s、exit_code=0、context_read=true、source_segments_read=2、images_read=1（order-approval-ui.png）、生成 2 条 UI/BACKEND 用例；草稿保存（rev 0->1）、转入项目用例库（case-43a98c9d-...）、UI/BACKEND Excel 导出（10,625B / 10,498B 有效 xlsx）及每轮 DSH_HOME 清理（0 残留）全通过。 | - | - | - | - | - | - |

## 本轮命令与环境

- 工作目录：d:\01_项目\ui-test-agent
- 命令：node --test workbench/tests/case-assistant-*.test.mjs workbench/tests/dsh-skill-isolation.test.mjs（117/117）
- 命令：node --test workbench/tests/incremental-upgrade.test.mjs（13/13）
- 命令：python workbench/scripts/package-workspace-upgrade.py --baseline "C:\Users\demo-user\AppData\Local\UITestAgent\program" --output artifacts/UITestAgent-Patch-NativeCaseAssistant.zip
- 命令：临时克隆目录升级/verify-portable/幂等/回退演练
- 命令：正式 4322 受控重启 + 1 轮真实原生 DSH 多模态对话 + 真浏览器 UI 验收
- 环境：Windows x64, Node.js >= 22, 内置 @deepseek-ai/dsh@0.2.0-rc.2, 正式入口 http://127.0.0.1:4322/workspace/（实例 service-d2e16e94-ee78-44de-b957-b8467460e20b）

## 结论

- 全部 4 项验证（VT-0043-01 至 VT-0043-04）已执行并通过；统一轻量增量补丁包 artifacts/UITestAgent-Patch-NativeCaseAssistant.zip（386,908 字节）已构建并完成真实克隆演练。当前按 AGENTS.md 保留本地未提交状态，待用户确认。
