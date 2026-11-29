import { describe, expect, it } from "@effect/vitest";
import { Board, BoardLog, fold } from "@mighty-board/board";
import type { Actor, BoardEvent, ClaimHandle } from "@mighty-board/board";
import { Effect, Match, Schema } from "effect";
import { TestClock } from "effect/testing";

import { engineLayer } from "../src/client/demo/demo-board.ts";
import { seedBoard } from "../src/client/demo/seed.ts";
import {
  applyEvents,
  emptyView,
  viewOfState,
} from "../src/domain/board-view.ts";

const actors: readonly Actor[] = [
  { principal: "ada" },
  { principal: "ada", profile: "claude" },
  { principal: "sam", profile: "codex" },
];

const channels = ["errors-www", "work/billing", "prs"] as const;

const who = Schema.Literals([0, 1, 2]);

const target = Schema.Literals([0, 1, 2, 3]);

const CommandSchema = Schema.Union([
  Schema.Struct({
    actor: who,
    channel: Schema.Literals([0, 1, 2]),
    kind: Schema.Literal("post"),
    text: Schema.Literals(["hi", "@ada look"]),
  }),
  Schema.Struct({
    actor: who,
    kind: Schema.Literal("reply"),
    target,
    text: Schema.Literals(["ack", "done"]),
  }),
  Schema.Struct({
    actor: who,
    emoji: Schema.Literals(["👀", "🚀"]),
    kind: Schema.Literal("react"),
    remove: Schema.Boolean,
    target,
  }),
  Schema.Struct({
    actor: who,
    key: Schema.Literals(["sev", "area"]),
    kind: Schema.Literal("label"),
    target,
    unset: Schema.Boolean,
  }),
  Schema.Struct({ actor: who, kind: Schema.Literal("edit"), target }),
  Schema.Struct({ actor: who, kind: Schema.Literal("delete"), target }),
  Schema.Struct({
    actor: who,
    kind: Schema.Literal("task"),
    needs: Schema.Boolean,
    target,
  }),
  Schema.Struct({ actor: who, kind: Schema.Literal("claim"), target }),
  Schema.Struct({
    kind: Schema.Literal("finish"),
    outcome: Schema.Literals(["complete", "fail", "release", "renew"]),
    target,
  }),
  Schema.Struct({
    actor: who,
    kind: Schema.Literal("manage"),
    op: Schema.Literals(["block", "unblock", "cancel", "reopen", "assign"]),
    target,
  }),
  Schema.Struct({
    actor: who,
    channel: Schema.Literals([0, 1, 2]),
    kind: Schema.Literal("open"),
  }),
  Schema.Struct({ actor: who, kind: Schema.Literal("triage") }),
  Schema.Struct({ actor: who, kind: Schema.Literal("escalate"), target }),
  Schema.Struct({
    actor: who,
    kind: Schema.Literal("seen"),
    surface: Schema.Literals(["ui", "mcp"]),
  }),
  Schema.Struct({
    kind: Schema.Literal("advance"),
    seconds: Schema.Literals([20, 61, 400]),
  }),
]);

type Command = typeof CommandSchema.Type;

interface World {
  readonly held: Map<
    string,
    { readonly actor: Actor; readonly handle: ClaimHandle }
  >;
  readonly roots: string[];
}

const actorAt = (index: number): Actor => actors[index] ?? { principal: "ada" };

const rootAt = (world: World, index: number): string | undefined =>
  world.roots.length === 0
    ? undefined
    : world.roots[index % world.roots.length];

const onRoot = <A, E>(
  world: World,
  index: number,
  f: (id: string) => Effect.Effect<A, E>
) => {
  const id = rootAt(world, index);

  return id === undefined ? Effect.void : Effect.ignore(f(id));
};

