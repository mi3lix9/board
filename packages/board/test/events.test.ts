import { describe, expect, it } from "@effect/vitest";
import { Duration, Effect, Fiber, Schema } from "effect";
import { TestClock } from "effect/testing";

import { Board } from "../src/index.ts";
import type { Actor, EventFilter, Permission, Policy } from "../src/index.ts";
import { ada, bob, outcome, withBoard } from "./harness.ts";

const Spec = Schema.Struct({
  author: Schema.Literals([0, 1]),
  channel: Schema.Literals(["a", "a/x", "b"]),
  label: Schema.Literals(["x", "y", "none"]),
  text: Schema.Literals(["deploy now", "ping @bob", "Deploy later", "hello"]),
});

const Filter = Schema.Struct({
  by: Schema.Literals(["ada", "bob", "none"]),
  channel: Schema.Literals(["a", "a/", "b", "none"]),
  label: Schema.Literals(["x", "y", "none"]),
  mentions: Schema.Literals(["bob", "@bob", "ada", "none"]),
  text: Schema.Literals(["deploy", "HELLO", "none"]),
});

type PostedSpec = typeof Spec.Type;

type ThreadQuery = typeof Filter.Type;

const inChannel = (filter: ThreadQuery, spec: PostedSpec): boolean => {
  if (filter.channel === "none") {
    return true;
  }

  return filter.channel.endsWith("/")
    ? spec.channel.startsWith(filter.channel)
    : spec.channel === filter.channel;
};

const authorName = (spec: PostedSpec): string =>
  spec.author === 0 ? "ada" : "bob";

const specMatches = (filter: ThreadQuery, spec: PostedSpec): boolean => {
  const lowered = spec.text.toLowerCase();

  return (
    inChannel(filter, spec) &&
    (filter.label === "none" || spec.label === filter.label) &&
    (filter.by === "none" || filter.by === authorName(spec)) &&
    (filter.mentions === "none" ||
      lowered.includes(`@${filter.mentions.replace("@", "")}`)) &&
    (filter.text === "none" || lowered.includes(filter.text.toLowerCase()))
  );
};

const hasPermission = (
  granted: readonly Permission[],
  permission: Permission
): boolean => granted.includes(permission) || granted.includes("manage");

const expectedCode = (
  granted: readonly Permission[],
  permission: Permission,
  denied: string,
  absent: string
): string => {
  if (!hasPermission(granted, "read")) {
    return absent;
  }

  return hasPermission(granted, permission) ? "ok" : denied;
};

describe("wait", () => {
  it.effect("resolves with the first matching event and ignores the rest", () =>
    Effect.gen(function* run() {
      const board = yield* Board;

      const waiter = yield* Effect.forkChild(
        board.wait(ada, { filter: { channel: "ops" }, timeoutSeconds: 20 })
      );

      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      yield* board.post(ada, { channel: "other", text: "noise" });
      const wanted = yield* board.post(ada, { channel: "ops", text: "signal" });
      const page = yield* Fiber.join(waiter);
      expect(
        page.events.flatMap((event) =>
          event.type === "message.posted" ? [event.message] : []
        )
      ).toEqual([wanted.id]);
    }).pipe(withBoard())
  );

  it.effect(
    "returns an empty page with the same cursor when the time runs out",
    () =>
      Effect.gen(function* run() {
        const board = yield* Board;
        yield* board.post(ada, { channel: "ops", text: "before" });
        const start = yield* board.events(ada, {});

        const waiter = yield* Effect.forkChild(
          board.wait(ada, { after: start.cursor, timeoutSeconds: 5 })
        );

        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        yield* TestClock.adjust(Duration.seconds(5));
        const page = yield* Fiber.join(waiter);
        expect(page.events).toEqual([]);
        expect(page.cursor).toBe(start.cursor);
      }).pipe(withBoard())
  );

  it.effect(
    "answers at once when matching events already sit after the cursor",
    () =>
      Effect.gen(function* run() {
        const board = yield* Board;

        const posted = yield* board.post(ada, {
          channel: "ops",
          text: "old news",
        });

        const page = yield* board.wait(ada, { after: "0", timeoutSeconds: 20 });
        expect(
          page.events.flatMap((event) =>
            event.type === "message.posted" ? [event.message] : []
          )
        ).toEqual([posted.id]);
      }).pipe(withBoard())
  );

  it.effect("refuses a cursor the board never issued", () =>
    Effect.gen(function* run() {
      const board = yield* Board;
      yield* board.post(ada, { channel: "a", text: "exists" });
      expect(yield* outcome(board.events(ada, { after: "12abc" }))).toBe(
        "invalid_cursor"
      );
      expect(yield* outcome(board.wait(ada, { after: "-1" }))).toBe(
        "invalid_cursor"
      );
      expect(
        yield* outcome(board.messages(ada, { after: "x", channel: "a" }))
      ).toBe("invalid_cursor");
    }).pipe(withBoard())
  );
});

