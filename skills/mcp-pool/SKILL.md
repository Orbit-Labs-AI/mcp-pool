---
name: mcp-pool
description: Manage the multi-account Exa and Tavily MCP pools (mcp-pool) — sign accounts in or out, check per-account spend and cooldowns, switch the load-balancing strategy, and diagnose failing exa or tavily MCP tools. Use when an exa or tavily tool reports that no account can take a call, that accounts are signed out or refused, or a quota or rate limit, or when the user asks about these accounts.
---

# mcp-pool

The `exa` and `tavily` MCP servers come from mcp-pool. It distributes calls among signed-in accounts and can retry on a different account after a refusal. Pi, Codex, Claude Code and Antigravity share settings, sign-ins and statistics. Run `mcp-pool paths` to locate them.

In Pi, `/mcp-pool` opens the menu and `/mcp-pool help` lists every account command. Use the same arguments as in the terminal, for example `/mcp-pool status exa`. Setup commands such as `doctor` and `paths` are terminal-only.

## When a call fails

The error says what each account waits for. A cooldown ends by itself: wait for the time it names, or go on without the tool. When the provider refused every account, that is usually a firewall, a VPN or an outage: try again later. Signing in helps in neither case; only an account that is signed out needs the user. An account that was refused while others work stays out for up to an hour, and `mcp-pool enable <pool> <account>` tries it again now.

## Inspect

- Prefer the `<pool>_pool_status` tool (for example `exa_pool_status`). It shows account and team names and shortened IDs, but no email addresses or full IDs.
- Use terminal status only when the user asks for details the tool omits. Do not paste `mcp-pool status`, `mcp-pool status --json` or `mcp-pool login` output into chat. Plain status can show emails and error details; JSON status and login can also show full IDs.
- `mcp-pool test` checks enabled, signed-in accounts in parallel and reports failures.
- `mcp-pool doctor` shows how each agent host loads the plugin.

## Sign in

OAuth sign-in needs the user to approve it in a browser. Start it where the user can see the output, such as a terminal pane:

```sh
mcp-pool login --all --no-browser
```

This is how lost accounts come back: it takes every account that is signed out or was refused, one after another, and leaves the others alone. `mcp-pool login <pool> <account>` signs in one account, and adds it when the name is new.

For each account it prints an authorization URL and waits up to five minutes for the browser callback. Tell the user which account the URL is for, and to open it in a private window, so that they do not approve the same account twice. Running servers pick up new sign-ins without a restart.

`--force` is for replacing the sign-in of an account that works, for example with another identity, and only when the user asks for that. It is not needed to bring an account back.

## Manage

- `mcp-pool strategy <pool> least-spend|least-in-flight-rr`
- `mcp-pool enable|disable|logout|remove <pool> <account>`; `logout` and `remove` delete stored OAuth tokens, not external API keys.
- `mcp-pool weight <pool> <account> <1-100>` changes the account's relative weight.
- `mcp-pool set-budget <pool> <account> <amount|clear>` and `mcp-pool set-spend <pool> <account> <amount>`
- `mcp-pool add-key <pool> <account> --env <VAR>` adds an API-key account.
- `mcp-pool reset-stats [pool]` clears counters and cooldowns.

Unless the upstream tool defines its own `account` argument, pass `account` to pin one call to an account. Leave it out for load balancing.

Never print or copy `auth.json`: it holds OAuth tokens.
