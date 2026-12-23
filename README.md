# MCP Pool

English | [简体中文](https://github.com/Orbit-Labs-AI/mcp-pool/blob/main/README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/Orbit-Labs-AI/mcp-pool/blob/main/LICENSE)
[![npm](https://img.shields.io/npm/v/@orbit-labs-ai/mcp-pool?logo=npm&label=npm)](https://www.npmjs.com/package/@orbit-labs-ai/mcp-pool)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.19-339933?logo=node.js&logoColor=white)](https://nodejs.org/)

Share Exa and Tavily accounts across **Pi**, **Codex**, **Claude Code**, and **Antigravity (`agy`)**. Each host runs a local MCP server for each pool. The servers share sign-ins and spend records, and can switch accounts when one reaches its limit.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Orbit-Labs-AI/mcp-pool/main/assets/hosts.en.dark.svg">
  <img alt="Pi, Codex, Claude Code, and Antigravity using local MCP servers that share ~/.config/mcp-pool and balance calls across Exa and Tavily accounts" src="https://raw.githubusercontent.com/Orbit-Labs-AI/mcp-pool/main/assets/hosts.en.light.svg" width="840">
</picture>

## Install and sign in

You need macOS or Linux, Node.js 22.19 or later, and at least one of the hosts below. If a desktop app cannot find Node.js, set `MCP_POOL_NODE` to the full path of the Node.js executable.

```sh
npx @orbit-labs-ai/mcp-pool@latest install
mcp-pool doctor
mcp-pool login exa      # For Tavily instead, run mcp-pool login tavily
mcp-pool status
```

Approve the sign-in in your browser. To use both services, also run `mcp-pool login tavily`. Restart your hosts after installation. In Pi, `/reload` is enough the first time. To update, rerun the `npx` command and restart Pi so the `/mcp-pool` command also picks up the new version.

The installer copies the package to `~/.agents/plugins/mcp-pool`, links `~/.local/bin/mcp-pool` if free, and registers the `exa` and `tavily` pools with the hosts it finds. If your shell cannot find the command, check that `~/.local/bin` is on your `PATH`.

Add `--dry-run` after `install` to preview changes, or `--hosts pi,codex` to select specific hosts. To choose the plugin directory, use `--plugin-home <dir>` or set `MCP_POOL_PLUGIN_HOME`.

Antigravity discovers plugins in the **parent** of the plugin directory (by default, `~/.agents/plugins`). If that folder contains plugins you don’t want Antigravity to load, choose a plugin directory with a dedicated parent.

Use the installer even if you only use Pi. Installing the npm package directly with `pi install` skips the shared CLI. If Pi already lists the npm package, remove that registration as instructed and rerun the `npx` command.

For more Pi extensions, see [Orbit in Pi](https://github.com/Orbit-Labs-AI/Orbit-in-Pi).

If you're upgrading from the Pi-only version and have no `config.json`, the installer imports pools from `~/.pi/agent/mcp-pool.json` and the matching sign-ins from `~/.pi/agent/mcp-auth.json`. Check them before running `mcp-pool migrate --remove-legacy`.

| Host | Registration | MCP servers | Extras |
| --- | --- | --- | --- |
| Pi | Local package in `~/.pi/agent/settings.json` | `exa`, `tavily` | `/mcp-pool` command, `mcp-pool` skill |
| Codex | `[mcp_servers.exa]` / `[mcp_servers.tavily]` in `~/.codex/config.toml` | `exa`, `tavily` | Skill linked in `~/.codex/skills/mcp-pool` |
| Claude Code | Plugin if `CLAUDE_CODE_PLUGIN_DIRS` lists the plugin or its parent; otherwise user servers | Plugin: `plugin:mcp-pool:exa`, `plugin:mcp-pool:tavily`; user: `exa`, `tavily` | `mcp-pool` skill in plugin mode |
| Antigravity | Plugin parent directory in `~/.gemini/config/plugins.json` | `mcp-pool_exa`, `mcp-pool_tavily` | `mcp-pool` skill |

## Features

### Balance spend and fail over automatically

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Orbit-Labs-AI/mcp-pool/main/assets/failover.en.dark.svg">
  <img alt="Requests flowing across primary, work, and team lanes: primary pauses 120s on HTTP 429 while work and team continue, and work refreshes its OAuth token in a detached process" src="https://raw.githubusercontent.com/Orbit-Labs-AI/mcp-pool/main/assets/failover.en.light.svg" width="840">
</picture>

- **Balance spend:** `least-spend` compares spend per unit of weight. When every candidate has a known balance or budget, it compares the fraction used if all limits are known, otherwise the remaining amount per unit of weight. `least-in-flight-rr` prefers the least busy accounts and rotates by weight.
- **Handle limits:** a rate limit (HTTP 429) pauses the account for `cooldownSeconds` (120 s); an exhausted quota pauses it for `quotaCooldownSeconds` (30 min). Automatic routing tries another available account. A call that timed out and may still be running is not sent again; its estimated cost counts.
- **Protect single-use tokens:** `mcp-pool refresh-tokens` normally runs in a detached process so it can save the new tokens after the host exits. If that process cannot start, the server refreshes in place. A call waits up to 10 seconds for a refresh; the refresh can continue after that.
- **Keep research on one account:** the pool routes Exa Agent status checks and follow-ups to the account that started the run, counting its cumulative cost once. It remembers up to 500 recent runs per pool for up to seven days. Exa `agent_run` and Tavily research calls get at least 16 minutes.
- **Inspect or pin:** `<pool>_pool_status` shows spend, cooldowns and team names without account email addresses. Pass `account` to pin a call without failover, unless the upstream tool already defines its own `account` argument.

### Add and check accounts

```sh
mcp-pool login exa                      # sign in the first account ("primary")
mcp-pool login exa work --no-browser    # add a second account in a private window
mcp-pool login --all                    # renew signed-out or refused accounts
mcp-pool status                         # inspect spend, cooldowns, and identities
mcp-pool test                           # check enabled, signed-in accounts in parallel
```

Use `--no-browser` over SSH or for a second account. Open the link in a private window and paste the `http://127.0.0.1:…` redirect URL back if needed. Multiple parallel sign-ins need automatic callbacks; they cannot share `--callback-port` or accept pasted redirects.

## Commands and settings

### Account commands

In Pi, `/mcp-pool` opens the menu and `/mcp-pool help` lists the commands. Every account command below accepts the same arguments in Pi: type `/mcp-pool status --json` or `/mcp-pool login exa --all`. Pi suggests commands, pools and account names as you type.

| Command | Action |
| --- | --- |
| `mcp-pool status [pool] [--sync] [--json]` | Show accounts, spend, cooldowns, and identities (`--sync` refreshes live balances). |
| `mcp-pool sync [pool]` | Refresh remote team names and live balances. |
| `mcp-pool login [pool] [account…] [--all] [--parallel] [--force] [--no-browser] [--callback-port <port>] [--timeout <sec>]` | Sign in or add accounts. Name a pool or use `--all` for signed-out or refused accounts. `--force` replaces existing sign-ins. Timeout: 300 s per account, minimum 15 s. |
| `mcp-pool logout <pool> <account>` | Delete stored OAuth tokens. External API keys stay in their source. |
| `mcp-pool remove <pool> <account>` | Remove an account, its tokens, and its statistics. |
| `mcp-pool enable <pool> <account>` | Enable an account and clear its cooldown and sign-in error. |
| `mcp-pool disable <pool> <account>` | Stop using an account without deleting it. |
| `mcp-pool weight <pool> <account> <1-100>` | Set relative weight for load balancing. |
| `mcp-pool strategy <pool> <least-spend\|least-in-flight-rr>` | Switch the pool's load-balancing strategy. |
| `mcp-pool add-key <pool> <account> (--env <VAR> \| --keychain <service>) [--mode header\|bearer\|query] [--weight <n>]` | Use a key from an environment variable or the macOS Keychain. |
| `mcp-pool set-budget <pool> <account> <amount\|clear>` | Set or clear a budget for routing. This is not a spending cap. |
| `mcp-pool set-spend <pool> <account> <amount>` | Calibrate recorded spend for an account. |
| `mcp-pool test [pool] [account]` | Check enabled, signed-in accounts in parallel and report errors. |
| `mcp-pool reset-stats [pool]` | Clear counters, spend, and cooldowns. |

### Terminal only

| Command | Action |
| --- | --- |
| `mcp-pool install [--hosts <list>] [--plugin-home <dir>] [--dry-run] [--force]` | Register hosts. Move an existing checkout aside first. `--force` deletes the directory it replaces. |
| `mcp-pool uninstall [--hosts <list>] [--plugin-home <dir>] [--dry-run] [--remove-files]` | Unregister hosts; optionally remove the deployed copy. |
| `mcp-pool doctor [--json] [--plugin-home <dir>]` | Check every host against `config.json`; exits with code 1 on problems. |
| `mcp-pool migrate [--from <dir>] [--overwrite] [--remove-legacy]` | Import pools and tokens from the earlier Pi-only `mcp-pool`. |
| `mcp-pool paths` | Print the data and deployed plugin paths. |
| `mcp-pool serve <pool>` | Run the stdio MCP server started by hosts. |

### Configuration

All hosts must use the same data directory. Set `MCP_POOL_HOME` or use `$XDG_CONFIG_HOME/mcp-pool` (normally `~/.config/mcp-pool`). Run `mcp-pool paths` to check. Account, strategy and cooldown changes apply to new calls. After adding or removing pools or changing host timeouts, run `mcp-pool install` again and reload Pi.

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

- **Pools:** `url` must use HTTPS except for local loopback. `provider` defaults to the pool name. The built-in Exa and Tavily pools use `least-spend`; omitting `strategy` in a custom configuration selects `least-in-flight-rr`. `timeoutSeconds` defaults to 120 (the built-in Exa pool sets 900). `balanceRefreshSeconds` defaults to 300. `oauth` configures sign-in; `exposure` is Pi-only (`codemode`, `deferred`, `direct`, `hidden`).
- **Accounts:** use a distinct `authServer` for each OAuth account. `authType` defaults to `oauth`; `api-key` reads `apiKeyEnv` or `keychainService`. For balances, configure `usageApiKeyEnv` or `usageKeychainService` for Tavily OAuth accounts, and `balanceApiKeyEnv` or `balanceKeychainService` for an Exa team-management key.

## How it works

Each host starts `bin/mcp-pool serve <pool>` over stdio. With cached tools, the server can answer immediately and waits five seconds before warming a connection. Without a cache it contacts the upstream during initialization.

File locks coordinate token refreshes and updates to `auth.json` and `state.json`. If the statistics lock is busy, updates queue in memory; a crash can lose pending updates. The status reports pending or dropped updates for its own process.

If the provider refuses one account but accepts another, the refused account stays out for up to an hour or until credentials change. If it refuses every account tried, they pause for 15 seconds instead. The next call can probe one account sooner.

## Files, network and privacy

| Path | Contents | Lifetime |
| --- | --- | --- |
| `~/.config/mcp-pool/config.json` | Pools, strategies, and accounts | Until edited or deleted |
| `~/.config/mcp-pool/auth.json` | Private OAuth tokens (never copy to another machine) | Until `logout` or deleted |
| `~/.config/mcp-pool/state.json` | Spend, cooldowns, rotation and Exa run ownership | `reset-stats` keeps run ownership and team names |
| `~/.config/mcp-pool/cache/<pool>-tools.json` | Cached tool schemas for instant startup | Renewed on connection |
| `~/.agents/plugins/mcp-pool` | Deployed release snapshot shared by all hosts | Until `uninstall --remove-files` |

- **Network:** calls go to configured MCP and OAuth servers. MCP Pool does not send your working directory to servers that request `roots/list`. Balance checks use Tavily `/usage` or Exa's team-management API when keys are available. Exa team names come from `api.exa.ai` using the account's own credential.
- **Privacy:** the server removes known credentials from replies, progress updates and logs. Logs on stderr can include tool and account names, timing, outcomes and error details. Keep terminal `status` and `login` output private. `status` can include email addresses and error details. `login` and `status --json` can include full IDs. Never share `auth.json`. Keep keys out of pool URLs.

## Limits

- **macOS and Linux only:** Windows hosts are not supported.
- **Interactive sign-in:** browser OAuth requires a person to approve each account; never copy `auth.json` between machines because rotating a single-use refresh token on one machine invalidates the other.
- **Costs:** the pool uses reported costs where available, otherwise estimates for Exa and Tavily. Other providers count one unit per successful call.
- **Claude Code skill:** only available in plugin mode. Registering user servers alone does not load the skill.

## Uninstall

```sh
mcp-pool paths  # before uninstall: check which data and plugin directories are in use
mcp-pool uninstall --remove-files
```

`uninstall` removes host registrations and the command link. Use `--remove-files` to delete the deployed copy too; this unloads directory-based plugins without removing shared plugin directories from host settings. The command and files stay if a host fails to unregister or another detected host still uses them. Your pools, tokens and statistics stay in the data directory. Delete it separately only if you want to discard them.

Licensed under the [MIT](https://github.com/Orbit-Labs-AI/mcp-pool/blob/main/LICENSE) license. `vendor/pi-mcp.mjs` bundles MIT-licensed code; see [vendor/THIRD_PARTY_NOTICES.md](https://github.com/Orbit-Labs-AI/mcp-pool/blob/main/vendor/THIRD_PARTY_NOTICES.md).
