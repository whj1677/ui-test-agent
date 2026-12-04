<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0042 任务

| TK | 关联 DR/DD | 状态 | 任务 | 验证入口 |
|---|---|---|---|---|
| TK-0042-01 | DR-0042-01 / DD-0042-01 | 已完成 | 实现后端项目工作台存储与首次迁移模块（workspace-store.mjs）并在 index.mjs 注入最外层 workspaceQueue。 | VT-0042-01 |
| TK-0042-02 | DR-0042-03 / DD-0042-04 | 已完成 | 升级 local-python-reader.mjs 单占用对象、补齐 python-docx-reader.mjs / python-xlsx-reader.mjs 退出等待，在 requirements/manager.mjs、cases/manager.mjs、workbench-window.mjs 打通异步读取、取消释放、后台自动挂载与重启对账。 | VT-0042-02 |
| TK-0042-03 | DR-0042-02 / DD-0042-02 / DD-0042-03 | 已完成 | 在 requirements-routes.mjs、app.mjs、case-assistant/manager.mjs 与 requirements/manager.mjs 实现工作台 API、512 KiB 限额、历史只读与 active_design_ids 判定、条件指纹清缓冲及上传请求头原子挂载。 | VT-0042-01 / VT-0042-04 |
| TK-0042-04 | DR-0042-04 / DD-0042-05 | 已完成 | 实现前端共享工作台同步器（workspace-sync.js）与共享本机读取横幅，扩展 api.js/requirements-api.js/app.js 及 app.mjs 静态白名单，并将 AI 用例助手（case-assistant.js）改造为单实例工作台与显式重置。 | VT-0042-03 / VT-0042-05 |
| TK-0042-05 | DR-0042-05 / DD-0042-05 | 已完成 | 将旧版需求分析（requirements.js）接入统一工作台同步器、读取横幅、分批计划恢复与重置，补齐全套测试并在正式 4322 重启验收。 | VT-0042-03 / VT-0042-04 / VT-0042-05 |

任务状态必须反映真实进度；需求未确认时不得标记为已完成。
