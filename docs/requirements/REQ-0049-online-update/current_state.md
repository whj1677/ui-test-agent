<!-- generated from requirement.source.json; do not edit directly -->
# REQ-0049 当前状态

- 需求标题：测试工作台分层在线升级、覆盖清理与一键发版

## 元数据

- 需求状态：已实现，部分验证
- 治理分级：G3
- 当前版本：1
- 最后更新：2026-12-15

## 当前有效用户需求

| UN | 状态 | 内容 |
|---|---|---|
| UN-0049-01 | 已确认 | 测试工作台分层在线升级、覆盖清理与一键发版 |

## 当前有效开发需求

| DR | 状态 | 内容 |
|---|---|---|
| DR-0049-01 | 已确认 | 受管退出和试启动 |
| DR-0049-02 | 已确认 | 本机更新与前端入口 |
| DR-0049-03 | 已确认 | 分层构建、覆盖清理和发版 |

## 当前有效设计

| DD | DR | 状态 | 内容 |
|---|---|---|---|
| DD-0049-01 | DR-0049-01 | 已确认 | 复用重启准入和排空，单独处理更新退出。 |
| DD-0049-02 | DR-0049-02 | 已确认 | 比较构建号、兼容标识和底座哈希，下载进程退出后再交接。 |
| DD-0049-03 | DR-0049-03 | 已确认 | 缓存已验证底座，独立生成应用层与安装器，用共享升级器执行清理。 |

## 当前有效任务

| TK | DR/DD | 状态 | 内容 |
|---|---|---|---|
| TK-0049-01 | DR-0049-01 / DD-0049-01 | 已实现，验证已记录 | 接入启动参数、父进程标识、试启动和健康检查。 |
| TK-0049-02 | DR-0049-02 / DD-0049-02 | 已实现，验证已记录 | 接入更新管理器、路由白名单、对话框与结果提示。 |
| TK-0049-03 | DR-0049-03 / DD-0049-03 | 已实现，验证已记录 | 接入分层清单、缓存、安装器、旧清单兼容和发布脚本。 |

## 当前有效验证项

| VT | DR | 状态 | 内容 | 当前证据 |
|---|---|---|---|---|
| VT-0049-01 | DR-0049-01 | 集成测试通过 | #11、#12 验证真实 IPC 进程链和内存路由的令牌、进程监控及原地提交。 | 命令：node --test workbench/tests/windows-installer.test.mjs workbench/tests/online-update.test.mjs；退出码：0；测试数量：16；失败数量：0；跳过数量：0；证据：docs/requirements/REQ-0049-online-update/verification.log |
| VT-0049-02 | DR-0049-02 | 集成测试通过 | #13、#14 验证开发态门控、静态资源、真实下载、空闲交接计划及结果确认。 | 命令：node --test workbench/tests/windows-installer.test.mjs workbench/tests/online-update.test.mjs；退出码：0；测试数量：16；失败数量：0；跳过数量：0；证据：docs/requirements/REQ-0049-online-update/verification.log |
| VT-0049-03 | DR-0049-03 | 集成测试通过 | #10、#16 和安装器契约测试验证分层内容、强校验、清理、保护路径及快捷方式配置。 | 命令：node --test workbench/tests/windows-installer.test.mjs workbench/tests/online-update.test.mjs；退出码：0；测试数量：16；失败数量：0；跳过数量：0；证据：docs/requirements/REQ-0049-online-update/verification.log |

## 人工待确认项

- [ ] 实机连续升级与失败回滚留到正式安装版验证，本轮未推送版本。

## 本轮禁止实现内容

- 不得替换用户的其他改动、跳过 verifyPortable、强杀旧工作台或启动第二个工作台。
