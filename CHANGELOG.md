# Changelog

English | [简体中文](CHANGELOG.zh-CN.md)

## 0.1.0 — 2026-12-24

First stable release. Existing configuration, sign-ins and statistics continue to work.

### Security

- MCP Pool no longer advertises MCP roots or answers `roots/list` with your working directory. In 0.0.8, a remote server could request that path.

### Added

- **In Pi, `/mcp-pool` takes every account command of the command line**: also `logout`, `remove`, `enable`, `disable`, `weight`, `add-key`, `set-spend`, `set-budget` and `login --all`. While you type, Pi offers the commands, your pools and their accounts.
- `/mcp-pool help` lists the Pi commands and their arguments even when the pool configuration cannot be read.

### Changed

- An API key in the macOS keychain is read about every 30 seconds and for each new connection. It was read twice for every call, and the whole server waited each time.
- `mcp-pool status` and `mcp-pool test` report unreadable pools and continue with the others. `mcp-pool status --json` lists the errors under `problems`. `mcp-pool test` checks enabled, signed-in accounts in parallel.
- `mcp-pool login --all` goes on with the next account when a sign-in is not finished.
- A word too many stops a command, as an unknown option does: `mcp-pool disable exa work home` disabled only `work` and did not say so. An option without its value stops it too: `add-key exa work --env` set up an account with a variable named `true`.
- `mcp-pool --help` says what each command is for, and `install` and `uninstall` show each step as soon as it is done.

### Fixed

- In Pi, `/mcp-pool status --json` now shows JSON instead of ignoring `--json` and printing the usual text.
- After sleep, other hosts wait for a live token refresh. A refresh no longer spends a newer login's token or loses the replacement if a file rename fails.
- A lost Exa run status reply no longer adds an extra charge. A failed run reporting zero clears its estimate.
- Invalid parameters and errors quoting another site's HTTP response no longer put healthy accounts on cooldown or mark them as refused. Disabling an account also stops it from reading resources or fetching another page.
- Status output hides passwords and secret parameters in pool URLs. The server removes known credentials from resource replies, cached tool descriptions and logs. JSON errors no longer quote the input.
- Failed Pi registration keeps the old servers in place. Failed Codex verification no longer prints server settings or overwrites intervening edits. Uninstall keeps the command and plugin if a host cannot be unregistered.
- **In Pi, one Enter runs a command such as `/mcp-pool status`.** The first Enter only confirmed the completion.
- **Accounts no longer seem signed out after `auth.json` could not be read for a moment**, for example because too many files were open. That lasted until the file changed again. What was read last now counts, and no token is renewed from it.
- Of two accounts with the same name in a hand-edited `config.json`, the first one works. Both used to be left out.
- The status tool gives the model no user name or password from a pool's URL.

## 0.0.8 — 2026-12-22

### Fixed

- **Signing an account in again no longer costs it the sign-in it has.** The old one was deleted before the new one existed, so Esc, Ctrl-C, the time limit, a closed terminal or a missing network left the account signed out. It now stays in use until the new sign-in is finished.
- **A slow or confused provider no longer signs accounts out.** New tokens that took longer than 15 seconds to arrive were thrown away, and one answer that the provider could not tell who was asking deleted the tokens, though nobody had revoked them. The answer now has two minutes, during which calls go to other accounts, and only the provider's word that a sign-in is no longer valid ends it. A shutdown, `killall node`, or a crash just after a renewal does not cost it either.
- **A changed tool list no longer signs every account out.** Sign-ins were tied to the full URL of the pool, so one more tool in `?tools=` meant signing in to all accounts again. They now belong to the server, and existing ones keep working, also those made with an earlier tool list.
- **A blocked network no longer takes the pool out for an hour.** When a firewall, a VPN or an outage refused every account, all of them counted as signed out, and following the advice to sign in added an empty account. They now pause for 15 seconds, the error says what is going on, and the next call tries again.
- **Status checks of an Exa research run reach the run again.** The pool did not know Exa's new tool `agent_run_status`: it asked any account, was told that the run does not exist, and booked a cost every time. Everything about a run now goes to the account that started it, and the run is charged once.
- **Two used-up accounts no longer block a pool that has a healthy one.** When two accounts reported the same limit, the call ended there, every time. An account at its limit is now always put aside, and the call goes on to the next.
- **Tavily's research is no longer cut off after two minutes.** Its credits were spent and its report was lost. Research tools now have 16 minutes, also with an existing `config.json`, while quick tools keep their limit; Pi, Codex and Antigravity are told to wait as long (Antigravity gave up after three minutes).
- Tavily's rate limit, its HTTP statuses 432 and 433 and Exa's limit on parallel research runs are recognised, so the account cools down and the call goes to the next one. They counted as mistakes of the caller, and every call stayed on the limited account.
- `mcp-pool install` changes only its own four keys in Codex's tables. It used to write the tables anew: settings such as `enabled_tools` and approval modes were gone without a word, as was a comment above the next table.
- A running call is no longer cut off when you change its account's budget or weight, or the pool's tool list, or when another call of the same account is refused.
- `least-spend` spreads parallel calls across accounts even when one has spent much less. It skips an account when its running calls per unit of weight exceed the lowest such load by four or more.
- The error of a call that no account could take says what each of them waits for, for example `"work" is available again in 30s`. It said that all accounts had failed when most of them only needed a moment.
- A command stops at an option or a pool that it does not know: `mcp-pool remove exa work --dry-run` removed the account. `mcp-pool doctor --json` exits with status 1 when it finds problems, as `mcp-pool doctor` does.
- A new account joins `config.json` when its sign-in is finished; one that was given up left an empty account behind. `mcp-pool migrate --overwrite` keeps a sign-in that is newer than the one it imports.

