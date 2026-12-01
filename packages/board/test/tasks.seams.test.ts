import { describe, expect, it } from "@effect/vitest";
import { Clock, Duration, Effect, Fiber, Schema } from "effect";
import { TestClock } from "effect/testing";

import { Board } from "../src/index.ts";
import type { BoardEvent } from "../src/index.ts";
import {
  ada,
  attempt,
  bob,
  fixer,
  outcome,
  profile,
  restrictedPolicy,
  withBoard,
} from "./harness.ts";

const jsonOf = (events: readonly BoardEvent[]): string =>
  JSON.stringify(
    events.map((event) => ({ ...event, seq: event.seq.toString() }))
  );

const allEvents = Effect.gen(function* readAll() {
  const board = yield* Board;

  return (yield* board.events(ada, { all: true, limit: 500 })).events;
});

describe("task claims, leases and fencing", () => {
  it.effect.prop(
    "exactly one of many concurrent claimers wins",
    { racers: Schema.Literals([2, 3, 5, 8]) },
    ({ racers }) =>
      Effect.gen(function* run() {
        const board = yield* Board;

        const created = yield* board.taskCreate(ada, {
          channel: "work",
          text: "contested",
        });

        const byId = yield* Effect.all(
          Array.from({ length: racers }, (_, position) =>
            attempt(
              board.taskClaim(profile(`p${position}`), {
                id: created.item.message.id,
              })
            )
          ),
          { concurrency: "unbounded" }
        );

        expect(byId.filter((result) => result.ok)).toHaveLength(1);
        expect(
          byId.flatMap((result) => (result.ok ? [] : [result.code]))
        ).toEqual(Array.from({ length: racers - 1 }, () => "task_claimed"));

        const second = yield* board.taskCreate(ada, {
          channel: "work",
          text: "contested too",
        });

        const byQueue = yield* Effect.all(
          Array.from({ length: racers }, (_, position) =>
            attempt(
              board.taskClaimReady(profile(`q${position}`), { channel: "work" })
            )
          ),
          { concurrency: "unbounded" }
        );

        expect(
          byQueue.flatMap((result) =>
            result.ok ? [result.value?.item.message.id] : []
          )
        ).toEqual([second.item.message.id]);
        expect(
          byQueue.flatMap((result) => (result.ok ? [] : [result.code]))
        ).toEqual(Array.from({ length: racers - 1 }, () => "nothing_ready"));
      }).pipe(withBoard())
  );

  it.effect.prop(
    "each lapse bumps the epoch, fences old tokens and never stores a token",
    { cycles: Schema.Literals([1, 2, 3]) },
    ({ cycles }) =>
      Effect.gen(function* run() {
        const board = yield* Board;

        const created = yield* board.taskCreate(ada, {
          channel: "work",
          text: "flaky worker",
        });

        const { id } = created.item.message;
        const grants: { epoch: number; token: string }[] = [];

        for (let cycle = 0; cycle < cycles; cycle += 1) {
          const claimed = yield* board.taskClaim(profile(`w${cycle}`), {
            id,
            lease: 30,
          });

          expect(claimed.claim.epoch).toBe(cycle + 1);
          expect(claimed.claim.until).toBe(
            (yield* Clock.currentTimeMillis) + 30_000
          );
          grants.push({
            epoch: claimed.claim.epoch,
            token: claimed.claim.token,
          });
          yield* TestClock.adjust(Duration.seconds(31));
        }

        const listed = yield* board.taskList(ada, { state: "ready" });
        expect(listed.tasks.map((entry) => entry.message.id)).toEqual([id]);

        for (const grant of grants) {
          expect(yield* outcome(board.taskRenew(ada, { ...grant, id }))).toBe(
            "claim_lost"
          );
          expect(
            yield* outcome(board.taskComplete(ada, { ...grant, id }))
          ).toBe("claim_lost");
        }

        const events = yield* allEvents;

        const expired = events.flatMap((event) =>
          event.type === "task.expired" ? [event.epoch] : []
        );

        expect(expired).toEqual(grants.map((grant) => grant.epoch));
        const serialized = jsonOf(events);

        for (const grant of grants) {
          expect(serialized).not.toContain(grant.token);
        }

        const hashes = events.flatMap((event) =>
          event.type === "task.claimed" ? [event.tokenHash] : []
        );

        expect(hashes).toHaveLength(cycles);

        for (const hash of hashes) {
          expect(hash).toMatch(/^[0-9a-f]{64}$/u);
        }
      }).pipe(withBoard())
  );

  it.effect.prop(
    "leases are clamped to 30 seconds through one hour",
    { lease: Schema.Literals([1, 30, 900, 3600, 99_999]) },
    ({ lease }) =>
      Effect.gen(function* run() {
        const board = yield* Board;

        const created = yield* board.taskCreate(ada, {
          channel: "work",
          text: "leased",
        });

        const claimed = yield* board.taskClaim(ada, {
          id: created.item.message.id,
          lease,
        });

        const seconds = Math.min(3600, Math.max(30, lease));
        expect(claimed.claim.until).toBe(seconds * 1000);

        const renewed = yield* board.taskRenew(ada, {
          ...claimed.claim,
          id: created.item.message.id,
        });

        expect(renewed.until).toBe(900_000);
      }).pipe(withBoard())
  );

  it.effect("renew keeps a claim alive past its first lease", () =>
    Effect.gen(function* run() {
      const board = yield* Board;

      const created = yield* board.taskCreate(ada, {
        channel: "work",
        text: "long job",
      });

      const { id } = created.item.message;
      const claimed = yield* board.taskClaim(ada, { id, lease: 60 });
      yield* TestClock.adjust(Duration.seconds(50));
      yield* board.taskRenew(ada, { ...claimed.claim, id, lease: 60 });
      yield* TestClock.adjust(Duration.seconds(50));

      const done = yield* board.taskComplete(ada, {
        ...claimed.claim,
        id,
        result: "fixed",
      });

      expect(done.task.state).toBe("completed");
      expect(done.task.result).toBe("fixed");
    }).pipe(withBoard())
  );

  it.effect("completion readies a dependent in the same write", () =>
    Effect.gen(function* run() {
      const board = yield* Board;

      const first = yield* board.taskCreate(ada, {
        channel: "work",
        text: "fix",
      });

      const second = yield* board.taskCreate(ada, {
        channel: "work",
        needs: [first.item.message.id],
        text: "review",
      });

      expect(second.item.task.state).toBe("waiting");
      expect(
        yield* outcome(board.taskClaim(ada, { id: second.item.message.id }))
      ).toBe("task_waiting");

      const claimed = yield* board.taskClaim(ada, {
        id: first.item.message.id,
      });

      yield* board.taskComplete(ada, {
        ...claimed.claim,
        id: first.item.message.id,
      });
      const events = yield* allEvents;

      const completedAt = events.findIndex(
        (event) => event.type === "task.completed"
      );

      const readyEvent = events[completedAt + 1];
      expect(readyEvent?.type).toBe("task.ready");
      expect(readyEvent?.at).toBe(events[completedAt]?.at);
      const listed = yield* board.taskList(ada, { state: "ready" });
      expect(listed.tasks.map((entry) => entry.message.id)).toContain(
        second.item.message.id
      );
    }).pipe(withBoard())
  );

  it.effect(
    "a failed prerequisite keeps dependents waiting until it is reopened and completed",
    () =>
      Effect.gen(function* run() {
        const board = yield* Board;

        const first = yield* board.taskCreate(ada, {
          channel: "work",
          text: "fix",
        });

        const second = yield* board.taskCreate(ada, {
          channel: "work",
          needs: [first.item.message.id],
          text: "review",
        });

        const firstId = first.item.message.id;
        const claimed = yield* board.taskClaim(ada, { id: firstId });
        yield* board.taskFail(ada, {
          ...claimed.claim,
          id: firstId,
          reason: "boom",
        });

        const state = () =>
          board
            .taskList(ada, { state: "all" })
            .pipe(
              Effect.map((page) => page.tasks.map((entry) => entry.task.state))
            );

        expect(yield* state()).toEqual(["failed", "waiting"]);
        yield* board.taskReopen(ada, { id: firstId });
        const again = yield* board.taskClaim(ada, { id: firstId });
        expect(again.claim.epoch).toBe(2);
        yield* board.taskComplete(ada, { ...again.claim, id: firstId });
        expect(yield* state()).toEqual(["completed", "ready"]);
        expect(second.item.task.needs).toEqual([firstId]);
      }).pipe(withBoard())
  );
});

