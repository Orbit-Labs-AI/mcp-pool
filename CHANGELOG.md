# Changelog

English | [简体中文](CHANGELOG.zh-CN.md)

## 0.0.1 — 2026-12-11

The first release as one plugin for every agent host. It succeeds the pi-only mcp-pool that lived in `~/.pi/agent/local/mcp-pool`.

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
