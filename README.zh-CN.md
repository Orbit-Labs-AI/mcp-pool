# mcp-pool

[English](README.md) | 简体中文

> **本仓库已归档。** MCP Pool 现在在 [Orbit-Labs-AI/Orbit-Tools](https://github.com/Orbit-Labs-AI/Orbit-Tools/tree/main/MCP/mcp-pool)（`MCP/mcp-pool`）中开发和发布，并保留了这里的历史。请用 `npx @orbit-labs-ai/mcp-pool@latest install` 安装当前版本。

[![npm](https://img.shields.io/npm/v/@orbit-labs-ai/mcp-pool)](https://www.npmjs.com/package/@orbit-labs-ai/mcp-pool)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node.js 22.19+](https://img.shields.io/badge/node-%3E%3D22.19-339933)

mcp-pool 把同一个远程 MCP 服务的多个账号放到一个本地 MCP 服务器后面。每次工具调用都交给当前最合适的账号；遇到限流、额度耗尽或登录过期时，自动换下一个账号重试。它内置 [Exa](https://exa.ai) 和 [Tavily](https://tavily.com) 两个账号池，安装一次即可同时用于四个智能体宿主：**pi**、**Codex**、**Claude Code** 和 **Antigravity（agy）**。

## 功能

- **负载均衡。** `least-spend` 让各账号的花费保持同步（Exa 按美元，Tavily 按 credits）；当每个账号都有余额或预算时，改为让剩余额度同步。`least-in-flight-rr` 选择进行中调用最少的账号，再按权重轮询。进行中的调用会预占预计花费，因此并行调用会自然分散。
- **故障切换与冷却。** HTTP 429 和限流提示让账号冷却 `cooldownSeconds`（120 秒）；额度和账单错误冷却 `quotaCooldownSeconds`（30 分钟）；登录被拒的账号在重新登录前不再使用。参数错误等客户端错误直接返回给调用方，不会换账号重试。
- **花费统计。** 服务器报告的费用按账号和工具记录；没有报告时使用计费公式或估算。同一个 Exa `agent_run` 的多次轮询只计费一次，Tavily 按批次取整的 credits 也会对账。
- **指定账号与亲和性。** 每个工具都多了一个可选参数 `account`，用于把一次调用固定到某个账号。Exa `agent_run` 的轮询和后续调用会回到发起它的账号。
- **共享状态。** 所有宿主和进程共用同一份配置、同一个凭据库和同一组统计。新登录的账号或修改后的配置无需重启即可生效。
- **状态工具。** 每个账号池会额外提供 `<pool>_pool_status`（例如 `exa_pool_status`），报告策略、账号、花费、冷却和重复登录。

## 各宿主如何加载

插件目录 `~/.agents/plugins/mcp-pool` 是唯一的安装副本，各宿主通过各自的配置指向它：

| 宿主 | 注册方式 | MCP 服务器 | 附加内容 |
| --- | --- | --- | --- |
| pi | `~/.pi/agent/settings.json` 中的本地包（`pi install`） | 由扩展注册的 `exa`、`tavily` | `/mcp-pool` 命令、`mcp-pool` 技能 |
| Codex | `~/.codex/config.toml` 中的 `[mcp_servers.exa]` 和 `[mcp_servers.tavily]` | `exa`、`tavily` | 技能链接到 `~/.codex/skills/mcp-pool` |
| Claude Code | 当 `CLAUDE_CODE_PLUGIN_DIRS` 包含 `~/.agents/plugins` 时作为插件 `mcp-pool@inline` 加载；否则注册为用户级服务器 | `plugin:mcp-pool:exa`、`plugin:mcp-pool:tavily` | `mcp-pool` 技能（插件模式） |
| Antigravity | 通过 `~/.gemini/config/plugins.json` 发现的原生插件（`plugin.json`、`mcp_config.json`） | `mcp-pool_exa`、`mcp-pool_tavily` | `mcp-pool` 技能 |

~~~mermaid
flowchart LR
  pi[pi] --> L["bin/mcp-pool serve &lt;pool&gt;"]
  codex[Codex] --> L
  claude[Claude Code] --> L
  agy[Antigravity] --> L
  L --> B[负载均衡器]
  B --> S[("~/.config/mcp-pool<br/>配置、登录凭据、统计")]
  B --> A1[账号 1] --> U[远程 MCP 服务器]
  B --> A2[账号 2] --> U
  B --> A3[账号 N] --> U
~~~

## 环境要求

- macOS 或 Linux。
- Node.js 22.19 或更高版本。启动脚本会在 `PATH` 和常见安装位置中查找 Node.js，因此从桌面应用启动的宿主也能使用；可以用 `MCP_POOL_NODE` 指定路径。
- 至少安装 pi、Codex、Claude Code、Antigravity 之一。未安装的宿主会被跳过。

本包没有 npm 依赖：[`@earendil-works/pi-mcp`](https://github.com/earendil-works/pi/tree/main/packages/mcp) 的 MCP 客户端和 OAuth 代码已打包在 `vendor/pi-mcp.mjs` 中。

## 安装

~~~sh
npx @orbit-labs-ai/mcp-pool install
~~~

`install` 会把本包复制到 `~/.agents/plugins/mcp-pool`，把 `~/.local/bin/mcp-pool` 链接到其启动脚本，并向找到的每个宿主注册。命令是幂等的：更新后再运行一次即可。重启正在运行的智能体会话（pi 中也可以用 `/reload`）后插件生效。

- `--hosts pi,codex,claude,agy` 只处理指定宿主；`--dry-run` 只显示计划，不做任何修改。
- `--plugin-home <dir>`（或 `MCP_POOL_PLUGIN_HOME`）安装到其他目录。
- 从源码安装：`git clone https://github.com/Orbit-Labs-AI/mcp-pool ~/.agents/plugins/mcp-pool`，然后运行 `~/.agents/plugins/mcp-pool/bin/mcp-pool install`。源码检出目录会被原地使用，永远不会被覆盖。

`mcp-pool doctor` 显示已安装的版本、数据目录以及各宿主的加载方式。

## 快速上手

~~~sh
mcp-pool login exa                 # 登录第一个账号（"primary"）
mcp-pool login exa work --no-browser   # 第二个账号：在无痕窗口中打开链接
mcp-pool login tavily --all        # 登录所有尚未登录的 Tavily 账号
mcp-pool status                    # 账号、花费、冷却状态
mcp-pool test                      # 逐个连接已登录账号
~~~

登录通过浏览器中的 OAuth 完成。`--no-browser` 只打印授权链接，适合 SSH 会话和第二个账号：请在无痕窗口中打开，以免重复授权同一个账号。在 SSH 会话中，可以把浏览器跳转后的 `http://127.0.0.1:…` 地址粘贴回终端。如果两个槽位登录到同一身份，mcp-pool 会发出警告。

在 pi 中，`/mcp-pool` 会打开菜单，可查看状态、登录账号、切换策略和管理账号。

## 命令

| 命令 | 用途 |
| --- | --- |
| `mcp-pool status [pool] [--sync] [--json]` | 显示账号、花费、冷却和身份；`--sync` 先刷新远程余额 |
| `mcp-pool sync [pool]` | 刷新远程团队名称和实时余额 |
| `mcp-pool login <pool> [account...] [--all] [--parallel] [--force] [--no-browser] [--callback-port <port>] [--timeout <sec>]` | 登录账号；新的名字会新增账号 |
| `mcp-pool logout <pool> <account>` | 删除账号的令牌 |
| `mcp-pool remove <pool> <account>` | 删除账号及其令牌 |
| `mcp-pool enable \| disable <pool> <account>` | 启用或停用账号 |
| `mcp-pool weight <pool> <account> <1-100>` | 轮询和花费均衡使用的权重 |
| `mcp-pool add-key <pool> <account> (--env <VAR> \| --keychain <service>) [--mode header\|bearer\|query]` | 添加 API Key 账号 |
| `mcp-pool strategy <pool> <least-spend\|least-in-flight-rr>` | 切换策略 |
| `mcp-pool set-budget <pool> <account> <amount\|clear>` | 设置按余额均衡时使用的预算 |
| `mcp-pool set-spend <pool> <account> <amount>` | 校准已记录的花费 |
| `mcp-pool test [pool] [account]` | 连接已登录账号并报告失败 |
| `mcp-pool reset-stats [pool]` | 清空计数、花费和冷却 |
| `mcp-pool install \| uninstall \| doctor` | 安装、移除或检查各宿主的注册 |
| `mcp-pool migrate [--from <dir>] [--overwrite] [--remove-legacy]` | 从早期仅支持 pi 的 mcp-pool 导入 |
| `mcp-pool paths` | 打印数据和插件路径 |
| `mcp-pool serve <pool>` | 宿主启动的 stdio MCP 服务器 |

## 配置

数据保存在 `$MCP_POOL_HOME`，默认是 `~/.config/mcp-pool`（设置了 `$XDG_CONFIG_HOME` 时为 `$XDG_CONFIG_HOME/mcp-pool`）：

| 文件 | 内容 |
| --- | --- |
| `config.json` | 账号池和账号。第一次修改时创建；在此之前使用内置的 Exa 和 Tavily 账号池 |
| `auth.json` | OAuth 令牌和客户端状态（权限 600）。不要复制到其他机器：一台机器刷新令牌会使另一台的令牌失效 |
| `state.json` | 统计、冷却、轮询游标和 `agent_run` 亲和性 |
| `cache/<pool>-tools.json` | 最近一次的工具列表，服务器启动时无需等待网络 |

`config.json` 示例：

~~~json
{
  "version": 1,
  "pools": {
    "exa": {
      "url": "https://mcp.exa.ai/mcp?tools=web_search_exa,web_fetch_exa,web_search_advanced_exa,agent_run",
      "strategy": "least-spend",
      "cooldownSeconds": 120,
      "quotaCooldownSeconds": 1800,
      "timeoutSeconds": 900,
      "accounts": [
        { "name": "primary", "authServer": "exa", "enabled": true, "weight": 1 },
        { "name": "work", "authServer": "exa-work", "enabled": true, "weight": 2, "budget": 20 }
      ]
    }
  }
}
~~~

账号池字段：`url`（必填）、`provider`（`exa` 或 `tavily`；默认取账号池名称，决定使用哪种计费模型）、`description`、`strategy`、`cooldownSeconds`、`quotaCooldownSeconds`、`timeoutSeconds`、`balanceRefreshSeconds`、`oauth`（登录设置，例如 `clientRegistration`、`clientName`、`callbackPort`、`scope`）以及 `exposure`（仅 pi 使用：`codemode`、`deferred`、`direct` 或 `hidden`）。

账号字段：`name`、`authServer`（凭据键；`primary` 默认为账号池名称，其他账号默认为 `<pool>-<account>`）、`enabled`、`weight`、`budget` 和 `authType`（`oauth` 或 `api-key`）。API Key 账号从 `apiKeyEnv` 或 macOS 钥匙串条目 `keychainService` 读取密钥，按 `apiKeyMode`（`header`、`bearer` 或 `query`）发送。可选的实时余额：Tavily 使用 `usageApiKeyEnv` 或 `usageKeychainService` 调用 `/usage`；Exa 使用 `balanceApiKeyEnv` 或 `balanceKeychainService` 提供团队管理服务密钥。

环境变量：`MCP_POOL_HOME`、`MCP_POOL_PLUGIN_HOME`、`MCP_POOL_NODE`，以及宿主位置 `PI_CODING_AGENT_DIR`、`CODEX_HOME`、`CLAUDE_CONFIG_DIR` 和 `CLAUDE_CODE_PLUGIN_DIRS`。

## 隐私与网络访问

- mcp-pool 只连接 `config.json` 中的 MCP 服务器及其 OAuth 授权服务器；在配置了相应密钥时，还会访问 Tavily 的 `/usage` API 和 Exa 的团队管理 API。Exa 团队名称使用账号自己的令牌从 `api.exa.ai` 获取。
- 令牌只保存在本机的 `auth.json` 中。工具调用和结果原样经过 mcp-pool，只会移除 `account` 参数并添加 `_meta.pool*` 字段。
- 为了让已有登录继续有效，OAuth 使用 pi 公开的客户端元数据文档（<https://pi.dev/oauth>）标识自己。在账号池上设置 `"oauth": { "clientRegistration": "dcr", "clientName": "mcp-pool" }` 即可改为注册独立的客户端，此后账号需要重新登录。
- 日志写入宿主的 MCP 日志（stderr），只包含账号名和工具名，从不包含令牌。

## 从仅支持 pi 的 mcp-pool 迁移

早期版本位于 `~/.pi/agent`（`mcp-pool.json`、`mcp-auth.json`、`local/mcp-pool`）。当 `config.json` 尚不存在时，`mcp-pool install` 会导入其中的账号池、登录凭据、统计和工具缓存。随后 `mcp-pool migrate --remove-legacy` 会从 `mcp-auth.json` 中删除已迁移的登录凭据（其他条目保留），并删除旧文件、旧启动脚本，以及 pi `mcp.json` 中启动旧脚本的 `exa` 和 `tavily` 条目。

## 开发

~~~sh
npm test          # 单元、账号池、stdio 服务器和安装测试（不联网，不产生付费调用）
npm run check     # 检查所有脚本和启动脚本的语法、清单文件以及统一的版本号
npm run vendor    # 从固定版本的 @earendil-works/pi-mcp 重新生成 vendor/pi-mcp.mjs
~~~

测试使用本地模拟 MCP 服务器和临时主目录，不会改动你的配置。手动检查时可用 `--plugin-home` 或 `MCP_POOL_HOME` 指定位置。

## 局限

- 仅支持 macOS 和 Linux，不支持 Windows 宿主。
- 只有 Exa 和 Tavily 有计费模型；其他服务每次调用按 1 个单位计。
- 登录需要有人在浏览器中确认授权。
- 没有设置 `CLAUDE_CODE_PLUGIN_DIRS` 时，Claude Code 只会得到用户级 MCP 服务器，没有技能。

## 卸载

~~~sh
mcp-pool uninstall --remove-files
rm -rf ~/.config/mcp-pool    # 账号池、登录凭据和统计
~~~

`uninstall` 会移除各宿主的注册（pi 包、Codex 服务器与技能链接、Claude Code 用户级服务器）以及命令链接；`--remove-files` 还会删除已部署的插件目录（git 检出目录除外）。Antigravity 的 `plugins.json` 条目会保留，因为它可能还列出了其他插件；删除插件目录即可让 mcp-pool 不再加载。

## 许可证

[MIT](LICENSE)。`vendor/pi-mcp.mjs` 打包了 MIT 许可的代码，详见 [vendor/THIRD_PARTY_NOTICES.md](vendor/THIRD_PARTY_NOTICES.md)。
