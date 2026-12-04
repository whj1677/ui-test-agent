<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0042 用户需求

## 原始输入

> 需求助手有个问题，每次进去后再界面操作了什么后续进去就找不到了，一个项目只能有一个实例，应该每次进去都继承状态（附截图：AI 用例助手页面报 REQUIREMENT_LOCAL_READER_BUSY）。用户补充确认：1) 每项目固定唯一 1 个助手实例，取消“新对话”，仅保留显式重置/清空；2) 后端全量持久化工作台态，刷新/换标签/重开窗口都完整继承；3) 本机文档选择/读取后台保留，重进可见状态并提供取消按钮，读完自动挂回本项目；4) AI 用例助手与旧版需求分析（?view=legacy）两套入口统一改造，并与 REQ-0043 合并打包为面向 0.1.1-native.20261118.assistant-transfer 的统一轻量增量升级包。

## 结构化理解

| UN | 状态 | 目标 | 约束 | 成功标准 |
|---|---|---|---|---|
| UN-0042-01 | 已确认 | 将同一项目的 AI 用例助手与旧版需求分析统一为单项目唯一工作台实例，后端全量持久化工作台态，并使本机 Word/Excel 选择与读取支持跨页恢复、页面取消及读完自动挂载。 | 兼容正式工作台 fresh25-b 存量多对话/多设计数据且不静默删除历史资产与资料库；遵循单入口 4322 规则；优先复用现有 local-python-reader.exe；不自动 commit/push。 | 离开、刷新、换标签或重开窗口回到任一入口均完整继承当前项目工作态；本机选择窗在后台等待时重进可见状态且可取消释放锁，读完自动挂回本项目已选资料；显式重置清空当前工作态并保留历史只读与资料库。 |

## 已确认事实

- 截图对应 AI 用例助手（#/projects/:id/requirements），与旧版需求分析（?view=legacy）共用项目资料库与同一本机读取器锁。
- 现网本机读取原在 local-python-reader.mjs 持有进程级 reading 布尔锁且未按项目暴露阶段/取消接口，现已升级为单一占用对象并纳入 documentReads。
- app.mjs 在 nativeDshManager 运行期间会拦截所有非 GET 写请求返回 409 NATIVE_DSH_BUSY，页面入口已改为 GET /workspace 只读优先并按需 POST /workspace/open。
- 旧版已确认需求用例修订（case-revisions）和协议冲突修订（binding-revisions）及分批计划（batch_plan）均纳入 active_design_ids 可写判定。
- 本轮与 REQ-0043 合并交付至正式 4322 工作台与同一轻量增量升级补丁包 artifacts/UITestAgent-Patch-NativeCaseAssistant.zip。

## 推断与待确认

- 已在正式 4322 真浏览器实测点击“添加本机 Word/Excel”后跨页到 ?view=legacy 并点击“取消本次读取”，原生选择窗与锁彻底释放（reader_owner 恢复 FREE，document_reads 归 0），无需重编 local-python-reader.exe。企业透明加密 WPS/Word 实机自动挂载仍以离线单测覆盖为主，未在第二台加密电脑实测。
