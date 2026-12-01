# Deploying mighty-board

Docker Compose is the production target. `./board` is a bash entry point that needs only Docker on the host: it builds the installer image and runs every command in a one-off container.

```sh
git clone https://github.com/mi3lix9/board.git && cd board && ./board setup
```

Setup asks four things, writes `.env`, starts the stack and prints the board URL and the MCP connect command. Re-running it keeps your answers.

## Reach

| Reach | Who opens it | Needs | Compose profile |
| --- | --- | --- | --- |
| `domain` | Anyone, over HTTPS | A DNS name pointing at the host, ports 80 and 443 | `domain` (Caddy, automatic certificates) |
| `cloudflare` | Anyone, over HTTPS | A Cloudflare tunnel token, no open ports | `cloudflare` (cloudflared) |
| `local` | This machine only | Nothing | none |

The server always binds `127.0.0.1:${BOARD_PORT:-4100}`. `board.localhost` works for `domain` on one machine: Caddy signs it with its own CA.

For `cloudflare`, create a tunnel in Cloudflare Zero Trust whose public hostname `<domain>` points to `http://server:4100`, then `./board secret set cloudflare-tunnel-token`.

## Commands

All commands take `--json` (one JSON line on stdout). Exit `0` done, `1` failed (the error names one fix), `2` waiting on a person (the ask is exact).

| Command | Does |
| --- | --- |
| `./board setup [--reach domain\|cloudflare\|local] [--domain <host>] [--admin <email>] [--google] [--google-domain <domain>]` | Asks, writes `.env`, starts the stack |
| `./board secret set <name>` | Saves a secret read from a hidden prompt or stdin |
| `./board secret list` | Names and whether each is set, never values |
| `./board doctor` | Checks Docker, compose version, ports, DNS and secrets |
| `./board status` | Services, health and URLs |
| `./board update` | `git pull --ff-only`, rebuild, restart, wait for health |
| `./board backup [--nightly\|--no-nightly]` | Dump to `backups/`, or toggle the nightly service |

State lives in `.board/` (answers in `setup.json`, one file per secret in `secrets/`, rendered `server.env` for the server and `tunnel.env` for cloudflared) and is gitignored.

## Secrets

Secrets never go in `.env`, a flag or a chat. Set each in your own terminal:

| Name                                       | Needed for         |
| ------------------------------------------ | ------------------ |
| `google-client-id`, `google-client-secret` | `--google` sign-in |
| `cloudflare-tunnel-token`                  | `cloudflare` reach |