describe("event filters", () => {
  const initial = Schema.Literals(["a", "b"]);
  const change = Schema.Literals(["a", "b", "unset"]);
  const wanted = Schema.Literals(["a", "b", "c"]);

  it.effect.prop(
    "a label event matches when its message matched before or after the change",
    { change, initial, wanted },
    (input) =>
      Effect.gen(function* run() {
        const board = yield* Board;

        const root = yield* board.post(ada, {
          channel: "ops",
          labels: { status: input.initial },
          text: "item",
        });

        const start = yield* board.events(ada, {});
        yield* board.label(
          ada,
          input.change === "unset"
            ? { id: root.id, unset: ["status"] }
            : { id: root.id, set: { status: input.change } }
        );
        const changed = input.change === "unset" ? undefined : input.change;
        const emitted = changed !== input.initial;

        const page = yield* board.events(ada, {
          after: start.cursor,
          filter: { labels: { status: input.wanted } },
        });

        const matches =
          input.initial === input.wanted || changed === input.wanted;

        expect(page.events.length).toBe(emitted && matches ? 1 : 0);
      }).pipe(withBoard())
  );

  it.effect(
    "reactions follow their message's labels, and a delete matches by what it was",
    () =>
      Effect.gen(function* run() {
        const board = yield* Board;

        const root = yield* board.post(ada, {
          channel: "ops",
          labels: { status: "open" },
          text: "item",
        });

        const other = yield* board.post(ada, { channel: "ops", text: "plain" });
        const start = yield* board.events(ada, {});
        yield* board.react(ada, { emoji: "eyes", id: root.id });
        yield* board.react(ada, { emoji: "eyes", id: other.id });
        yield* board.remove(ada, { id: root.id });

        const page = yield* board.events(ada, {
          after: start.cursor,
          filter: { labels: { status: "open" } },
        });

        expect(page.events.map((event) => event.type)).toEqual([
          "reaction.added",
          "message.deleted",
        ]);
      }).pipe(withBoard())
  );

  it.effect("events page through the log exactly once for any page size", () =>
    Effect.gen(function* run() {
      const board = yield* Board;

      for (let count = 0; count < 7; count += 1) {
        yield* board.post(ada, { channel: "ops", text: `post ${count}` });
      }

      const whole = yield* board.events(ada, { all: true, limit: 500 });

      for (const limit of [1, 2, 3, 5]) {
        const seen: bigint[] = [];
        let cursor: string | undefined;

        for (;;) {
          const page = yield* board.events(ada, {
            after: cursor,
            all: true,
            limit,
          });

          if (page.events.length === 0) {
            break;
          }

          seen.push(...page.events.map((event) => event.seq));
          ({ cursor } = page);
        }

        expect(seen).toEqual(whole.events.map((event) => event.seq));
      }
    }).pipe(withBoard())
  );

  it.effect.prop(
    "thread filters are ANDed and match what a plain predicate says",
    {
      filter: Filter,
      specs: Schema.Array(Spec).check(Schema.isMaxLength(8)),
    },
    ({ filter, specs }) =>
      Effect.gen(function* run() {
        const board = yield* Board;
        const authors: readonly Actor[] = [ada, bob];
        const posted = [];

        for (const spec of specs) {
          const message = yield* board.post(authors[spec.author] ?? ada, {
            channel: spec.channel,
            labels: spec.label === "none" ? {} : { k: spec.label },
            text: spec.text,
          });

          posted.push({ id: message.id, spec });
        }

        const query: EventFilter = {
          by: filter.by === "none" ? undefined : filter.by,
          channel: filter.channel === "none" ? undefined : filter.channel,
          labels: filter.label === "none" ? undefined : { k: filter.label },
          mentions: filter.mentions === "none" ? undefined : filter.mentions,
          text: filter.text === "none" ? undefined : filter.text,
        };

        const listed = yield* board.threads(ada, { filter: query, limit: 200 });

        const expected = posted.flatMap(({ id, spec }) =>
          specMatches(filter, spec) ? [id] : []
        );

        expect(
          listed.threads.map((summary) => summary.message.id).toSorted()
        ).toEqual(expected.toSorted());
      }).pipe(withBoard())
  );
});