### Changed

- `mcp-pool login --all`, and `mcp-pool login <pool>` without a name, also take accounts that the provider refused, and renew them without a browser when the provider agrees.
- The MCP Pool skill names `mcp-pool login --all` as the way to bring lost accounts back and keeps `--force` for replacing one that works. It also says what the status tool shows: team names and shortened IDs, but no email addresses.

### Notes

- After an update, `/reload` in Pi restarts the pool servers with the new release, but the `/mcp-pool` command stays the old one until Pi restarts.

## 0.0.7 — 2026-12-22

### Fixed

- **Claude Code and Antigravity no longer cost accounts their sign-in.** Both kill a server within half a second of leaving, sooner than a token refresh ends, so a host that exited during one still signed the account out for good; so did closing the terminal in hosts that do not shield their servers. Every refresh now runs in a process of its own, which outlives the host.
- **A provider that is down for a moment no longer takes accounts out.** When the network dropped or the token endpoint failed just as an account needed new tokens, the account counted as signed out until somebody signed it in again, though its sign-in was fine. The refresh is now repeated once, the call goes to another account, and this one is back after 15 seconds.
- An account whose access was refused is tried again after an hour. Providers refuse valid tokens too during an outage of their sign-in, and nothing brought such an account back.

## 0.0.6 — 2026-12-22

### Fixed

- **Accounts no longer lose their sign-in when a host exits during a token refresh.** Refresh tokens are single use: the provider spent the old one, the server exited before it saved the new one, and the account was signed out for good. Exa's tokens last an hour, so almost every start refreshed one. Servers now finish a refresh before they exit.
- After a dropped connection or a gateway error, the next call tries an account again instead of being refused for 15 seconds because every account "is cooling down". Rate and quota limits still hold.

### Changed

- **A cached tool list defers the upstream connection by five seconds.** The server warms one account instead of two per pool. Without a cached list, it connects during initialization. The first connection refreshes the list, which is checked again after an hour.
- Pi names an account that lost its sign-in once, with the command that signs it in again. The pool went on without it, and nobody noticed.
- Servers start faster: the bundled MCP client is `@earendil-works/pi-mcp` 1.11.0, and the launcher checks Node's version without starting JavaScript.

## 0.0.5 — 2026-12-18

### Fixed

- Two matching tool limit replies no longer penalize the first account. Different replies still fail over, and reported spend is counted on every attempt.
- API-key accounts no longer reserve OAuth slots. Removing a key account or a disabled duplicate leaves the owner's credentials intact. Replies and progress filter echoes of known credentials.
- Pi sessions keep separate sign-in lifetimes and registration errors. Running servers notice same-time configuration replacements, and expired lock holders cannot save stale files.

## 0.0.4 — 2026-12-17

### Security