Google: create an OAuth client and register the redirect URI `<PUBLIC_URL>/api/auth/callback/google`. Sign-in is limited to verified emails in `--google-domain` (default: the admin's domain), which must be a Google Workspace domain, so everyone at it can sign in; a personal Gmail domain is treated as no domain, and a Workspace domain shuts out a Gmail admin. When the admin uses a personal Gmail address, there is no default domain: only the admin's own verified address gets in. To let others in, list their emails in `AUTH_INVITES` in `.env` and run `./board setup` again: with invites listed, setup sets `AUTH_SIGNUP=invite`. `domain` and `cloudflare` require `--google`, because it is the sign-in that proves each email; a `local` board without Google opens sign-up and makes the first person to sign up the owner. Adding Google later: `./board setup --google`, then the two secrets.

## Doctor and status

`./board doctor` fails with one fix per problem (for example a port held by another process, or a domain that does not resolve). `./board status` is read only.

## Updating

`./board update` pulls, rebuilds and restarts. A dirty tree or a diverged branch stops it with the command to run. The pull runs in the installer container, which has no SSH keys or git credentials, so `update` works for public HTTPS clones; for an SSH or private clone, run `git pull --ff-only && docker compose up -d --build --wait` on the host. Data lives in volumes, so a rebuild keeps it.

## Backups

```sh
./board backup
./board backup --nightly
```

`backup` writes `backups/board-<date>-<time>.sql.gz` from Postgres. `--nightly` adds the `backup` profile: one dump every 24 hours, newest 14 kept. Attachments live in the `attachments-data` volume and are not in the dump when `ATTACHMENTS=local`; copy the volume, or use `ATTACHMENTS=r2`.

### Restore

```sh
docker compose stop server
gunzip -c backups/board-<date>.sql.gz | docker compose exec -T postgres psql -U mighty_board mighty_board
docker compose start server
```

Restore into an empty database: `docker compose down -v` first on a fresh host, then `docker compose up -d postgres` and run the restore.

## Coolify

`docker-compose.yml` imports as is: no overrides, and every profile is optional.

1. Add a resource from the Git repository, build pack Docker Compose, file `docker-compose.yml`.
2. Set `AUTH_SECRET`, `PUBLIC_URL`, `AUTH_SIGNUP`, `BOARD_OWNERS` and, for Google, `AUTH_PLATFORMS` as environment variables (`.env.example` lists all).
3. Leave `COMPOSE_PROFILES` empty: Coolify's proxy replaces Caddy and cloudflared. Point its domain at the `server` service on port 4100.

## Settings

`.env.example` lists every setting with its default; `.env.schema` is the source. Compose passes them to the server. `.board/server.env` is read after `.env` and wins.

Integrations (Slack, Linear, GitHub, Telegram) stay off until configured. Set the provider's secrets and channel map, then register `PUBLIC_URL/api/v1/integrations/<provider>/webhook` with the provider.

Who gets in (read by the server; `./board setup` sets `AUTH_SIGNUP=closed` and `BOARD_OWNERS=<admin>`, or `open` and no owner for `local` without Google):

- `AUTH_SIGNUP`: `closed` admits only verified emails in `BOARD_OWNERS`, plus the first person when `BOARD_OWNERS` is empty. `invite` also admits verified `AUTH_INVITES`. `open` admits anyone.
- `BOARD_OWNERS`: comma separated principal ids (`user:<id>`), emails or `*`. Owners can do everything. An email counts only once verified (GitHub sign-in, or a trusted platform such as Google), so prefer ids for password sign-up.
- `BOARD_GRANTS`: per-channel permissions for everyone else, `pattern=principal,principal:perm+perm` joined by `;`, or a JSON array of `{channels, principals, can}`. Permissions: `read`, `post`, `react`, `label`, `manage`.
- `AUTH_INVITES`: emails admitted under `invite`, once verified.

Each configured provider key acts as its own principal with `read`, `post`, `react` and `label` on its linked channels only, never `manage`. An event refused for permission holds its cursor; link the channel or grant access, then restart the server.

MCP sessions: `MCP_SESSION_IDLE_SECONDS` closes idle sessions, `MCP_MAX_SESSIONS` caps all (503), `MCP_MAX_SESSIONS_PER_PRINCIPAL` caps one identity (429).

The image carries the web app: `/` and `/sign-in` serve it. Without Compose the server needs no database: `DATABASE_URL` defaults to `sqlite:data/board.db`. One server process per SQLite file; several instances need Postgres.

## Other targets

| Target | File | State |
| --- | --- | --- |
| Cloudflare (partial) | `apps/infra/targets/cloudflare.ts` | Cloudflare state store |

```sh
alchemy login
bun run plan:cloudflare --stage prod --profile <profile>
bun run deploy:cloudflare --stage prod --profile <profile>
```

Creates the `BoardLogHost` Worker with the board log Durable Objects and the `Attachments` R2 bucket. Gaps:

- The board gateway does not run on Workers yet: the `domain` BoardLog adapter does I/O at construction, and a Worker must build it per request. The target hosts the durable log but nothing serves `/api/v1`, `/mcp` or the UI.
- Auth on Cloudflare (Hyperdrive Postgres or D1) is not wired.

`BOARD_LOG=rivet` stays in the server for anyone who runs their own Rivet pool; no deploy target ships it.

## Not verified

- The Cloudflare target was never deployed.
- `BOARD_LOG=rivet` is untested against a live Rivet.