describe("grants", () => {
  const subset = Schema.Array(
    Schema.Literals(["read", "post", "react", "label", "manage"])
  ).check(Schema.isMaxLength(5));

  it.effect.prop(
    "each operation needs its permission, and unreadable channels look absent",
    { granted: subset },
    ({ granted }) =>
      Effect.gen(function* run() {
        const board = yield* Board;
        const root = yield* board.post(ada, { channel: "room", text: "root" });

        const readable = hasPermission(granted, "read");

        expect(
          yield* outcome(board.post(bob, { channel: "room", text: "hi" }))
        ).toBe(expectedCode(granted, "post", "forbidden", "channel_not_found"));
        expect(
          yield* outcome(board.react(bob, { emoji: "eyes", id: root.id }))
        ).toBe(
          expectedCode(granted, "react", "forbidden", "message_not_found")
        );
        expect(
          yield* outcome(board.label(bob, { id: root.id, set: { k: "v" } }))
        ).toBe(
          expectedCode(granted, "label", "forbidden", "message_not_found")
        );
        expect(yield* outcome(board.thread(bob, { id: root.id }))).toBe(
          expectedCode(granted, "read", "forbidden", "message_not_found")
        );
        const channels = yield* board.channelList(bob);
        expect(channels.map((channel) => channel.path)).toEqual(
          readable ? ["room"] : []
        );
      }).pipe(
        withBoard({
          grants: [
            {
              can: granted,
              channels: ["room"],
              principals: ["bob"],
            },
          ],
          owners: ["ada"],
        } satisfies Policy)
      )
  );

  it.effect(
    "a reader never sees events from channels it cannot read, even while waiting",
    () =>
      Effect.gen(function* run() {
        const board = yield* Board;
        yield* board.post(ada, { channel: "private", text: "secret" });
        yield* board.post(ada, { channel: "pub/news", text: "open" });
        const page = yield* board.events(bob, { all: true });

        const visible = page.events.flatMap((event) =>
          event.type === "message.posted" ? [event.channel] : []
        );

        expect(visible).toEqual(["pub/news"]);

        const waiter = yield* Effect.forkChild(
          board.wait(bob, { timeoutSeconds: 5 })
        );

        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        yield* board.post(ada, { channel: "private", text: "more secrets" });
        yield* TestClock.adjust(Duration.seconds(5));
        expect((yield* Fiber.join(waiter)).events).toEqual([]);
      }).pipe(
        withBoard({
          grants: [
            { can: ["read", "post"], channels: ["pub/"], principals: ["bob"] },
          ],
          owners: ["ada"],
        })
      )
  );

  it.effect("me lists what a principal may do", () =>
    Effect.gen(function* run() {
      const board = yield* Board;
      const owner = yield* board.me({ principal: "ada", profile: "fixer" });
      expect(owner.display).toBe("fixer via ada");
      expect(owner.can).toEqual([
        { can: ["read", "post", "react", "label", "manage"], channels: "*" },
      ]);
      const guest = yield* board.me(bob);
      expect(guest.can).toEqual([{ can: ["read"], channels: "pub/" }]);
    }).pipe(
      withBoard({
        grants: [{ can: ["read"], channels: ["pub/"], principals: ["bob"] }],
        owners: ["ada"],
      })
    )
  );
});

