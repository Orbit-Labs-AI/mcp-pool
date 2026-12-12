# mcp-pool

English | [简体中文](README.zh-CN.md)

> **This repository is archived.** MCP Pool is now developed and released from [Orbit-Labs-AI/Orbit-Tools](https://github.com/Orbit-Labs-AI/Orbit-Tools/tree/main/MCP/mcp-pool) (`MCP/mcp-pool`), which carries this history. Install the current release with `npx @orbit-labs-ai/mcp-pool@latest install`.

[![npm](https://img.shields.io/npm/v/@orbit-labs-ai/mcp-pool)](https://www.npmjs.com/package/@orbit-labs-ai/mcp-pool)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node.js 22.19+](https://img.shields.io/badge/node-%3E%3D22.19-339933)

mcp-pool puts several accounts of a remote MCP service behind one local MCP server. Every tool call goes to the account that is best placed to take it, and a call that hits a rate limit, an exhausted quota or an expired sign-in moves on to the next account. It ships pools for [Exa](https://exa.ai) and [Tavily](https://tavily.com) and installs once for four agent hosts: **pi**, **Codex**, **Claude Code** and **Antigravity (agy)**.

## What it does

- **Load balancing.** `least-spend` keeps the spend of the accounts in step (USD for Exa, credits for Tavily), or their remaining balance or budget when every account has one. `least-in-flight-rr` picks the account with the fewest running calls, then rotates by weight. Running calls reserve their expected cost, so parallel calls spread out.
- **Failover and cooldowns.** HTTP 429 and rate-limit messages pause an account for `cooldownSeconds` (120 s); quota and billing errors for `quotaCooldownSeconds` (30 min); a rejected sign-in until the account signs in again. Client errors, such as an invalid argument, return to the caller without trying another account.
- **Spend tracking.** Costs reported by the server are recorded per account and tool; otherwise a billing formula or estimate is used. Repeated polls of one Exa `agent_run` are charged once, and Tavily's per-batch credit rounding is reconciled.
- **Pinning and affinity.** Every tool gains an optional `account` argument that pins a call to one account. Polls and follow-ups of an Exa `agent_run` go back to the account that started the run.
- **One shared state.** All hosts and processes share one configuration, one credential store and one set of statistics. A new sign-in or a configuration change reaches running servers without a restart.
- **A status tool.** Each pool adds `<pool>_pool_status` (for example `exa_pool_status`), which reports strategy, accounts, spend, cooldowns and duplicate sign-ins.

## How the hosts load it

The plugin directory, `~/.agents/plugins/mcp-pool`, is the single installed copy. Each host reaches it through its own configuration:

| Host | How it is registered | MCP servers | Extras |
| --- | --- | --- | --- |
| pi | Local package in `~/.pi/agent/settings.json` (`pi install`) | `exa`, `tavily`, registered by the extension | `/mcp-pool` command, `mcp-pool` skill |
| Codex | `[mcp_servers.exa]` and `[mcp_servers.tavily]` in `~/.codex/config.toml` | `exa`, `tavily` | skill linked at `~/.codex/skills/mcp-pool` |
| Claude Code | Plugin `mcp-pool@inline` when `CLAUDE_CODE_PLUGIN_DIRS` lists `~/.agents/plugins`; otherwise user-scope servers | `plugin:mcp-pool:exa`, `plugin:mcp-pool:tavily` | `mcp-pool` skill (plugin mode) |
| Antigravity | Native plugin (`plugin.json`, `mcp_config.json`) found through `~/.gemini/config/plugins.json` | `mcp-pool_exa`, `mcp-pool_tavily` | `mcp-pool` skill |

~~~mermaid
flowchart LR
  pi[pi] --> L["bin/mcp-pool serve &lt;pool&gt;"]
  codex[Codex] --> L
  claude[Claude Code] --> L
  agy[Antigravity] --> L
  L --> B[Balancer]
  B --> S[("~/.config/mcp-pool<br/>config, sign-ins, statistics")]
  B --> A1[Account 1] --> U[Remote MCP server]
  B --> A2[Account 2] --> U
  B --> A3[Account N] --> U
~~~

## Requirements

- macOS or Linux.
- Node.js 22.19 or newer. The launcher finds it on `PATH` or in common install locations, so hosts started from a desktop app work too; set `MCP_POOL_NODE` to override.
- Any of pi, Codex, Claude Code or Antigravity. Hosts that are not installed are skipped.

The package has no npm dependencies: the MCP client and OAuth code of [`@earendil-works/pi-mcp`](https://github.com/earendil-works/pi/tree/main/packages/mcp) is bundled in `vendor/pi-mcp.mjs`.

## Install

~~~sh
npx @orbit-labs-ai/mcp-pool install
~~~

`install` copies the package to `~/.agents/plugins/mcp-pool`, links `~/.local/bin/mcp-pool` to its launcher, and registers it with every host it finds. It is idempotent: run it again after an update. Restart running agent sessions (or `/reload` in pi) to load the plugin.

- `--hosts pi,codex,claude,agy` limits the hosts; `--dry-run` shows the plan without changing anything.
- `--plugin-home <dir>` (or `MCP_POOL_PLUGIN_HOME`) installs somewhere else.
- From a checkout: `git clone https://github.com/Orbit-Labs-AI/mcp-pool ~/.agents/plugins/mcp-pool`, then `~/.agents/plugins/mcp-pool/bin/mcp-pool install`. A checkout is used in place and never overwritten.

`mcp-pool doctor` shows the installed version, the data directory and how each host loads the plugin.

## Quick start

~~~sh
mcp-pool login exa                 # signs in the first account ("primary")
mcp-pool login exa work --no-browser   # a second account; open the URL in a private window
mcp-pool login tavily --all        # every configured Tavily account that is not signed in yet
mcp-pool status                    # accounts, spend, cooldowns
mcp-pool test                      # connects each signed-in account
~~~

Sign-in uses OAuth in the browser. `--no-browser` only prints the authorization URL, which suits SSH sessions and second accounts: open it in a private window so that you do not approve the same account twice. In an SSH session you can paste the redirected `http://127.0.0.1:…` URL back into the terminal. mcp-pool warns when two slots sign in to the same identity.

In pi, `/mcp-pool` opens a menu for status, sign-in, strategy and account management.

## Commands

| Command | Purpose |
| --- | --- |
| `mcp-pool status [pool] [--sync] [--json]` | Show accounts, spend, cooldowns and identities; `--sync` refreshes remote balances first |
| `mcp-pool sync [pool]` | Refresh remote team names and live balances |
| `mcp-pool login <pool> [account...] [--all] [--parallel] [--force] [--no-browser] [--callback-port <port>] [--timeout <sec>]` | Sign accounts in; a new name adds the account |
| `mcp-pool logout <pool> <account>` | Delete an account's tokens |
| `mcp-pool remove <pool> <account>` | Delete the account and its tokens |
| `mcp-pool enable \| disable <pool> <account>` | Include or exclude an account |
| `mcp-pool weight <pool> <account> <1-100>` | Weight for round-robin and spend balancing |
| `mcp-pool add-key <pool> <account> (--env <VAR> \| --keychain <service>) [--mode header\|bearer\|query]` | Add an API-key account |
| `mcp-pool strategy <pool> <least-spend\|least-in-flight-rr>` | Switch the strategy |
| `mcp-pool set-budget <pool> <account> <amount\|clear>` | Budget for balance-aware balancing |
| `mcp-pool set-spend <pool> <account> <amount>` | Calibrate the recorded spend |
| `mcp-pool test [pool] [account]` | Connect signed-in accounts and report failures |
| `mcp-pool reset-stats [pool]` | Clear counters, spend and cooldowns |
| `mcp-pool install \| uninstall \| doctor` | Set up, remove or inspect the host registrations |
| `mcp-pool migrate [--from <dir>] [--overwrite] [--remove-legacy]` | Import from the earlier pi-only mcp-pool |
| `mcp-pool paths` | Print the data and plugin paths |
| `mcp-pool serve <pool>` | The stdio MCP server that hosts start |

## Configuration

Data lives in `$MCP_POOL_HOME`, by default `~/.config/mcp-pool` (`$XDG_CONFIG_HOME/mcp-pool` when that is set):

| File | Contents |
| --- | --- |
| `config.json` | Pools and accounts. Created on the first change; until then the built-in Exa and Tavily pools apply |
| `auth.json` | OAuth tokens and client state (mode 600). Never copy it to another machine: a refresh on one machine invalidates the other's token |
| `state.json` | Statistics, cooldowns, round-robin cursor and `agent_run` affinity |
| `cache/<pool>-tools.json` | The last tool list, so servers start without waiting for the network |

An example `config.json`:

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

Pool fields: `url` (required), `provider` (`exa` or `tavily`; defaults to the pool name and selects the cost model), `description`, `strategy`, `cooldownSeconds`, `quotaCooldownSeconds`, `timeoutSeconds`, `balanceRefreshSeconds`, `oauth` (sign-in settings such as `clientRegistration`, `clientName`, `callbackPort`, `scope`) and `exposure` (pi only: `codemode`, `deferred`, `direct` or `hidden`).

Account fields: `name`, `authServer` (credential key; defaults to the pool name for `primary` and `<pool>-<account>` otherwise), `enabled`, `weight`, `budget`, and `authType` (`oauth` or `api-key`). API-key accounts read the key from `apiKeyEnv` or the macOS keychain item `keychainService`, sent as `apiKeyMode` `header`, `bearer` or `query`. Optional live balances: `usageApiKeyEnv` or `usageKeychainService` for Tavily's `/usage`, and `balanceApiKeyEnv` or `balanceKeychainService` for an Exa team-management service key.

Environment variables: `MCP_POOL_HOME`, `MCP_POOL_PLUGIN_HOME`, `MCP_POOL_NODE`, and the host locations `PI_CODING_AGENT_DIR`, `CODEX_HOME`, `CLAUDE_CONFIG_DIR` and `CLAUDE_CODE_PLUGIN_DIRS`.

## Privacy and network access

- mcp-pool connects only to the MCP servers in `config.json`, their OAuth authorization servers, and, when the matching keys are configured, Tavily's `/usage` API and Exa's team-management API. Exa team names come from `api.exa.ai` with the account's own token.
- Tokens stay in `auth.json` on your machine. Tool calls and results pass through mcp-pool unchanged, apart from the `account` argument it removes and the `_meta.pool*` fields it adds.
- To keep existing sign-ins valid, OAuth identifies itself with pi's public client metadata document (<https://pi.dev/oauth>). Set `"oauth": { "clientRegistration": "dcr", "clientName": "mcp-pool" }` on a pool to register a separate client instead; accounts then need to sign in again.
- Logs go to the host's MCP log (stderr) and name accounts and tools, never tokens.

## Migrating from the pi-only mcp-pool

Earlier versions lived in `~/.pi/agent` (`mcp-pool.json`, `mcp-auth.json`, `local/mcp-pool`). `mcp-pool install` imports their pools, sign-ins, statistics and tool caches when `config.json` does not exist yet. `mcp-pool migrate --remove-legacy` then deletes the migrated sign-ins from `mcp-auth.json` (other entries stay), the old files, the old launcher, and the `exa` and `tavily` entries of pi's `mcp.json` that started it.

## Development

~~~sh
npm test          # unit, pool, stdio-server and setup tests (no network, no paid calls)
npm run check     # syntax of every script and the launcher, manifests, one shared version
npm run vendor    # rebuild vendor/pi-mcp.mjs from the pinned @earendil-works/pi-mcp
~~~

Tests use a local mock MCP server and temporary home directories; they never touch your configuration. Pin a host for manual checks with `--plugin-home` or `MCP_POOL_HOME`.

## Limitations

- macOS and Linux only; Windows hosts are not supported.
- Cost models exist for Exa and Tavily; other providers count one unit per call.
- Sign-in needs a person to approve it in a browser.
- Without `CLAUDE_CODE_PLUGIN_DIRS`, Claude Code gets user-scope MCP servers but not the skill.

## Uninstall

~~~sh
mcp-pool uninstall --remove-files
rm -rf ~/.config/mcp-pool    # pools, sign-ins and statistics
~~~

`uninstall` removes the host registrations (pi package, Codex servers and skill link, Claude Code user-scope servers) and the command link; `--remove-files` also deletes the deployed plugin directory unless it is a git checkout. Antigravity's `plugins.json` entry is left in place because it may list other plugins; removing the plugin directory unloads mcp-pool.

## License

[MIT](LICENSE). `vendor/pi-mcp.mjs` bundles MIT-licensed code; see [vendor/THIRD_PARTY_NOTICES.md](vendor/THIRD_PARTY_NOTICES.md).
