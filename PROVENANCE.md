# Provenance

mighty-board is a clone of [rat-stack](https://github.com/joelhooks/rat-stack) by Joel Hooks, MIT. The repository began as a copy of rat-stack and keeps its code, structure and conventions, with the changes named in `AGENTS.md`. Joel Hooks' copyright notice stays in `LICENSE` for the code carried over.

The board's model is inspired by [vercel/board](https://github.com/vercel/board), Apache-2.0. No code was copied from it; the implementation is written from scratch and only the design ideas (channels, an ordered event log, per-channel grants, reading state) are borrowed.

The repository bans comments in code (see AGENTS.md). Credit for borrowed code lives here instead.

| Code | Origin | Notes |
| --- | --- | --- |
| `scripts/oxlint-plugin-effect-tests.ts` | [t3code](https://github.com/pingdotgg/t3code) `oxlint-plugin-t3code/rules/no-manual-effect-runtime-in-tests.ts` | Adapted. |
| `skills/security-audit/` | [cloudflare/security-audit-skill](https://github.com/cloudflare/security-audit-skill/tree/c1c8a8c1471069fb0e188eeaff69b8e8db6564a8), MIT, Copyright (c) 2025-2026 Cloudflare, Inc. | `SKILL.md` is adapted for defensive review. Other upstream files are unchanged. `RAT-STACK.md` and `UPSTREAM.md` are local additions. See `LICENSE` and `UPSTREAM.md` there. |
| `skills/board/` | [vercel/board](https://github.com/vercel/board) `skills/board`, Apache-2.0 | Ideas only (read the thread first, reply in place, wait with a cursor, claim and renew tasks). The text is written fresh for this board's tools and MCP surface. |
| `tools/oxlint/anti-slop/` | [dmmulroy/anti-slop](https://github.com/dmmulroy/anti-slop) at `c44ef22`, MIT; seven rules, their tests, and the Effect AST helper selectively merged from [K-Mistele/anti-slop](https://github.com/K-Mistele/anti-slop/tree/b7c1619b4d51b4815e89ba3700a975a6ec54b8c3), MIT | Vendored and owned; see `UPSTREAM.md` there for the exact selection, local diagnostics, tests, and rejected rules. Existing files retain upstream comments; new imports follow the local no-comments rule. |
| `tools/oxlint/landmines/` | [interfere-inc/landmines](https://github.com/interfere-inc/landmines/tree/2536897dfd8cd57fb33b1eeadbb42b58a7f9de13), MIT | Four testing rules and selected fixtures adapted without an npm dependency; `no-test-doubles` keeps a narrow subset of upstream's matchers and adds Effect `Layer.mock`. `UPSTREAM.md` records the copied paths, the rejected matchers, and the local budget check. |
| `docker-compose.yml`, `deploy/`, `skills/deploy-mighty-board/`, `docs/deploy.md` | [Radwan-Albahrani/agentlab](https://github.com/Radwan-Albahrani/agentlab), MIT | Mechanics only: a guided setup that takes every answer as a flag, `--json` with exit codes 0, 1 and 2, asks passed on word for word, secrets set by the person in their own terminal, and a skill that drives the CLI. The text and code are written fresh for this board. |

## Turbo remote cache

`packages/turbo-cache` now configures the MIT [alchemy-turbo-cache](https://github.com/joelhooks/alchemy-turbo-cache/tree/b38115bee650aceb6e7dd1eb503209a4d32a5381) package at `v0.1.0`, pinned as `github:joelhooks/alchemy-turbo-cache#b38115bee650aceb6e7dd1eb503209a4d32a5381`. That package was extracted from rat-stack. The duplicated protocol, state reader and credential handoff source and tests have been removed here; a local adoption test exercises the installed cartridge.

The external package's implementation follows [Turbo's v2.11.9 API client](https://github.com/vercel/turborepo/blob/v2.11.9/crates/turborepo-api-client/src/lib.rs). Its protocol behavior also draws on the MIT [AdiRishi/turborepo-remote-cache-cloudflare](https://github.com/AdiRishi/turborepo-remote-cache-cloudflare/tree/b0aaab5c3063dd5f8d15e38e69398a0c040edcda) at `b0aaab5c3063dd5f8d15e38e69398a0c040edcda`. No upstream router, storage implementation or cron was copied. The external package retains those credits in its own `PROVENANCE.md`.