describe("presence", () => {
  const Step = Schema.Struct({
    actor: Schema.Literals([0, 1]),
    minutes: Schema.Literals([0, 1, 10]),
    surface: Schema.Literals(["ui", "mcp"]),
  });

  it.effect.prop(
    "lists exactly the actors seen within the window, with every surface they used",
    {
      steps: Schema.Array(Step).check(Schema.isMaxLength(10)),
      within: Schema.Literals([30, 300, 3600]),
    },
    ({ steps, within }) =>
      Effect.gen(function* run() {
        const board = yield* Board;
        const people: readonly Actor[] = [ada, bob];
        const seen = new Map<number, { at: number; surfaces: Set<string> }>();
        let now = 0;

        for (const step of steps) {
          yield* board.seen(people[step.actor] ?? ada, step.surface);
          const known = seen.get(step.actor);

          if (known === undefined) {
            seen.set(step.actor, {
              at: now,
              surfaces: new Set([step.surface]),
            });
          } else if (
            !(known.surfaces.has(step.surface) && now - known.at < 30_000)
          ) {
            known.at = now;
            known.surfaces.add(step.surface);
          }

          if (step.minutes > 0) {
            yield* TestClock.adjust(Duration.minutes(step.minutes));
            now += step.minutes * 60_000;
          }
        }

        const listed = yield* board.presenceList(ada, within);

        const expected = [...seen.entries()].flatMap(([actor, entry]) =>
          entry.at >= now - within * 1000
            ? [
                `${people[actor]?.principal}:${[...entry.surfaces].toSorted().join(",")}`,
              ]
            : []
        );

        expect(
          listed
            .map(
              (entry) =>
                `${entry.actor.principal}:${[...entry.surfaces].toSorted().join(",")}`
            )
            .toSorted()
        ).toEqual(expected.toSorted());
      }).pipe(withBoard())
  );
});

describe("integrations", () => {
  it.effect(
    "links, lists and unlinks external threads, and records external refs once",
    () =>
      Effect.gen(function* run() {
        const board = yield* Board;

        const link = {
          channel: "support",
          external: "slack:C1",
          provider: "slack",
        };

        yield* board.integrationLink(ada, link);
        yield* board.integrationLink(ada, link);
        expect(yield* board.integrationList(ada)).toEqual([link]);

        const message = yield* board.post(ada, {
          channel: "support",
          text: "from slack",
        });

        const ref = {
          external: "slack:C1:171.2",
          message: message.id,
          provider: "slack",
        };

        yield* board.recordSynced(ada, ref);
        yield* board.recordSynced(ada, ref);
        const thread = yield* board.thread(ada, { id: message.id });
        expect(thread.root.externals).toEqual([
          { external: "slack:C1:171.2", provider: "slack" },
        ]);
        yield* board.integrationUnlink(ada, {
          external: "slack:C1",
          provider: "slack",
        });
        expect(yield* board.integrationList(ada)).toEqual([]);
        expect(
          yield* outcome(
            board.integrationUnlink(ada, {
              external: "slack:C1",
              provider: "slack",
            })
          )
        ).toBe("invalid_request");
      }).pipe(withBoard())
  );
});
