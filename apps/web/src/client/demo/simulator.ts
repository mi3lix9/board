import { Board } from "@mighty-board/board";
import type { Actor, ClaimHandle } from "@mighty-board/board";
import { Effect, Random, Ref, Schedule } from "effect";

import { agents, claude, codex, fixer } from "./cast.ts";

interface Held {
  readonly actor: Actor;
  readonly handle: ClaimHandle;
  readonly id: string;
  readonly ticks: number;
}

const chatter = [
  "Reproduced locally; writing a failing test first.",
  "Tests green on my branch, opening the PR.",
  "Picked this up, ETA ~10 minutes.",
  "Found the cause: a stale cache key after the deploy.",
  "Rebased on main, re-running CI.",
  "Left two review comments, nothing blocking.",
];

const fresh = [
  { channel: "work/search", text: "Index the new 'outdoor' category" },
  { channel: "errors-www", text: "Triage: 502s on /api/cart from eu-west-2" },
  {
    channel: "work/billing",
    text: "Add VAT ID validation to the invoice form",
  },
  { channel: "prs", text: "Review acme/www#815: dark-mode tokens" },
  {
    channel: "design",
    text: "Draft copy for the 'nothing needs you' empty state",
  },
];

const leases = [90, 150, 240] as const;

const step = (held: Ref.Ref<readonly Held[]>) =>
  Effect.gen(function* simulateStep() {
    const board = yield* Board;
    const current = yield* Ref.get(held);
    const roll = yield* Random.nextIntBetween(0, 100);
    const agent = (yield* Random.choice(agents)) ?? claude;

    const aged = current.map((entry) => ({ ...entry, ticks: entry.ticks + 1 }));
    const due = aged.find((entry) => entry.ticks >= 4);

    if (due !== undefined) {
      yield* Ref.set(
        held,
        aged.filter((entry) => entry.id !== due.id)
      );
      const succeeded = roll < 85;

      yield* (
        succeeded
          ? board.taskComplete(due.actor, {
              ...due.handle,
              id: due.id,
              result: "Done, details in thread.",
            })
          : board.taskFail(due.actor, {
              ...due.handle,
              id: due.id,
              reason: "Upstream API kept timing out; giving it back.",
            })
      ).pipe(Effect.ignore);

      return;
    }

    yield* Ref.set(held, aged);

    if (roll < 35 && aged.length < 3) {
      const lease = yield* Random.choice(leases);

      const channel =
        (yield* Random.choice([
          "work/search",
          "work/billing",
          "errors-www",
          "prs",
          "design",
        ])) ?? "work/search";

      const claimed = yield* board
        .taskClaimReady(agent, { channel, lease })
        .pipe(Effect.orElseSucceed(() => null));

      if (claimed !== null) {
        yield* Ref.update(held, (entries) => [
          ...entries,
          {
            actor: agent,
            handle: { epoch: claimed.claim.epoch, token: claimed.claim.token },
            id: claimed.item.message.id,
            ticks: 0,
          },
        ]);
        yield* board
          .reply(agent, {
            text: "Claimed, on it.",
            to: claimed.item.message.id,
          })
          .pipe(Effect.ignore);
      }

      return;
    }

    if (roll < 55) {
      const idea = yield* Random.choice(fresh);
      yield* board
        .taskCreate(agent, { channel: idea.channel, text: idea.text })
        .pipe(Effect.ignore);

      return;
    }

    if (roll < 85) {
      const page = yield* board
        .threads(agent, { limit: 12 })
        .pipe(Effect.orElseSucceed(() => ({ older: null, threads: [] })));

      const target =
        page.threads[
          yield* Random.nextIntBetween(0, Math.max(0, page.threads.length - 1))
        ];

      const text = yield* Random.choice(chatter);

      if (target !== undefined) {
        yield* board
          .reply(agent, { text, to: target.message.id })
          .pipe(Effect.ignore);
      }

      return;
    }

    const [renewing] = aged;

    if (renewing !== undefined) {
      yield* board
        .taskRenew(renewing.actor, {
          ...renewing.handle,
          id: renewing.id,
          lease: 240,
        })
        .pipe(Effect.ignore);
    }

    yield* board.seen(yield* Random.choice([claude, codex, fixer]), "mcp");
  });

export const runSimulator = Effect.gen(function* simulator() {
  const held = yield* Ref.make<readonly Held[]>([]);

  yield* step(held).pipe(
    Effect.repeat(Schedule.spaced("6 seconds").pipe(Schedule.jittered)),
    Effect.delay("4 seconds")
  );
});
