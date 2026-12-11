# 更新日志

[English](CHANGELOG.md) | 简体中文

## 0.0.1 — 2026-12-11

首次作为面向所有智能体宿主的统一插件发布，取代原先位于 `~/.pi/agent/local/mcp-pool`、仅支持 pi 的 mcp-pool。

### 新增

- 统一的插件目录 `~/.agents/plugins/mcp-pool`，由 pi（带扩展和技能的包）、Codex（`[mcp_servers]` 条目和技能链接）、Claude Code（带 MCP 服务器和技能的插件）以及 Antigravity（带 `mcp_config.json` 的原生插件）加载。
- `mcp-pool install`、`uninstall` 和 `doctor`：部署插件，向已安装的每个宿主注册，并报告各宿主的加载方式。
- `mcp-pool migrate` 从仅支持 pi 的版本导入账号池、登录凭据、统计和工具缓存；之后可用 `--remove-legacy` 删除其文件。
- 与宿主无关的数据目录 `~/.config/mcp-pool`（`$MCP_POOL_HOME`），保存 `config.json`、`auth.json` 和 `state.json`。
- 启动脚本会自行查找 Node.js，宿主以精简的 `PATH` 启动 MCP 服务器时也能运行。
- 新的账号池字段 `provider`（计费模型）和 `exposure`（pi）；pi 扩展为每个已配置的账号池注册一个 MCP 服务器。
- 服务器使用缓存的工具列表立即响应 `initialize`，在后台刷新，并在第一个账号登录后通知工具列表变化。

### 变更

- 不再依赖已安装的 pi：`@earendil-works/pi-mcp` 1.9.1 的 MCP 客户端和 OAuth 代码已打包到 `vendor/pi-mcp.mjs`，跨进程文件锁也改为内置实现。
- 命令行提示统一为英文。

### 说明

- 迁移会把登录凭据从 `~/.pi/agent/mcp-auth.json` 复制出来；执行 `--remove-legacy` 后只有新的存储保留它们。不要把 `auth.json` 复制到其他机器：一台机器刷新令牌会让另一台退出登录。
