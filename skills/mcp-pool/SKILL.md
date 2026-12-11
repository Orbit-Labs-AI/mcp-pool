---
name: mcp-pool
description: Manage the multi-account Exa and Tavily MCP pools (mcp-pool) — sign accounts in or out, check per-account spend and cooldowns, switch the load-balancing strategy, and diagnose failing exa or tavily MCP tools. Use when an exa or tavily tool reports no authenticated accounts, quota, rate-limit or sign-in errors, or when the user asks about these accounts.
---

# mcp-pool

The `exa` and `tavily` MCP servers come from mcp-pool. It spreads every call over several signed-in accounts and fails over on quota, rate-limit and sign-in errors. Pools, sign-ins and statistics live in `~/.config/mcp-pool/` (or `$MCP_POOL_HOME`) and are shared by pi, Codex, Claude Code and Antigravity.

## Inspect

- Call the `<pool>_pool_status` tool (for example `exa_pool_status`), or run `mcp-pool status` (`--json` for structured output, `--sync` to refresh remote balances first).
- `mcp-pool test` connects every signed-in account and reports the ones that fail.
- `mcp-pool doctor` shows how each agent host loads the plugin.

## Sign in

OAuth sign-in needs the user to approve it in a browser. Start it where the user can see the output, such as a terminal pane:

```sh
mcp-pool login exa <account-name> --no-browser
```

It prints an authorization URL and waits up to five minutes for the browser callback. For a second account, ask the user to open the URL in a private window so that they do not approve the same account twice. `--force` signs an existing account in again. Running servers pick up new sign-ins without a restart.

## Manage

- `mcp-pool strategy <pool> least-spend|least-in-flight-rr`
- `mcp-pool enable|disable|logout|remove <pool> <account>`
- `mcp-pool set-budget <pool> <account> <amount|clear>` and `mcp-pool set-spend <pool> <account> <amount>`
- `mcp-pool add-key <pool> <account> --env <VAR>` adds an API-key account.
- `mcp-pool reset-stats [pool]` clears counters and cooldowns.

Pass the tool argument `account` to pin one call to an account; leave it out for load balancing.

Never print or copy `auth.json`: it holds OAuth tokens.