- API keys are redacted wherever errors go: stderr, `state.json`, the status tool, relayed JSON-RPC errors and CLI output, for any query parameter named like a key, token or secret.
- `<pool>_pool_status` gives the model and codemode scripts no email addresses, full OAuth subjects or team IDs, raw errors or URL queries; `mcp-pool status` in the terminal still shows everything.
- Pool URLs must be https (http only on localhost), and OAuth callback URLs must be http on this machine.
- `~/.pi/agent/mcp.json` stays owner-only when legacy servers are removed from it, and imported state files are private.
- The API keys and OAuth tokens in use are also redacted where no parameter name marks them: a custom query parameter, a URL-encoded URL, a header an upstream echoed, and the text of a tool's error result.
- A token refresh no longer undoes a logout, or replaces a newer sign-in, that another process made while it ran.

### Fixed

- An error page a tool fetched ("401 Unauthorized", "rate limit") no longer marks accounts signed out or puts them on cooldown one after another; a quota message linking to the provider's own billing page still counts.
- A call that timed out, lost its connection or got a gateway timeout after it was sent is not sent again to every other account.
- A token refresh never reuses a refresh token another process already spent.
- An account whose sign-in failed stays out until its own credentials change, whichever process signs it in again; another account's token refresh no longer brings it back.
- A rejected call is neither counted as a success nor billed an estimate, and `agent_run` polls stay with the account that owns the run.
- `uninstall --remove-files` removes the deployed copy (never a git checkout), and the Pi part removes both local and npm registrations, from any directory.
- Codex install never replaces your own `[mcp_servers.<name>]` tables, uninstall removes only mcp-pool's, and a symlinked `config.toml` stays a symlink.
- `install` never replaces a directory that is not an mcp-pool copy, and `migrate --remove-legacy` keeps legacy files that hold pools not yet migrated.
- A broken `config.json` no longer stops the Pi extension, one broken pool no longer hides the others in `/mcp-pool status`, and a sign-in in progress ends with the session.
- The launcher finds Node.js 22.19 or newer also when an older one comes first on `PATH`, and orders nvm versions by number.
- A symlinked config whose target does not exist yet stays a symlink.
- Two accounts can no longer share one sign-in record: names that differ only by `-` and `_` (`a-b`, `a_b`), or pool `exa`'s account `x` and pool `exa-x`'s first account, are refused with a message.
- `install` leaves an Antigravity `plugins.json` it cannot parse as it is instead of replacing it with a file listing only mcp-pool.
- A `state.json` that cannot be read for a moment (permissions, I/O) keeps its statistics; the update is saved once the file can be read again.
- Tavily's plan, API-key and credit limit errors put the account on its quota cooldown and the call goes to the next account, also when the pool URL goes through a gateway.
- A 502, 524 or other server error after a call was sent no longer sends it again to every other account (only 401, 402, 403, 429 and 503 do).
- A git repository above the plugin directory no longer blocks `install`, shows in `doctor` or keeps the copy on `uninstall --remove-files`.
- `migrate --remove-legacy` keeps the legacy files while they hold accounts or statistics the new files lack.
- A failed `agent_run` poll adds only the part of the run's cost not yet counted.
- The MCP Pool skill recommends `<pool>_pool_status`, which leaves out account emails, instead of `mcp-pool status`.
- A switch given a value is read as written: `--remove-files=false` no longer deletes the plugin copy, and a value other than true or false is an error.
- `install` registers no host when migrating the pi-only data failed.
- When every account is cooling down, a call is refused with the time the first one is free again, instead of going to the cooling accounts; when a second account returns the same limit message, the call stops there instead of cooling every account down.
- An older call that succeeds no longer lifts a newer cooldown, and an account whose access is rejected right after its token was refreshed stays out until its access token changes.
- A call that may have run upstream after a timeout is charged its estimate; a run's estimate gives way to the costs it reports, up or down; a crawl reported at zero credits is charged by the formula; an older balance answer no longer replaces a newer one or drops spend made meanwhile.
- Processes that wait for the state lock take different round-robin slots, and a process that lost a lock can no longer overwrite its successor's file.
- An expired access token without a refresh token counts as signed out, and `login --all` signs it in again.
- A changed pool timeout, provider or sign-in setting reconnects, a pool removed from `config.json` takes no calls, and tools cached for another URL are not used.
- Connection setup ends at the pool's timeout, and a connection closed while it opened leaves no client running.
- An upstream tool's own `account` argument is passed on, and a pin that is no account name is refused; a listing's next page and a resource read go to the account that listed them.
- Only one account connects ahead of the first call.
- `mcp-pool remove` also deletes the account's statistics, `enable` clears its cooldown and sign-in failure, `add-key` keeps one source of the key, and an API-key account is not offered a sign-out that left its key in use.
- An unknown `--hosts` name stops `install` before anything changes, and `uninstall --hosts` keeps the command and the plugin files while another host loads them.
- `/mcp-pool status` reports a `config.json` that broke after the load, `/mcp-pool sync <pool>` syncs only that pool and shows sync errors, and an account that would share another's sign-in is left out and named by `doctor`.
- The browser page after a sign-in says the authorization arrived instead of claiming the credentials were saved, and the status tool's annotations say that its sync reaches the provider.

