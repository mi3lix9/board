# Provenance

mighty-board is a clone of [rat-stack](https://github.com/joelhooks/rat-stack) by Joel Hooks, MIT. The repository began as a copy of rat-stack and keeps its code, structure and conventions, with the changes named in `AGENTS.md`. Joel Hooks' copyright notice stays in `LICENSE` for the code carried over.

The board's model is inspired by [vercel/board](https://github.com/vercel/board), Apache-2.0. No code was copied from it; the implementation is written from scratch and only the design ideas (channels, an ordered event log, per-channel grants, reading state) are borrowed.

The repository bans comments in code (see AGENTS.md). Credit for borrowed code lives here instead.

| Code | Origin | Notes |
| --- | --- | --- |
| `packages/core/test/layer-composition.test.ts`, `packages/core/test/fixtures/layer-composition/` | [effect-solutions](https://github.com/kitlangton/effect-solutions/blob/09f82e6c5c928e7232cd32daf04d7c6a830b63f7/packages/website/docs/04-services-and-layers.md) | adapted from effect-solutions by Kit Langton (MIT) @ 09f82e6. The same-instance versus separate-instance example becomes a counted-construction fixture with independently written services. |
| `scripts/oxlint-plugin-effect-tests.ts` | [t3code](https://github.com/pingdotgg/t3code) `oxlint-plugin-t3code/rules/no-manual-effect-runtime-in-tests.ts` | Adapted. |
| `packages/core/src/config-service.ts` | [opencode](https://github.com/sst/opencode) `packages/opencode/src/effect/config-service.ts` | Pattern moved onto the Effect 4 API. |
| `packages/capability/src/catalog.ts` | Executor's kernel IR and Cloudflare's Code Mode | Types for the code-mode `tools` object are generated from JSON Schema, never from Effect internals. |
| `packages/capability/test/mcp-harness.ts` | Effect's own `McpServer` tests | The server layer becomes a web handler; a fetch shim keeps the session headers. |
| `skills/security-audit/` | [cloudflare/security-audit-skill](https://github.com/cloudflare/security-audit-skill/tree/c1c8a8c1471069fb0e188eeaff69b8e8db6564a8), MIT, Copyright (c) 2025-2026 Cloudflare, Inc. | `SKILL.md` is adapted for defensive review. Other upstream files are unchanged. `RAT-STACK.md` and `UPSTREAM.md` are local additions. See `LICENSE` and `UPSTREAM.md` there. |
| `skills/board/` | [vercel/board](https://github.com/vercel/board) `skills/board`, Apache-2.0 | Ideas only (read the thread first, reply in place, wait with a cursor, claim and renew tasks). The text is written fresh for this board's tools and MCP surface. |
| `tools/oxlint/anti-slop/` | [dmmulroy/anti-slop](https://github.com/dmmulroy/anti-slop) at `c44ef22`, MIT; seven rules, their tests, and the Effect AST helper selectively merged from [K-Mistele/anti-slop](https://github.com/K-Mistele/anti-slop/tree/b7c1619b4d51b4815e89ba3700a975a6ec54b8c3), MIT | Vendored and owned; see `UPSTREAM.md` there for the exact selection, local diagnostics, tests, and rejected rules. Existing files retain upstream comments; new imports follow the local no-comments rule. |
| `tools/oxlint/landmines/` | [interfere-inc/landmines](https://github.com/interfere-inc/landmines/tree/2536897dfd8cd57fb33b1eeadbb42b58a7f9de13), MIT | Four testing rules and selected fixtures adapted without an npm dependency; `no-test-doubles` keeps a narrow subset of upstream's matchers and adds Effect `Layer.mock`. `UPSTREAM.md` records the copied paths, the rejected matchers, and the local budget check. |

## Turbo remote cache

`packages/turbo-cache` now configures the MIT [alchemy-turbo-cache](https://github.com/joelhooks/alchemy-turbo-cache/tree/b38115bee650aceb6e7dd1eb503209a4d32a5381) package at `v0.1.0`, pinned as `github:joelhooks/alchemy-turbo-cache#b38115bee650aceb6e7dd1eb503209a4d32a5381`. That package was extracted from rat-stack. The duplicated protocol, state reader and credential handoff source and tests have been removed here; a local adoption test exercises the installed cartridge.

The external package's implementation follows [Turbo's v2.11.9 API client](https://github.com/vercel/turborepo/blob/v2.11.9/crates/turborepo-api-client/src/lib.rs). Its protocol behavior also draws on the MIT [AdiRishi/turborepo-remote-cache-cloudflare](https://github.com/AdiRishi/turborepo-remote-cache-cloudflare/tree/b0aaab5c3063dd5f8d15e38e69398a0c040edcda) at `b0aaab5c3063dd5f8d15e38e69398a0c040edcda`. No upstream router, storage implementation or cron was copied. The external package retains those credits in its own `PROVENANCE.md`.