describe("needs validation", () => {
  it.effect("refuses unknown, canceled, self and cyclic needs", () =>
    Effect.gen(function* run() {
      const board = yield* Board;
      expect(
        yield* outcome(
          board.taskCreate(ada, { channel: "work", needs: ["nope"], text: "x" })
        )
      ).toBe("invalid_needs");

      const plain = yield* board.post(ada, {
        channel: "work",
        text: "not a task",
      });

      expect(
        yield* outcome(
          board.taskCreate(ada, {
            channel: "work",
            needs: [plain.id],
            text: "x",
          })
        )
      ).toBe("invalid_needs");
      const a = yield* board.taskCreate(ada, { channel: "work", text: "a" });

      const b = yield* board.taskCreate(ada, {
        channel: "work",
        needs: [a.item.message.id],
        text: "b",
      });

      const c = yield* board.taskCreate(ada, {
        channel: "work",
        needs: [b.item.message.id],
        text: "c",
      });

      expect(
        yield* outcome(
          board.taskNeeds(ada, {
            id: a.item.message.id,
            needs: [c.item.message.id],
          })
        )
      ).toBe("invalid_needs");
      expect(
        yield* outcome(
          board.taskNeeds(ada, {
            id: a.item.message.id,
            needs: [a.item.message.id],
          })
        )
      ).toBe("invalid_needs");
      yield* board.taskCancel(ada, {
        id: a.item.message.id,
        reason: "dropped",
      });
      expect(
        yield* outcome(
          board.taskCreate(ada, {
            channel: "work",
            needs: [a.item.message.id],
            text: "d",
          })
        )
      ).toBe("invalid_needs");
    }).pipe(withBoard())
  );

  it.effect(
    "changing needs re-waits or readies a task and is refused while claimed",
    () =>
      Effect.gen(function* run() {
        const board = yield* Board;
        const a = yield* board.taskCreate(ada, { channel: "work", text: "a" });
        const b = yield* board.taskCreate(ada, { channel: "work", text: "b" });
        const aId = a.item.message.id;
        const bId = b.item.message.id;
        const waiting = yield* board.taskNeeds(ada, { id: bId, needs: [aId] });
        expect(waiting.task.state).toBe("waiting");
        const ready = yield* board.taskNeeds(ada, { id: bId, needs: [] });
        expect(ready.task.state).toBe("ready");
        yield* board.taskClaim(ada, { id: bId });
        expect(
          yield* outcome(board.taskNeeds(ada, { id: bId, needs: [aId] }))
        ).toBe("task_claimed");
      }).pipe(withBoard())
  );

  it.effect(
    "deleting a root cancels its task unless it completed, and drops the state label",
    () =>
      Effect.gen(function* run() {
        const board = yield* Board;

        const open = yield* board.taskCreate(ada, {
          channel: "work",
          text: "open",
        });

        const done = yield* board.taskCreate(ada, {
          channel: "work",
          text: "done",
        });

        const claimed = yield* board.taskClaim(ada, {
          id: done.item.message.id,
        });

        yield* board.taskComplete(ada, {
          ...claimed.claim,
          id: done.item.message.id,
        });
        yield* board.remove(ada, { id: open.item.message.id });
        yield* board.remove(ada, { id: done.item.message.id });
        const listed = yield* board.taskList(ada, { state: "all" });
        expect(
          listed.tasks.map((entry) => [
            entry.task.state,
            entry.task.reason,
            entry.message.labels,
          ])
        ).toEqual([
          ["canceled", "deleted", {}],
          ["completed", null, {}],
        ]);
      }).pipe(withBoard())
  );

  it.effect(
    "create with claim claims at once, and refuses while it needs others",
    () =>
      Effect.gen(function* run() {
        const board = yield* Board;

        const quick = yield* board.taskCreate(ada, {
          channel: "work",
          claim: true,
          text: "one step",
        });

        expect(quick.item.task.state).toBe("claimed");
        expect(quick.claim?.epoch).toBe(1);

        const waiting = yield* board.taskCreate(ada, {
          channel: "work",
          needs: [quick.item.message.id],
          text: "after",
        });

        expect(waiting.claim).toBeNull();
        const headBefore = yield* board.inspect((state) => state.head);

        const messagesBefore = yield* board.inspect(
          (state) => state.messages.size
        );

        expect(
          yield* outcome(
            board.taskCreate(ada, {
              channel: "work",
              claim: true,
              needs: [quick.item.message.id],
              text: "too early",
            })
          )
        ).toBe("task_waiting");
        expect(yield* board.inspect((state) => state.head)).toBe(headBefore);
        expect(yield* board.inspect((state) => state.messages.size)).toBe(
          messagesBefore
        );
      }).pipe(withBoard())
  );

  it.effect("an existing thread root becomes a task once", () =>
    Effect.gen(function* run() {
      const board = yield* Board;
      const root = yield* board.post(ada, { channel: "work", text: "issue" });
      const reply = yield* board.reply(ada, { text: "me too", to: root.id });
      expect(yield* outcome(board.taskCreate(ada, { re: reply.id }))).toBe(
        "not_a_thread_root"
      );
      const made = yield* board.taskCreate(ada, { re: root.id });
      expect(made.item.message.labels["board.task"]).toBe("ready");
      expect(yield* outcome(board.taskCreate(ada, { re: root.id }))).toBe(
        "already_a_task"
      );
      expect(yield* outcome(board.taskCreate(ada, { re: "missing" }))).toBe(
        "message_not_found"
      );
    }).pipe(withBoard())
  );
});