## 0.0.3 — 2026-12-13

### Changed

- Added support for the `npm pack` output formats of both npm 11 and npm 12.

## 0.0.2 — 2026-12-11

### Added

- One configuration for every host: the pools in `config.json` now decide which MCP servers Claude Code, Antigravity and Codex get, as they already did for pi. `mcp-pool install` writes the Claude Code and Antigravity server lists of the deployed copy from `config.json` and removes the Codex tables and Claude Code user-scope servers of pools that left it. Run it again after you add or remove a pool.
- `mcp-pool doctor` lists every problem it finds and exits with status 1: a host serving other pools than `config.json` defines, a plugin directory that is a git checkout or holds another version, or an incomplete host registration. `mcp-pool doctor --json` prints the report, including a `parity` block that must be identical on every machine sharing one configuration.

### Changed

- The plugin directory is meant to hold a release: `mcp-pool doctor` shows it as `release <version>` or `checkout <version>` and reports a checkout as a problem. Move the checkout aside first, then run `npx @orbit-labs-ai/mcp-pool@latest install` without `--force`.

### Fixed

- Statistics are no longer lost when several sessions update them at once. An update that cannot take the lock on `state.json` straight away is queued, answered from the saved state plus this process's queued updates, and written in the background; `mcp-pool status` and `<pool>_pool_status` report updates that are still waiting or were lost. Before, an update that waited more than about 0.2 s for the lock was silently dropped, so spend, cooldowns and request counts drifted under load.
- Two processes can no longer both take over a lock left behind by a crashed process; before, one of them could delete the other's fresh lock and both would write at once. Each lock now records its owner, takeovers are serialized and checked, a process releases only its own lock, and a process that lost its lock saves nothing.
- Waiting for a lock no longer freezes an MCP server or pi: the blocking waits (up to 0.2 s per statistics update and 2 s per sign-in write) are replaced by waits that keep serving other calls.
- A corrupt `state.json` is rebuilt by the next update instead of being ignored by every update after it, and the pool status says so.
- Two commands that change `config.json` at the same time no longer lose one of the changes, for example two sign-ins that each add an account, or `mcp-pool weight` while pi switches the strategy. Every change re-reads `config.json` under the same owner-checked lock and saves only while it still holds it.

## 0.0.1 — 2026-12-11

The first release as one plugin for all four hosts. It replaces the Pi-only version.

### Added

- One plugin directory, `~/.agents/plugins/mcp-pool`, loaded by pi (a package with an extension and a skill), Codex (`[mcp_servers]` entries and a skill link), Claude Code (a plugin with MCP servers and a skill) and Antigravity (a native plugin with `mcp_config.json`).
- `mcp-pool install`, `uninstall` and `doctor`: deploy the plugin, register it with every host that is installed, and report how each host loads it.
- `mcp-pool migrate` imports pools, sign-ins, statistics and tool caches from the pi-only version; `--remove-legacy` then deletes its files.
- A host-neutral data directory, `~/.config/mcp-pool` (`$MCP_POOL_HOME`), holding `config.json`, `auth.json` and `state.json`.
- A launcher that finds Node.js when a host starts MCP servers with a minimal `PATH`.
- The pool fields `provider` (cost model) and `exposure` (pi); the pi extension registers one MCP server per configured pool.
- Servers answer `initialize` from the cached tool list, refresh it in the background, and announce the tools once the first account signs in.

### Changed

- No longer needs an installed pi release: the MCP client and OAuth code of `@earendil-works/pi-mcp` 1.9.1 are bundled in `vendor/pi-mcp.mjs`, and cross-process file locks are built in.
- Command-line messages are in English.

### Notes

- Migration copies the sign-ins out of `~/.pi/agent/mcp-auth.json`; after `--remove-legacy` only the new store holds them. Never copy `auth.json` to another machine: a token refresh on one machine logs the other out.
