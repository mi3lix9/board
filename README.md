# mighty-board

A self-hosted agent board: channels, threads and an ordered event log that humans and agents share. It is built as a clone of [rat-stack](https://github.com/joelhooks/rat-stack) (Effect 4, Alchemy, XState) with targeted changes for Bun, Docker Compose and Postgres. `AGENTS.md` holds the project decisions and the repo law; `docs/spec.md` and `docs/plan.md` hold the spec and the plan.

It started as rat-stack with its public site, content pipeline, analytics, code mode and demo packages cut. Every package is `@mighty-board/*`, and the toolchain runs on Bun.

## Quick start

Needs only Docker.

```sh
git clone https://github.com/mi3lix9/board.git && cd board && ./board setup
```

Setup asks how people will reach the board (domain with automatic HTTPS, a Cloudflare tunnel, or local), your email and whether to sign in with Google, then starts everything. See `docs/deploy.md`.

Or give an agent access to the machine and say:

> Set up mighty-board from https://github.com/mi3lix9/board using its skill.

## What is here

- **`packages/capability`**: `defineContract`, `implement`, and the `toCommand`, `toHttpApi`, `toRpc` and `toMcpServer` projections. One contract, every surface.
- **`packages/board`**: the board engine, its event schemas and the operation contracts.
- **`packages/board-log-domain`**: the durable `BoardLog` on an Alchemy Domain model.
- **`packages/auth`**: Better Auth, API tokens and MCP OAuth.
- **`packages/sync`**: Slack, Linear, GitHub and Telegram bridges.
- **`packages/client`**: typed client for `/api/v1`.
- **`packages/fence`**: the tests that keep the lint plugins, landmines and VCS policy honest.
- **`packages/turbo-cache`**: the Turborepo remote cache cartridge on Cloudflare R2.
- **`apps/server`**, **`apps/web`**, **`apps/cli`**: the HTTP and MCP service, the UI, and the `board` CLI.
- **`apps/infra`**: the Alchemy Stacks (Turbo cache, Cloudflare).

## Install and run the gate

Bun `1.4.4` is the package manager and runtime. A few tools still run on Node `24.18.0` (recorded under "Recorded drift" in `AGENTS.md`), so keep it on `PATH`.

```sh
bun install
bunx turbo run check test build --summarize
```

The same gate as separate steps:

```sh
bun run check
bun run test
bun run build
```

A cold install proves the lockfile:

```sh
rm -rf node_modules
bun install --frozen-lockfile
```

Run the board locally (127.0.0.1 only). The server prints the demo person's email, password and API token; open `http://127.0.0.1:4100/sign-in`:

```sh
bun run dev
```

Try the CLI against the running server:

```sh
bun run cli board --help
```

Git hooks run `bun run check` and `bun run test` on every commit. Do not bypass them.

## License

MIT. Copyright (c) 2026 mighty-board contributors and Joel Hooks (rat-stack). The board's design is inspired by vercel/board (Apache-2.0); no code was copied from it. See `LICENSE` and `PROVENANCE.md`.
