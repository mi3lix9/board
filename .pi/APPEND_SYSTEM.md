# Project context

Pi appends this file to its system prompt for sessions in this repo. A child project rewrites this section on day one; what follows describes mighty-board's foundation.

- `typecheck` and `check` run `effect-tsrs diagnostics --strict --type-check`, so TypeScript errors and Effect errors and warnings fail. Patched `tsc` runs through `typecheck:tsc` and `typecheck:parity` on checker bumps, not on every CI run. Report any checker disagreement. `AGENTS.md` owns every version number; read it there, not here.
- Agent edit loop: `bun run typecheck:fast` runs plain tsrs for fast feedback. It has no Effect diagnostics; use `typecheck` or `check` for those.
- Validation gate: `bunx turbo run check test build`. Lefthook runs `bun run check` and `bun run test` on commit; CI runs the full gate on a cold cache.
- Domain terms: a **capability** (a contract from `defineContract` bound to a handler with `implement`) is one named, schema-typed behavior; a **projection** (`packages/capability`) turns capabilities into a CLI command, an HTTP API, or an MCP toolkit; the **fence** is the type-aware lint, Effect language-service diagnostics, and hooks that make bypasses fail loudly.
- Active constraint: XState 6 and `@xstate/effect` move together; bump them as a pair. Serialized actor references use `@actor`; snapshot counters use `nextTimerId` and `nextActorIds`. Audit snapshot schemas when upgrading. `sendAndAwait` comes from `@xstate/effect` and acknowledges one event's transition and immediate effects, not child replies or background work. Invoked Effect errors carry `EffectFailure<E>`; preserve `event.error.cause` and lift it with `Effect.failCause`. Use the compiled `@xstate/effect/oxlint` rule at error severity.
- Current focus: build the board on this foundation. Keep a fresh clone working: a cold `bun install --frozen-lockfile` and the full gate must pass. Bun runs the repo; Node `24.18.0` stays on `PATH` for the tools recorded as drift in `AGENTS.md`.