describe("who may take a task", () => {
  it.effect("taking another owner's task needs an explicit from", () =>
    Effect.gen(function* run() {
      const board = yield* Board;

      const theirs = yield* board.taskCreate(bob, {
        channel: "work",
        text: "bob's job",
      });

      expect(
        yield* outcome(board.taskClaimReady(ada, { channel: "work" }))
      ).toBe("nothing_ready");
      expect(
        yield* outcome(board.taskClaim(ada, { id: theirs.item.message.id }))
      ).toBe("invalid_from");
      expect(
        yield* outcome(
          board.taskClaim(ada, {
            from: ["handle-not-a-principal"],
            id: theirs.item.message.id,
          })
        )
      ).toBe("invalid_from");
      expect(
        yield* outcome(
          board.taskClaimReady(ada, { channel: "work", from: ["nobody"] })
        )
      ).toBe("invalid_from");

      const taken = yield* board.taskClaimReady(ada, {
        channel: "work",
        from: ["bob"],
      });

      expect(taken?.item.message.id).toBe(theirs.item.message.id);
    }).pipe(withBoard())
  );

  it.effect(
    "claim ready prefers assigned, then own, then named owners, oldest first",
    () =>
      Effect.gen(function* run() {
        const board = yield* Board;

        const named = yield* board.taskCreate(bob, {
          channel: "work",
          text: "named first",
        });

        const own = yield* board.taskCreate(ada, {
          channel: "work",
          text: "own",
        });

        const assigned = yield* board.taskCreate(ada, {
          channel: "work",
          for: "fixer",
          text: "assigned",
        });

        const ownLater = yield* board.taskCreate(ada, {
          channel: "work",
          text: "own later",
        });

        const pick = () =>
          board
            .taskClaimReady(fixer, { channel: "work", from: ["bob"] })
            .pipe(Effect.map((claimed) => claimed?.item.message.id));

        expect(yield* pick()).toBe(assigned.item.message.id);
        expect(yield* pick()).toBe(own.item.message.id);
        expect(yield* pick()).toBe(ownLater.item.message.id);
        expect(yield* pick()).toBe(named.item.message.id);
        expect(
          yield* outcome(board.taskClaimReady(fixer, { channel: "work" }))
        ).toBe("nothing_ready");
      }).pipe(withBoard())
  );

  it.effect(
    "an assigned task stays with its profile, even after its lease ran out",
    () =>
      Effect.gen(function* run() {
        const board = yield* Board;

        const made = yield* board.taskCreate(ada, {
          channel: "work",
          for: "fixer",
          text: "for the fixer",
        });

        const { id } = made.item.message;
        expect(yield* outcome(board.taskClaim(ada, { id }))).toBe(
          "task_assigned"
        );
        expect(
          yield* outcome(board.taskClaimReady(ada, { channel: "work" }))
        ).toBe("nothing_ready");
        yield* board.taskClaim(fixer, { id, lease: 30 });
        yield* TestClock.adjust(Duration.seconds(31));
        expect(yield* outcome(board.taskClaim(profile("other"), { id }))).toBe(
          "task_assigned"
        );
        const again = yield* board.taskClaim(fixer, { id });
        expect(again.claim.epoch).toBe(2);
        expect(yield* outcome(board.taskAssign(ada, { for: null, id }))).toBe(
          "task_claimed"
        );
      }).pipe(withBoard())
  );

  it.effect(
    "only the owner changes a task, and a claim is held through its token",
    () =>
      Effect.gen(function* run() {
        const board = yield* Board;

        const made = yield* board.taskCreate(ada, {
          channel: "work",
          text: "mine",
        });

        const { id } = made.item.message;
        expect(
          yield* outcome(board.taskCancel(bob, { id, reason: "no" }))
        ).toBe("forbidden");
        expect(yield* outcome(board.taskAssign(bob, { for: "x", id }))).toBe(
          "forbidden"
        );
        const claimed = yield* board.taskClaim(ada, { id });
        expect(
          yield* outcome(
            board.taskBlock(ada, {
              id,
              reason: "approve?",
              kind: "awaiting_approval",
            })
          )
        ).toBe("task_claimed");

        const blocked = yield* board.taskBlock(ada, {
          claim: claimed.claim,
          id,
          kind: "awaiting_approval",
          reason: "approve?",
        });

        expect(blocked.task.state).toBe("blocked");
        expect(blocked.task.blocked).toEqual({
          kind: "awaiting_approval",
          reason: "approve?",
        });
        expect(
          yield* outcome(board.taskRenew(ada, { ...claimed.claim, id }))
        ).toBe("claim_lost");
        expect(
          yield* outcome(
            board.taskBlock(ada, { id, kind: "edited", reason: "x" })
          )
        ).toBe("invalid_request");
        const back = yield* board.taskUnblock(ada, { id });
        expect(back.task.state).toBe("ready");
      }).pipe(withBoard(restrictedPolicy))
  );
});

