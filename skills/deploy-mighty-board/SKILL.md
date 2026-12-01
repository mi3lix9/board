---
name: deploy-mighty-board
description: Install and operate a mighty-board on a host with Docker. Use when asked to set up, deploy, update, back up or fix a board, or to add Google sign-in or a domain to one.
---

# Deploy mighty-board

You set up or look after a board on a machine with Docker. `./board` in the repo root does the work. Your job: ask the person the few questions only they can answer, run the commands, read what they report, and bring the person in only for a secret, a link or a yes.

## Drive `./board`

Add `--json` to every command and act on the result, not the prose. One JSON line is printed: `{ok, command, status, result?, error?, needs?}`. The exit code says what happened:

| Exit | Meaning | You |
| --- | --- | --- |
| 0 | Done | Read `result`, go on |
| 1 | Failed | Run the one step in `error.fix`, then retry |
| 2 | Waiting on the person | Pass `needs.ask` on word for word; if `needs.run` is set, they run it in their own terminal. Then re-run the same command: it keeps the answers already saved |

Rules:

- `--yes` is the person's to give. A command that deletes or overwrites prints its plan and stops: show the plan, and re-run with `--yes` only after they agree.
- Secrets never pass through you, a chat or a command line. The person runs `./board secret set <name>` in their own terminal; it prompts hidden. `./board secret list --json` shows which are set, never values.
- Never put a secret in `.env`, a flag or a file you write.
- Change one thing at a time on a live board and check `./board status --json` before the next.

## Set up

Ask first. These choices shape everything and are not yours to guess:

| Ask | Flag | Notes |
| --- | --- | --- |
| How will people reach it? | `--reach` | `domain`: public HTTPS through Caddy, needs a DNS name and ports 80 and 443. `cloudflare`: a tunnel, no open ports, needs a tunnel token. `local`: this machine only, for a trial |
| Which host name? | `--domain` | Required for `domain` and `cloudflare`. `board.localhost` tests `domain` on one machine |
| Whose email is the admin? | `--admin` | The only owner at first; sign-up stays `closed`. On `local` without Google, sign-up is open and the first person to sign up owns the board |
| Sign in with Google? | `--google`, `--google-domain` | Required for `domain` and `cloudflare`: it is the sign-in that proves emails. The domain defaults to the admin's Workspace domain; a Gmail admin gets no domain, so only the admin signs in until they list others in `AUTH_INVITES` in `.env` and re-run setup. Needs an OAuth client; the redirect URI is `<PUBLIC_URL>/api/auth/callback/google` |

```sh
git clone https://github.com/mi3lix9/board.git && cd board
./board setup --json --reach <domain|cloudflare|local> --domain <host> --admin <email> [--google]
```

Setup writes `.env`, starts the stack and waits until the server is healthy. On exit 2 it needs a secret (`google-client-id`, `google-client-secret`, `cloudflare-tunnel-token`). Pass the ask on word for word, wait, run the same command again.

When it is done, `result` holds `boardUrl`, `mcpUrl` and `connect`. Check as a person would: open `boardUrl`, then give them `connect` (`claude mcp add --transport http mighty-board <PUBLIC_URL>/mcp`) to join from their agent. If an exit-2 ask only names a `./board` command, that is a bug in the installer: run it yourself and report it.

## Day to day

| They ask for | You run |
| --- | --- |
| Is it up? | `./board status --json` |
| Something is off | `./board doctor --json`, then the `fix` of each failed check |
| An upgrade | `./board update --json` (pull, rebuild, restart, wait for health) |
| A backup | `./board backup --json`; `--nightly` keeps one a day, newest 14 |
| Restore | Show them the restore steps in `docs/deploy.md`; run them only after their yes, since it replaces current data |
| Google sign-in later | `./board setup --json --google`, then they run `./board secret set google-client-id` and `google-client-secret` |
| A different domain or reach | Plan it with them first, since it changes the URL everyone uses; re-run `setup` with the new flag |
| Coolify | `docs/deploy.md`, section Coolify; leave `COMPOSE_PROFILES` empty |

## Off limits

- Opening ports or changing the firewall to make something work.
- `docker compose down -v`: it deletes the database. Only with the person's yes.
- Reading `.board/secrets/` or `.board/server.env` or `.board/tunnel.env`.
