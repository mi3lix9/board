import { describe, expect, it } from "@effect/vitest";
import { Duration, Effect, Match, Schema } from "effect";
import { TestClock } from "effect/testing";

import { Board } from "../src/index.ts";
import type { BoardService, TaskStateName } from "../src/index.ts";
import { ada, attempt, outcome, withBoard } from "./harness.ts";

const LEASE_MS = 900_000;

const index = Schema.Literals([0, 1, 2, 3, 4, 5]);

const token = Schema.Literals(["current", "stale"]);

const CommandSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("create"),
    needs: Schema.Array(index).check(Schema.isMaxLength(3)),
  }),
  Schema.Struct({ kind: Schema.Literal("claim"), target: index }),
  Schema.Struct({ kind: Schema.Literal("runComplete"), target: index }),
  Schema.Struct({ kind: Schema.Literal("runFail"), target: index }),
  Schema.Struct({ kind: Schema.Literal("runRelease"), target: index }),
  Schema.Struct({ kind: Schema.Literal("renew"), target: index, token }),
  Schema.Struct({
    how: Schema.Literals(["complete", "fail", "release"]),
    kind: Schema.Literal("finish"),
    target: index,
    token,
  }),
  Schema.Struct({ kind: Schema.Literal("cancel"), target: index }),
  Schema.Struct({ kind: Schema.Literal("reopen"), target: index }),
  Schema.Struct({ kind: Schema.Literal("block"), target: index }),
  Schema.Struct({ kind: Schema.Literal("unblock"), target: index }),
  Schema.Struct({
    kind: Schema.Literal("advance"),
    minutes: Schema.Literals([0, 1, 5, 10, 15, 16, 70]),
  }),
]);

type Command = typeof CommandSchema.Type;

type Finish = "complete" | "fail" | "release";

type Kind = "current" | "stale";

interface RefTask {
  epoch: number;
  grant: { readonly epoch: number; readonly token: string } | null;
  readonly id: string;
  readonly needs: readonly number[];
  state: TaskStateName;
  until: number;
}

interface World {
  readonly board: BoardService;
  readonly model: RefTask[];
  now: number;
  serial: number;
}

const claimCodes: Record<TaskStateName, string> = {
  blocked: "task_blocked",
  canceled: "task_finished",
  claimed: "task_claimed",
  completed: "task_finished",
  failed: "task_finished",
  ready: "ok",
  waiting: "task_waiting",
};

const blockCodes: Record<TaskStateName, string> = {
  blocked: "ok",
  canceled: "task_finished",
  claimed: "task_claimed",
  completed: "task_finished",
  failed: "task_finished",
  ready: "ok",
  waiting: "ok",
};

const expire = (world: World): void => {
  for (const task of world.model) {
    if (task.state === "claimed" && task.until <= world.now) {
      task.state = "ready";
    }
  }
};

const needsDone = (world: World, task: RefTask): boolean =>
  task.needs.every((need) => world.model[need]?.state === "completed");

const holds = (task: RefTask, kind: Kind): boolean =>
  kind === "current" &&
  task.grant !== null &&
  task.state === "claimed" &&
  task.grant.epoch === task.epoch;

const handleOf = (task: RefTask, kind: Kind) => ({
  epoch: task.grant?.epoch ?? 1,
  id: task.id,
  token: kind === "current" ? (task.grant?.token ?? "none") : "bogus",
});

const targetOf = (world: World, position: number): RefTask | undefined =>
  world.model[position % world.model.length];

const snapshot = (world: World) =>
  Effect.gen(function* compare() {
    const listed = yield* world.board.taskList(ada, { state: "all" });
    expect(
      listed.tasks.map((entry) => [
        entry.message.id,
        entry.task.state,
        entry.task.epoch,
      ])
    ).toEqual(world.model.map((task) => [task.id, task.state, task.epoch]));

    for (const entry of listed.tasks) {
      expect(entry.message.labels["board.task"]).toBe(entry.task.state);
    }
  });

const create = (world: World, wanted: readonly number[]) =>
  Effect.gen(function* createTask() {
    const needs = [
      ...new Set(
        wanted.flatMap((need) =>
          world.model.length === 0 ? [] : [need % world.model.length]
        )
      ),
    ];

    world.serial += 1;

    const result = yield* attempt(
      world.board.taskCreate(ada, {
        channel: "work",
        needs: needs.map((need) => world.model[need]?.id ?? ""),
        text: `task ${world.serial}`,
      })
    );

    const refused = needs.some(
      (need) => world.model[need]?.state === "canceled"
    );

    expect(result.ok).toBe(!refused);

    if (!result.ok) {
      expect(result.code).toBe("invalid_needs");

      return;
    }

    const created: RefTask = {
      epoch: 0,
      grant: null,
      id: result.value.item.message.id,
      needs,
      state: "ready",
      until: 0,
    };

    created.state =
      needs.length > 0 && !needsDone(world, created) ? "waiting" : "ready";
    world.model.push(created);
  });

const claim = (world: World, target: RefTask) =>
  Effect.gen(function* claimTask() {
    const result = yield* attempt(
      world.board.taskClaim(ada, { id: target.id })
    );

    const expected = claimCodes[target.state];

    if (!result.ok) {
      expect(result.code).toBe(expected);

      return false;
    }

    expect(expected).toBe("ok");
    target.epoch += 1;
    target.state = "claimed";
    target.until = world.now + LEASE_MS;
    target.grant = {
      epoch: result.value.claim.epoch,
      token: result.value.claim.token,
    };
    expect(result.value.claim.epoch).toBe(target.epoch);
    expect(result.value.claim.until).toBe(target.until);

    return true;
  });

