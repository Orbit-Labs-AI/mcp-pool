# MCP Pool

[English](https://github.com/Orbit-Labs-AI/mcp-pool/blob/main/README.md) | 简体中文

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/Orbit-Labs-AI/mcp-pool/blob/main/LICENSE)
[![npm](https://img.shields.io/npm/v/@orbit-labs-ai/mcp-pool?logo=npm&label=npm)](https://www.npmjs.com/package/@orbit-labs-ai/mcp-pool)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.19-339933?logo=node.js&logoColor=white)](https://nodejs.org/)

让 **Pi**、**Codex**、**Claude Code** 和 **Antigravity（`agy`）** 共用 Exa 和 Tavily 账号。每个宿主为每个账号池启动一个本地 MCP 服务。各服务共用登录信息和花费记录，遇到限流或额度耗尽时可切换账号。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Orbit-Labs-AI/mcp-pool/main/assets/hosts.zh-CN.dark.svg">
  <img alt="Pi、Codex、Claude Code 与 Antigravity 各自运行本地 mcp-pool 服务，共享 ~/.config/mcp-pool 并在多个 Exa 和 Tavily 账号间均衡调度" src="https://raw.githubusercontent.com/Orbit-Labs-AI/mcp-pool/main/assets/hosts.zh-CN.light.svg" width="840">
</picture>

## 安装与首次登录

需要 macOS 或 Linux、Node.js 22.19 或更高版本，以及下表中的至少一个宿主。桌面应用找不到 Node.js 时，可将 `MCP_POOL_NODE` 设为 Node.js 可执行文件的完整路径。

```sh
npx @orbit-labs-ai/mcp-pool@latest install
mcp-pool doctor
mcp-pool login exa      # 如果只用 Tavily，请改为 mcp-pool login tavily
mcp-pool status
```

按浏览器提示授权。要同时使用两个服务，请再运行 `mcp-pool login tavily`。首次安装后重启宿主，Pi 用户也可以执行 `/reload`。升级时重新运行上面的 `npx` 命令并重启 Pi，确保 `/mcp-pool` 也切换到新版。

安装程序会把包复制到 `~/.agents/plugins/mcp-pool`，在 `~/.local/bin/mcp-pool` 未被占用时创建符号链接，并向已安装的宿主注册 `exa` 和 `tavily`。如果终端提示找不到命令，请确认 `~/.local/bin` 位于 `PATH` 中。

在 `install` 后加 `--dry-run` 可预览改动；用 `--hosts pi,codex` 可只安装到指定宿主。插件目录可通过 `--plugin-home <dir>` 或 `MCP_POOL_PLUGIN_HOME` 指定。

Antigravity 会在插件目录的**上级目录**（默认为 `~/.agents/plugins`）中查找插件。如果其中还有你不想让 Antigravity 加载的插件，请为 MCP Pool 选择一个单独的上级目录。

只用 Pi 时也请使用上面的安装命令。直接用 `pi install` 安装 npm 包不会创建共享命令。如果此前已在 Pi 注册 npm 包，请按提示移除该项，再运行上面的 `npx` 命令。

更多 Pi 扩展见 [Orbit in Pi](https://github.com/Orbit-Labs-AI/Orbit-in-Pi)。

从 Pi 专用版升级时，若尚无 `config.json`，安装程序会从 `~/.pi/agent/mcp-pool.json` 导入账号池，从 `~/.pi/agent/mcp-auth.json` 导入相应登录信息。核对无误后再运行 `mcp-pool migrate --remove-legacy`。

| 宿主 | 注册方式 | MCP 服务名 | 附加能力 |
| --- | --- | --- | --- |
| Pi | `~/.pi/agent/settings.json` 本地包 | `exa`、`tavily` | `/mcp-pool` 命令、`mcp-pool` 技能 |
| Codex | `~/.codex/config.toml` 中的 `[mcp_servers.*]` | `exa`、`tavily` | 技能软链至 `~/.codex/skills/mcp-pool` |
| Claude Code | `CLAUDE_CODE_PLUGIN_DIRS` 列出插件目录或其父目录时使用插件，否则注册用户级服务 | 插件：`plugin:mcp-pool:exa`、`plugin:mcp-pool:tavily`；用户级：`exa`、`tavily` | 插件模式下有 `mcp-pool` 技能 |
| Antigravity | 在 `~/.gemini/config/plugins.json` 中登记插件的上级目录 | `mcp-pool_exa`、`mcp-pool_tavily` | `mcp-pool` 技能 |

## 功能

### 按花费均衡并自动避开限流

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Orbit-Labs-AI/mcp-pool/main/assets/failover.zh-CN.dark.svg">
  <img alt="请求在 primary、work 和 team 三条通道间流转：primary 遇到 HTTP 429 冷却 120 秒期间由 work 与 team 接管，work 在独立进程中刷新令牌不掉登录" src="https://raw.githubusercontent.com/Orbit-Labs-AI/mcp-pool/main/assets/failover.zh-CN.light.svg" width="840">
</picture>

- **均衡花费：** `least-spend` 比较各账号每单位权重的花费。若候选账号都有余额或预算，且都知道总额度，则比较已用比例；不知道全部总额度时，比较每单位权重的剩余额度。`least-in-flight-rr` 优先选并发负载最低的账号，再按权重轮转。
- **处理限额：** 限流（HTTP 429）会让账号冷却 `cooldownSeconds`（120 秒），额度耗尽则冷却 `quotaCooldownSeconds`（30 分钟）。自动调度会尝试其他可用账号。如果调用超时但上游可能仍在执行，就不再重发，并按估算费用记账。
- **保护一次性令牌：** `mcp-pool refresh-tokens` 通常在独立进程中运行，宿主退出后仍能保存新令牌。若无法启动该进程，服务会自行刷新。调用最多等 10 秒，之后刷新仍可继续。
- **保持研究任务的账号归属：** Exa Agent 的进度查询和后续请求会交给发起任务的账号，累计费用不重复计算。每个池最多记住最近的 500 个任务，最长保留七天。Exa `agent_run` 和 Tavily 研究工具的超时时间至少为 16 分钟。
- **查看状态或指定账号：** `<pool>_pool_status` 会展示花费、冷却和团队名，不列出账号邮箱。传入 `account` 可以指定账号，失败时不再切换；如果上游工具本身定义了 `account`，该参数仍交给上游。

### 添加和检查账号

```sh
mcp-pool login exa                      # 登录第一个账号（"primary"）
mcp-pool login exa work --no-browser    # 添加第二个账号（在无痕窗口打开链接）
mcp-pool login --all                    # 恢复所有掉线或被拒的账号
mcp-pool status                         # 查看各账号花费、冷却与身份
mcp-pool test                           # 并行测试已启用且已登录的账号
```

通过 SSH 登录或添加第二个账号时，可用 `--no-browser`，在无痕窗口打开授权链接，必要时粘贴跳转后的 `http://127.0.0.1:…` 地址。并行登录多个账号时必须自动回调，不能共用 `--callback-port`，也不能手动粘贴回调地址。

## 命令与设置

### 账号命令

在 Pi 中，`/mcp-pool` 打开菜单，`/mcp-pool help` 列出命令。下表所有账号命令在 Pi 中都使用相同的参数，例如 `/mcp-pool status --json` 和 `/mcp-pool login exa --all`。输入时会提示命令、账号池及账号名。

| 命令 | 说明 |
| --- | --- |
| `mcp-pool status [pool] [--sync] [--json]` | 查看账号、花费、冷却与身份（`--sync` 会先拉取远端实时余额）。 |
| `mcp-pool sync [pool]` | 刷新远端团队名称与实时余额。 |
| `mcp-pool login [pool] [account…] [--all] [--parallel] [--force] [--no-browser] [--callback-port <port>] [--timeout <sec>]` | 登录或新增账号。指定池名，或用 `--all` 恢复未登录或被拒的账号。`--force` 替换已有登录。每个账号默认等 300 秒，最短 15 秒。 |
| `mcp-pool logout <pool> <account>` | 删除本地 OAuth 令牌，不删除外部保存的 API 密钥。 |
| `mcp-pool remove <pool> <account>` | 删除账号及其令牌和统计记录。 |
| `mcp-pool enable <pool> <account>` | 启用账号，同时清除冷却和登录失败标记。 |
| `mcp-pool disable <pool> <account>` | 停用账号，保留账号数据。 |
| `mcp-pool weight <pool> <account> <1-100>` | 设置均衡权重。 |
| `mcp-pool strategy <pool> <least-spend\|least-in-flight-rr>` | 切换池的负载均衡策略。 |
| `mcp-pool add-key <pool> <account> (--env <VAR> \| --keychain <service>) [--mode header\|bearer\|query] [--weight <n>]` | 使用环境变量或 macOS 钥匙串中的 API 密钥。 |
| `mcp-pool set-budget <pool> <account> <amount\|clear>` | 设置或清除调度参考预算，不会强制限制支出。 |
| `mcp-pool set-spend <pool> <account> <amount>` | 校准账号的已记录花费。 |
| `mcp-pool test [pool] [account]` | 并行检查已启用且已登录的账号，报告连接错误。 |
| `mcp-pool reset-stats [pool]` | 清零计数、花费与冷却状态。 |

### 仅限终端

| 命令 | 说明 |
| --- | --- |
| `mcp-pool install [--hosts <list>] [--plugin-home <dir>] [--dry-run] [--force]` | 注册宿主。若目标目录是 Git 工作区，请先移走该目录。`--force` 会删除被替换的目录。 |
| `mcp-pool uninstall [--hosts <list>] [--plugin-home <dir>] [--dry-run] [--remove-files]` | 取消宿主注册，可选择同时删除部署副本。 |
| `mcp-pool doctor [--json] [--plugin-home <dir>]` | 对照 `config.json` 检查所有宿主，有问题时返回退出码 1。 |
| `mcp-pool migrate [--from <dir>] [--overwrite] [--remove-legacy]` | 从旧版 Pi 专用 `mcp-pool` 导入配置和令牌。 |
| `mcp-pool paths` | 打印数据目录与插件部署目录。 |
| `mcp-pool serve <pool>` | 启动供宿主调用的 stdio MCP 服务。 |

### 配置

各宿主应使用同一数据目录。可设置 `MCP_POOL_HOME`，否则使用 `$XDG_CONFIG_HOME/mcp-pool`（通常为 `~/.config/mcp-pool`）。运行 `mcp-pool paths` 核对路径。账号、策略和冷却设置对后续调用生效。增删池或修改宿主超时时间后，重新运行 `mcp-pool install`，并重新加载 Pi。

```json
{
  "version": 1,
  "pools": {
    "exa": {
      "url": "https://mcp.exa.ai/mcp?tools=web_search_exa,web_fetch_exa,web_search_advanced_exa,agent_run",
      "strategy": "least-spend",
      "cooldownSeconds": 120,
      "quotaCooldownSeconds": 1800,
      "accounts": [
        { "name": "primary", "authServer": "exa", "enabled": true, "weight": 1 },
        { "name": "work", "authServer": "exa-work", "enabled": true, "weight": 2, "budget": 20 }
      ]
    }
  }
}
```

- **账号池：** 除本机回环地址外，`url` 必须使用 HTTPS。`provider` 默认为池名。内置 Exa 和 Tavily 池使用 `least-spend`；自定义配置省略 `strategy` 时使用 `least-in-flight-rr`。`timeoutSeconds` 默认为 120 秒（内置 Exa 池设为 900 秒），`balanceRefreshSeconds` 默认为 300 秒。`oauth` 配置登录选项；`exposure` 仅用于 Pi（`codemode`、`deferred`、`direct`、`hidden`）。
- **账号：** 每个 OAuth 账号应使用不同的 `authServer`。`authType` 默认为 `oauth`；`api-key` 从 `apiKeyEnv` 或 `keychainService` 读取密钥。查询余额时，Tavily OAuth 账号可设置 `usageApiKeyEnv` 或 `usageKeychainService`，Exa 团队管理密钥可通过 `balanceApiKeyEnv` 或 `balanceKeychainService` 指定。

## 工作原理

每个宿主通过 stdio 启动 `bin/mcp-pool serve <pool>`。已有工具缓存时，服务可以立即返回列表，五秒后再预热连接。没有缓存时，初始化就会连接上游。

文件锁协调令牌刷新和对 `auth.json`、`state.json` 的写入。统计文件被占用时，更新暂存在内存中，进程崩溃可能导致未保存的更新丢失。状态报告显示当前进程待保存或已丢弃的更新。

若服务商拒绝某个账号却接受其他账号，该账号会暂停使用，直到凭据变化或一小时后。若尝试的账号都被拒绝，则只暂停 15 秒。下一次调用可提前试用其中一个账号。

## 文件、网络与隐私

| 路径 | 内容 | 保留期限 |
| --- | --- | --- |
| `~/.config/mcp-pool/config.json` | 池、策略与账号列表 | 直到修改或删除 |
| `~/.config/mcp-pool/auth.json` | 私有 OAuth 令牌（切勿复制到其他机器） | 直到 `logout` 或删除 |
| `~/.config/mcp-pool/state.json` | 花费、冷却、轮转游标与 Exa 任务归属 | `reset-stats` 会保留任务归属与团队名 |
| `~/.config/mcp-pool/cache/<pool>-tools.json` | 缓存的工具列表，用于快速启动 | 每次连接时刷新 |
| `~/.agents/plugins/mcp-pool` | 所有宿主共用的发布快照 | 直到 `uninstall --remove-files` |

- **网络：** 调用会发往配置的 MCP 服务和 OAuth 服务。MCP Pool 不会通过 `roots/list` 向远程服务提供工作目录路径。有相应密钥时，通过 Tavily `/usage` 或 Exa 团队管理接口查询余额。查询 Exa 团队名时会使用该账号的凭据访问 `api.exa.ai`。
- **隐私：** 服务会隐去回复、进度和日志中的已知凭据。stderr 日志可能包含工具名、账号名、耗时、结果和错误详情。请勿分享终端中 `status` 和 `login` 的输出。`status` 可能包含邮箱和错误详情，`login` 和 `status --json` 还可能包含完整 ID。切勿分享 `auth.json`。请勿将密钥写入池的 URL。

## 限制

- **仅支持 macOS 与 Linux：** 不支持 Windows 宿主。
- **登录需人工浏览器授权：** OAuth 需要本人在浏览器确认；不要把 `auth.json` 复制到第二台机器，否则一台刷新后另一台会立刻失效。
- **费用：** 优先使用服务返回的费用，缺失时估算 Exa 和 Tavily 的花费。其他服务每次成功调用计一个单位。
- **Claude Code 技能：** 仅在插件模式下可用。只注册用户级服务不会加载技能。

## 卸载

```sh
mcp-pool paths  # 卸载前核对数据和插件目录
mcp-pool uninstall --remove-files
```

`uninstall` 移除宿主注册和命令软链接。加上 `--remove-files` 还会删除部署副本，让按目录加载插件的宿主卸载插件，同时保留宿主设置中的共享插件目录。如果取消注册失败，或检测到其他宿主仍在使用，命令和文件会保留。账号池、令牌和统计仍在数据目录中，只有确定不再需要时才单独删除该目录。

基于 [MIT](https://github.com/Orbit-Labs-AI/mcp-pool/blob/main/LICENSE) 协议开源。`vendor/pi-mcp.mjs` 内嵌了 MIT 协议代码，详见 [vendor/THIRD_PARTY_NOTICES.md](https://github.com/Orbit-Labs-AI/mcp-pool/blob/main/vendor/THIRD_PARTY_NOTICES.md)。