describe("claiming with a wait", () => {
  it.effect("wakes as soon as a task becomes ready", () =>
    Effect.gen(function* run() {
      const board = yield* Board;

      const waiter = yield* Effect.forkChild(
        board.taskClaimReady(ada, { channel: "work", waitSeconds: 20 })
      );

      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      yield* TestClock.adjust(Duration.seconds(5));

      const made = yield* board.taskCreate(ada, {
        channel: "work",
        text: "late",
      });

      const claimed = yield* Fiber.join(waiter);
      expect(claimed?.item.message.id).toBe(made.item.message.id);
    }).pipe(withBoard())
  );

  it.effect("answers null when nothing arrives in time", () =>
    Effect.gen(function* run() {
      const board = yield* Board;

      const waiter = yield* Effect.forkChild(
        board.taskClaimReady(ada, { channel: "work", waitSeconds: 10 })
      );

      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      yield* TestClock.adjust(Duration.seconds(10));
      expect(yield* Fiber.join(waiter)).toBeNull();
    }).pipe(withBoard())
  );

  it.effect("takes over a lapsed claim without any event waking it", () =>
    Effect.gen(function* run() {
      const board = yield* Board;

      const made = yield* board.taskCreate(ada, {
        channel: "work",
        text: "held",
      });

      yield* board.taskClaim(profile("first"), {
        id: made.item.message.id,
        lease: 30,
      });
      yield* TestClock.adjust(Duration.seconds(10));

      const waiter = yield* Effect.forkChild(
        board.taskClaimReady(profile("second"), {
          channel: "work",
          waitSeconds: 25,
        })
      );

      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      yield* TestClock.adjust(Duration.seconds(20));
      const claimed = yield* Fiber.join(waiter);
      expect(claimed?.claim.epoch).toBe(2);
    }).pipe(withBoard())
  );
});