const readyDependents = (world: World, done: RefTask): void => {
  for (const other of world.model) {
    if (
      other.state === "waiting" &&
      other.needs.some((need) => world.model[need] === done) &&
      needsDone(world, other)
    ) {
      other.state = "ready";
    }
  }
};

const finishCall = (world: World, target: RefTask, how: Finish, kind: Kind) => {
  const call = handleOf(target, kind);

  if (how === "release") {
    return world.board.taskRelease(ada, call);
  }

  if (how === "complete") {
    return world.board.taskComplete(ada, call);
  }

  return world.board.taskFail(ada, { ...call, reason: "no" });
};

const settle = (world: World, target: RefTask, how: Finish, kind: Kind) =>
  Effect.gen(function* settleTask() {
    const result = yield* outcome(finishCall(world, target, how, kind));
    const valid = holds(target, kind);
    expect(result).toBe(valid ? "ok" : "claim_lost");

    if (!valid) {
      return;
    }

    if (how === "release") {
      target.state = "ready";
    } else if (how === "fail") {
      target.state = "failed";
    } else {
      target.state = "completed";
      readyDependents(world, target);
    }
  });

const runThrough = (world: World, target: RefTask, how: Finish) =>
  Effect.gen(function* claimThenSettle() {
    if (yield* claim(world, target)) {
      yield* settle(world, target, how, "current");
    }
  });

const renew = (world: World, target: RefTask, kind: Kind) =>
  Effect.gen(function* renewClaim() {
    const result = yield* outcome(
      world.board.taskRenew(ada, handleOf(target, kind))
    );

    const valid = holds(target, kind);
    expect(result).toBe(valid ? "ok" : "claim_lost");

    if (valid) {
      target.until = world.now + LEASE_MS;
    }
  });

const cancel = (world: World, target: RefTask) =>
  Effect.gen(function* cancelTask() {
    const result = yield* outcome(
      world.board.taskCancel(ada, { id: target.id, reason: "no" })
    );

    const finished = target.state === "completed";
    expect(result).toBe(finished ? "task_finished" : "ok");

    if (!finished) {
      target.state = "canceled";
    }
  });

const reopen = (world: World, target: RefTask) =>
  Effect.gen(function* reopenTask() {
    const result = yield* outcome(
      world.board.taskReopen(ada, { id: target.id })
    );

    const finished =
      target.state === "completed" || target.state === "canceled";

    expect(result).toBe(finished ? "task_finished" : "ok");

    if (target.state === "failed") {
      target.state = "ready";
    }
  });

const block = (world: World, target: RefTask) =>
  Effect.gen(function* blockTask() {
    const result = yield* outcome(
      world.board.taskBlock(ada, { id: target.id, reason: "wait" })
    );

    const expected = blockCodes[target.state];
    expect(result).toBe(expected);

    if (expected === "ok") {
      target.state = "blocked";
    }
  });

const unblock = (world: World, target: RefTask) =>
  Effect.gen(function* unblockTask() {
    const result = yield* outcome(
      world.board.taskUnblock(ada, { id: target.id })
    );

    expect(result).toBe("ok");

    if (target.state === "blocked") {
      target.state = needsDone(world, target) ? "ready" : "waiting";
    }
  });

const advance = (world: World, minutes: number) =>
  Effect.gen(function* moveClock() {
    if (minutes > 0) {
      yield* TestClock.adjust(Duration.minutes(minutes));
      world.now += minutes * 60_000;
    }
  });

const onTarget = (
  world: World,
  position: number,
  act: (target: RefTask) => Effect.Effect<unknown>
) => {
  const target = targetOf(world, position);

  return target === undefined ? Effect.void : act(target);
};

const step = (world: World, command: Command) =>
  Match.value(command).pipe(
    Match.discriminatorsExhaustive("kind")({
      advance: (found) => advance(world, found.minutes),
      block: (found) =>
        onTarget(world, found.target, (target) => block(world, target)),
      cancel: (found) =>
        onTarget(world, found.target, (target) => cancel(world, target)),
      claim: (found) =>
        onTarget(world, found.target, (target) => claim(world, target)),
      create: (found) => create(world, found.needs),
      finish: (found) =>
        onTarget(world, found.target, (target) =>
          settle(world, target, found.how, found.token)
        ),
      reopen: (found) =>
        onTarget(world, found.target, (target) => reopen(world, target)),
      renew: (found) =>
        onTarget(world, found.target, (target) =>
          renew(world, target, found.token)
        ),
      runComplete: (found) =>
        onTarget(world, found.target, (target) =>
          runThrough(world, target, "complete")
        ),
      runFail: (found) =>
        onTarget(world, found.target, (target) =>
          runThrough(world, target, "fail")
        ),
      runRelease: (found) =>
        onTarget(world, found.target, (target) =>
          runThrough(world, target, "release")
        ),
      unblock: (found) =>
        onTarget(world, found.target, (target) => unblock(world, target)),
    })
  );

const TaskCommands = Schema.Array(CommandSchema).check(
  Schema.isMinLength(12),
  Schema.isMaxLength(40)
);

describe("task state machine against a reference model", () => {
  it.effect.prop(
    "states, epochs, leases and readiness match the model after every command",
    { commands: TaskCommands },
    ({ commands }) =>
      Effect.gen(function* run() {
        const world: World = {
          board: yield* Board,
          model: [],
          now: 0,
          serial: 0,
        };

        yield* create(world, []);
        yield* create(world, []);
        yield* create(world, [0]);
        yield* create(world, [1, 2]);

        for (const command of commands) {
          expire(world);
          yield* step(world, command);
          expire(world);
          yield* snapshot(world);
        }
      }).pipe(withBoard()),
    { arbitrary: { runs: 300 } }
  );
});