const run = (world: World, command: Command) =>
  Effect.gen(function* step() {
    const board = yield* Board;

    yield* Match.value(command).pipe(
      Match.discriminatorsExhaustive("kind")({
        advance: ({ seconds }) => TestClock.adjust(`${seconds} seconds`),
        claim: ({ actor, target: index }) =>
          onRoot(world, index, (id) =>
            board.taskClaim(actorAt(actor), { id, lease: 60 }).pipe(
              Effect.tap((claimed) =>
                Effect.sync(() =>
                  world.held.set(id, {
                    actor: actorAt(actor),
                    handle: claimed.claim,
                  })
                )
              )
            )
          ),
        delete: ({ actor, target: index }) =>
          onRoot(world, index, (id) => board.remove(actorAt(actor), { id })),
        edit: ({ actor, target: index }) =>
          onRoot(world, index, (id) =>
            board.edit(actorAt(actor), { id, text: "edited" })
          ),
        escalate: ({ actor, target: index }) =>
          Effect.forEach(world.roots.slice(0, index + 1), (id) =>
            Effect.ignore(
              board.taskBlock(actorAt(actor), {
                id,
                reason: "waiting on a person",
              })
            )
          ),
        finish: ({ outcome, target: index }) =>
          onRoot(world, index, (id) => {
            const held = world.held.get(id);

            if (held === undefined) {
              return Effect.void;
            }

            const input = { ...held.handle, id };

            return Match.value(outcome).pipe(
              Match.when("complete", () =>
                board.taskComplete(held.actor, { ...input, result: "ok" })
              ),
              Match.when("fail", () =>
                board.taskFail(held.actor, { ...input, reason: "broke" })
              ),
              Match.when("release", () => board.taskRelease(held.actor, input)),
              Match.orElse(() =>
                board.taskRenew(held.actor, { ...input, lease: 60 })
              )
            );
          }),
        label: ({ actor, key, target: index, unset }) =>
          onRoot(world, index, (id) =>
            board.label(
              actorAt(actor),
              unset ? { id, unset: [key] } : { id, set: { [key]: "x" } }
            )
          ),
        manage: ({ actor, op, target: index }) =>
          onRoot(world, index, (id) =>
            Match.value(op).pipe(
              Match.when("block", () =>
                board.taskBlock(actorAt(actor), {
                  id,
                  reason: "needs a person",
                })
              ),
              Match.when("unblock", () =>
                board.taskUnblock(actorAt(actor), { id })
              ),
              Match.when("cancel", () =>
                board.taskCancel(actorAt(actor), { id, reason: "dropped" })
              ),
              Match.when("reopen", () =>
                board.taskReopen(actorAt(actor), { id })
              ),
              Match.orElse(() =>
                board.taskAssign(actorAt(actor), { for: "sam", id })
              )
            )
          ),
        open: ({ actor, channel }) =>
          board
            .taskCreate(actorAt(actor), {
              channel: channels[channel] ?? "prs",
              text: "work",
            })
            .pipe(
              Effect.tap((created) =>
                Effect.sync(() => world.roots.unshift(created.item.message.id))
              ),
              Effect.flatMap((created) =>
                board
                  .taskClaim(actorAt(actor), {
                    id: created.item.message.id,
                    lease: 60,
                  })
                  .pipe(
                    Effect.tap((claimed) =>
                      Effect.sync(() =>
                        world.held.set(created.item.message.id, {
                          actor: actorAt(actor),
                          handle: claimed.claim,
                        })
                      )
                    )
                  )
              ),
              Effect.ignore
            ),
        post: ({ actor, channel, text }) =>
          board
            .post(actorAt(actor), { channel: channels[channel] ?? "prs", text })
            .pipe(
              Effect.tap((message) =>
                Effect.sync(() => world.roots.push(message.id))
              ),
              Effect.ignore
            ),
        react: ({ actor, emoji, remove, target: index }) =>
          onRoot(world, index, (id) =>
            board.react(actorAt(actor), { emoji, id, remove })
          ),
        reply: ({ actor, target: index, text }) =>
          onRoot(world, index, (to) =>
            board.reply(actorAt(actor), { text, to })
          ),
        seen: ({ actor, surface }) => board.seen(actorAt(actor), surface),
        triage: ({ actor }) =>
          Effect.all(
            world.roots.map((id) =>
              Effect.all([
                Effect.ignore(board.taskReopen(actorAt(actor), { id })),
                Effect.ignore(board.taskUnblock(actorAt(actor), { id })),
              ])
            )
          ),
        task: ({ actor, needs, target: index }) =>
          onRoot(world, index, (id) =>
            board.taskCreate(actorAt(actor), {
              needs: needs
                ? world.roots.filter((root) => root !== id).slice(0, 1)
                : undefined,
              re: id,
            })
          ),
      })
    );
  });

const Commands = Schema.Array(CommandSchema).check(
  Schema.isMinLength(10),
  Schema.isMaxLength(60)
);

const loggedEvents = Effect.gen(function* allEvents() {
  const log = yield* BoardLog;
  const head = yield* log.head;

  return yield* log.read(0n, Number(head));
});

const drive = (commands: readonly Command[]) =>
  Effect.gen(function* driveBoard() {
    const world: World = { held: new Map(), roots: [] };

    for (const command of commands) {
      yield* run(world, command);
    }

    return yield* loggedEvents;
  });

describe("client view model", () => {
  it.effect.prop(
    "folding any event log into the view model equals the engine's fold",
    { commands: Commands },
    ({ commands }) =>
      Effect.gen(function* foldMatches() {
        const events = yield* drive(commands);

        expect(applyEvents(emptyView, events)).toEqual(
          viewOfState(fold(events))
        );
      }).pipe(Effect.provide(engineLayer)),
    { arbitrary: { runs: 300 } }
  );

  it.effect.prop(
    "a resumed stream that replays events it already applied changes nothing",
    { commands: Commands, split: Schema.Literals([0, 3, 7, 12]) },
    ({ commands, split }) =>
      Effect.gen(function* resumeMatches() {
        const events = yield* drive(commands);
        const cut = Math.min(split, events.length);
        const overlap = Math.max(0, cut - 2);
        const first = applyEvents(emptyView, events.slice(0, cut));
        const resumed = applyEvents(first, events.slice(overlap));

        expect(resumed).toEqual(viewOfState(fold(events)));
      }).pipe(Effect.provide(engineLayer)),
    { arbitrary: { runs: 100 } }
  );

  it.effect("the demo seed folds to the same view as the engine", () =>
    Effect.gen(function* seeded() {
      yield* seedBoard;
      const events: readonly BoardEvent[] = yield* loggedEvents;
      const view = applyEvents(emptyView, events);

      expect(view).toEqual(viewOfState(fold(events)));
      expect(
        new Set(Object.values(view.tasks).map((task) => task.state))
      ).toEqual(
        new Set([
          "waiting",
          "ready",
          "claimed",
          "blocked",
          "completed",
          "failed",
          "canceled",
        ])
      );
    }).pipe(Effect.provide(engineLayer))
  );
});
