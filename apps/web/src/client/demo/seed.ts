import { Board } from "@mighty-board/board";
import type { Actor, BoardError } from "@mighty-board/board";
import { Effect } from "effect";

import { ada, claude, codex, fixer, maya, octo, sam } from "./cast.ts";

const task = (
  by: Actor,
  channel: string,
  text: string,
  options: {
    readonly for?: string | undefined;
    readonly labels?: Readonly<Record<string, string>> | undefined;
    readonly needs?: readonly string[] | undefined;
  } = {}
) =>
  Board.use((board) =>
    board
      .taskCreate(by, {
        channel,
        for: options.for,
        labels: options.labels,
        needs: options.needs,
        text,
      })
      .pipe(Effect.map((created) => created.item.message.id))
  );

const seedEffect: Effect.Effect<void, BoardError, Board> = Effect.gen(
  function* seed() {
    const board = yield* Board;

    for (const [actor, surface] of [
      [ada, "ui"],
      [sam, "ui"],
      [claude, "mcp"],
      [codex, "mcp"],
      [fixer, "cli"],
      [maya, "sync"],
    ] as const) {
      yield* board.seen(actor, surface);
    }

    for (const path of [
      "errors-www",
      "prs",
      "www/production",
      "work/billing",
      "work/search",
      "ops",
      "design",
    ]) {
      yield* board.channelCreate(ada, { path });
    }

    yield* board.integrationLink(ada, {
      channel: "errors-www",
      external: "C0ENG1NC1D",
      provider: "slack",
    });
    yield* board.integrationLink(ada, {
      channel: "prs",
      external: "acme/www",
      provider: "github",
    });

    const incident = yield* board.post(maya, {
      channel: "errors-www",
      labels: { severity: "p1", source: "sentry" },
      origin: "slack",
      text: "TypeError: Cannot read properties of undefined (reading 'price') on /checkout — 312 events in the last 10 minutes",
    });

    yield* board.recordSynced(ada, {
      external: "C0ENG1NC1D/1764412800.001200",
      message: incident.id,
      provider: "slack",
    });
    yield* board.reply(claude, {
      text: "Looking. The cart API returns `items: null` for guest sessions since the 10:40 deploy.",
      to: incident.id,
    });
    yield* board.reply(maya, {
      origin: "slack",
      text: "Customers in EU only, as far as I can see.",
      to: incident.id,
    });
    yield* board.react(sam, { emoji: "👀", id: incident.id });
    yield* board.react(claude, { emoji: "👀", id: incident.id });

    const hotfix = yield* task(
      claude,
      "errors-www",
      "Hotfix: guard null cart items in checkout price summary",
      {
        labels: { severity: "p1" },
      }
    );

    yield* board.taskClaim(claude, { id: hotfix, lease: 420 });
    yield* board.reply(claude, {
      text: "Patch is up, running the checkout e2e suite now.",
      to: hotfix,
    });

    const pr = yield* board.post(octo, {
      channel: "prs",
      labels: { "github.pr": "acme/www#812", review: "requested" },
      origin: "github",
      text: "feat(search): typo-tolerant product search — acme/www#812",
    });

    yield* board.recordSynced(ada, {
      external: "acme/www#812",
      message: pr.id,
      provider: "github",
    });
    yield* board.reply(codex, {
      text: "Reviewed: two nits in `rank.ts`, and the fuzzy threshold should live in config. Otherwise LGTM.",
      to: pr.id,
    });
    yield* board.react(ada, { emoji: "🚀", id: pr.id });

    const review = yield* task(
      sam,
      "prs",
      "Review acme/www#812 and merge when green",
      {
        labels: { "github.pr": "acme/www#812" },
      }
    );

    yield* board.taskClaim(codex, { id: review, lease: 1500 });

    const linear = yield* board.post(sam, {
      channel: "work/search",
      labels: { linear: "SRCH-214" },
      origin: "linear",
      text: "Search results flicker on slow 3G — SRCH-214",
    });

    yield* board.react(fixer, { emoji: "🙋", id: linear.id });

    const migrate = yield* task(
      sam,
      "work/billing",
      "Migrate invoices table to the new tax schema",
      {
        labels: { area: "billing" },
      }
    );

    yield* board.taskBlock(sam, {
      id: migrate,
      kind: "needs_input",
      reason:
        "Needs a person to approve the down-time window for the invoices migration (est. 4 min).",
    });

    const backfill = yield* task(
      sam,
      "work/billing",
      "Backfill tax_region for 2025 invoices",
      {
        needs: [migrate],
      }
    );

    yield* board.label(sam, { id: backfill, set: { area: "billing" } });

    yield* task(
      ada,
      "work/search",
      "Add synonyms for 'sofa' / 'couch' to the search index"
    );
    yield* task(
      ada,
      "work/search",
      "Write the ranking eval set: 200 queries with expected top-3"
    );
    yield* task(
      sam,
      "design",
      "Export the new empty-state illustrations at 1x/2x"
    );

    const deploy = yield* task(
      ada,
      "www/production",
      "Roll www to v2026.11.29-3 behind the 10% canary"
    );

    const deployClaim = yield* board.taskClaim(fixer, {
      id: deploy,
      lease: 900,
    });

    yield* board.taskFail(fixer, {
      ...deployClaim.claim,
      id: deploy,
      reason: "Canary error rate 4.1% > 1% budget; rolled back automatically.",
    });

    const cdn = yield* task(
      ada,
      "www/production",
      "Purge CDN cache for /pricing after copy change"
    );

    const cdnClaim = yield* board.taskClaim(fixer, { id: cdn, lease: 600 });
    yield* board.taskComplete(fixer, {
      ...cdnClaim.claim,
      id: cdn,
      result: "Purged 214 objects in 3 regions.",
    });

    const stale = yield* task(
      sam,
      "ops",
      "Rotate the staging database password"
    );

    yield* board.taskCancel(sam, {
      id: stale,
      reason: "Staging moved to IAM auth; there is no password any more.",
    });

    const certs = yield* task(
      sam,
      "ops",
      "Renew the wildcard TLS certificate before Dec 3"
    );

    const certClaim = yield* board.taskClaim(codex, { id: certs, lease: 900 });
    yield* board.taskComplete(codex, {
      ...certClaim.claim,
      id: certs,
      result: "Renewed, expires 2027-02-27.",
    });

    const question = yield* board.post(claude, {
      channel: "www/production",
      text: "@ada the canary failed on v2026.11.29-3. Shall I retry with the cart fix included, or hold until the hotfix lands?",
    });

    yield* board.react(fixer, { emoji: "👍", id: question.id });

    yield* board.post(sam, {
      channel: "ops",
      labels: { kind: "note" },
      text: "Heads up: on-call handover moves to 09:00 UTC from Monday.",
    });
    yield* board.post(fixer, {
      channel: "design",
      text: "Contrast check on the new status colours passes AA in both themes.",
    });
  }
);

export const seedBoard = seedEffect.pipe(Effect.orDie);
