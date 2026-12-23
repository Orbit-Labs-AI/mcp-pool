# Contributing to MCP Pool

Use macOS or Linux with Node.js 22.19 or later and npm. Install `tmux` for the end-to-end tests. Pi is a development dependency; the tests use temporary homes and local servers, not your accounts.

```sh
npm ci
./bin/mcp-pool --help
./bin/mcp-pool install --dry-run
npm test
npm run typecheck
npm run lint
npm run format:check
```

Run one group with `npm run test:unit`, `npm run test:integration`, `npm run test:package` or `npm run test:e2e`. Use `npm run format` to apply formatting. If you change a diagram in `docs/`, run `npm run figures` and include the updated SVGs.

Open an [issue](https://github.com/Orbit-Labs-AI/mcp-pool/issues) to discuss a change, or send a focused pull request explaining the problem and how to reproduce it. Include a regression test for a fix and update both guides if the behavior changes. Keep credentials, account details and personal paths out of examples and reports.
