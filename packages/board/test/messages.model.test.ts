import { describe, expect, it } from "@effect/vitest";
import { Effect, Match, Schema } from "effect";

import { Board, actorId, fold, messageView } from "../src/index.ts";
import type {
  Actor,
  BoardError,
  BoardService,
  MessageView,
} from "../src/index.ts";
import {
  ada,
  bob,
  fixer,
  outcome,
  restrictedPolicy,
  withBoard,
} from "./harness.ts";

const actors: readonly Actor[] = [ada, fixer, bob];

const channels = ["a", "b", "a/x"] as const;

const emojis = ["eyes", "tada"] as const;

const keys = ["k1", "k2", "board.task", "board.other"] as const;

const index = Schema.Literals([0, 1, 2, 3, 4, 5, 6, 7]);

const who = Schema.Literals([0, 1, 2]);

const CommandSchema = Schema.Union([
  Schema.Struct({
    actor: who,
    channel: Schema.Literals([0, 1, 2]),
    kind: Schema.Literal("post"),
    text: Schema.Literals(["hello", "see @bob", "ship it"]),
  }),
  Schema.Struct({
    actor: who,
    kind: Schema.Literal("reply"),
    target: index,
    text: Schema.Literals(["ack", "@ada look"]),
  }),
  Schema.Struct({
    actor: who,
    emoji: Schema.Literals([0, 1]),
    kind: Schema.Literal("react"),
    remove: Schema.Boolean,
    target: index,
  }),
  Schema.Struct({
    actor: who,
    key: Schema.Literals([0, 1, 2, 3]),
    kind: Schema.Literal("label"),
    target: index,
    unset: Schema.Boolean,
    value: Schema.Literals(["x", "y"]),
  }),
  Schema.Struct({
    actor: who,
    kind: Schema.Literal("edit"),
    target: index,
    text: Schema.Literals(["edited", "changed"]),
  }),
  Schema.Struct({
    actor: who,
    kind: Schema.Literal("delete"),
    target: index,
  }),
]);

type Command = typeof CommandSchema.Type;

interface Reference {
  readonly by: Actor;
  readonly channel: string;
  deleted: boolean;
  readonly id: string;
  readonly labels: Map<string, string>;
  readonly re: string | null;
  readonly reactions: Map<string, Set<string>>;
  readonly replyTo: string | null;
  text: string;
}

interface World {
  readonly board: BoardService;
  readonly model: Reference[];
}

const canManage = (actor: Actor): boolean => actor.principal === "ada";

const mayChange = (actor: Actor, target: Reference): boolean =>
  canManage(actor) || target.by.principal === actor.principal;

const actorAt = (position: number): Actor => actors[position] ?? ada;

const blank = (
  by: Actor,
  channel: string,
  id: string,
  text: string
): Reference => ({
  by,
  channel,
  deleted: false,
  id,
  labels: new Map(),
  re: null,
  reactions: new Map(),
  replyTo: null,
  text,
});

const listChannel = (board: BoardService, channel: string) =>
  board
    .messages(ada, { channel, limit: 500 })
    .pipe(Effect.orElseSucceed(() => ({ cursor: "0", messages: [] })));

const reactionsOf = (message: MessageView) =>
  Object.fromEntries(
    message.reactions.map((reaction) => [
      reaction.emoji,
      reaction.actors.map(actorId).toSorted(),
    ])
  );

const reactionsOfModel = (entry: Reference) =>
  Object.fromEntries(
    [...entry.reactions].flatMap(([emoji, set]) =>
      set.size > 0 ? [[emoji, [...set].toSorted()]] : []
    )
  );

const compareMessage = (message: MessageView, entry: Reference): void => {
  expect(message.text).toBe(entry.text);
  expect(message.deleted).toBe(entry.deleted);
  expect(message.re).toBe(entry.re);
  expect(message.replyTo).toBe(entry.replyTo);
  expect(message.labels).toEqual(Object.fromEntries(entry.labels));
  expect(reactionsOf(message)).toEqual(reactionsOfModel(entry));
};

const compare = (world: World) =>
  Effect.gen(function* compareState() {
    for (const channel of channels) {
      const listed = yield* listChannel(world.board, channel);
      const expected = world.model.filter((entry) => entry.channel === channel);
      expect(listed.messages.map((message) => message.id)).toEqual(
        expected.map((entry) => entry.id)
      );

      for (const [position, message] of listed.messages.entries()) {
        const entry = expected[position];

        if (entry !== undefined) {
          compareMessage(message, entry);
        }
      }
    }
  });

const post = (world: World, command: Extract<Command, { kind: "post" }>) =>
  Effect.gen(function* postMessage() {
    const by = actorAt(command.actor);
    const channel = channels[command.channel] ?? "a";
    const posted = yield* world.board.post(by, { channel, text: command.text });
    world.model.push(blank(by, channel, posted.id, command.text));
  });

const reply = (
  world: World,
  command: Extract<Command, { kind: "reply" }>,
  target: Reference
) =>
  Effect.gen(function* replyToMessage() {
    const by = actorAt(command.actor);

    const posted = yield* world.board.reply(by, {
      text: command.text,
      to: target.id,
    });

    world.model.push({
      ...blank(by, target.channel, posted.id, command.text),
      re: target.re ?? target.id,
      replyTo: target.id,
    });
  });

const react = (
  world: World,
  command: Extract<Command, { kind: "react" }>,
  target: Reference
) =>
  Effect.gen(function* reactToMessage() {
    const by = actorAt(command.actor);
    const emoji = emojis[command.emoji] ?? "eyes";

    const result = yield* outcome(
      world.board.react(by, { emoji, id: target.id, remove: command.remove })
    );

    expect(result).toBe(target.deleted ? "message_not_found" : "ok");

    if (target.deleted) {
      return;
    }

    const set = target.reactions.get(emoji) ?? new Set<string>();

    if (command.remove) {
      set.delete(actorId(by));
    } else {
      set.add(actorId(by));
    }

    target.reactions.set(emoji, set);
  });

const labelCode = (target: Reference, reserved: boolean): string => {
  if (target.deleted) {
    return "message_not_found";
  }

  return reserved ? "reserved_label" : "ok";
};

const label = (
  world: World,
  command: Extract<Command, { kind: "label" }>,
  target: Reference
) =>
  Effect.gen(function* labelMessage() {
    const key = keys[command.key] ?? "k1";

    const request = command.unset
      ? { id: target.id, unset: [key] }
      : { id: target.id, set: { [key]: command.value } };

    const result = yield* outcome(
      world.board.label(actorAt(command.actor), request)
    );

    const reserved = key.startsWith("board.");
    expect(result).toBe(labelCode(target, reserved));

    if (target.deleted || reserved) {
      return;
    }

    if (command.unset) {
      target.labels.delete(key);
    } else {
      target.labels.set(key, command.value);
    }
  });

const editCode = (target: Reference, allowed: boolean): string => {
  if (target.deleted) {
    return "message_not_found";
  }

  return allowed ? "ok" : "forbidden";
};

const edit = (
  world: World,
  command: Extract<Command, { kind: "edit" }>,
  target: Reference
) =>
  Effect.gen(function* editMessage() {
    const by = actorAt(command.actor);

    const result = yield* outcome(
      world.board.edit(by, { id: target.id, text: command.text })
    );

    const allowed = mayChange(by, target);
    expect(result).toBe(editCode(target, allowed));

    if (!target.deleted && allowed) {
      target.text = command.text;
    }
  });

const remove = (
  world: World,
  command: Extract<Command, { kind: "delete" }>,
  target: Reference
) =>
  Effect.gen(function* deleteMessage() {
    const by = actorAt(command.actor);
    const result = yield* outcome(world.board.remove(by, { id: target.id }));
    const allowed = mayChange(by, target);
    expect(result).toBe(target.deleted || allowed ? "ok" : "forbidden");

    if (!target.deleted && allowed) {
      target.deleted = true;
      target.text = "";
      target.labels.clear();
    }
  });

const onTarget = (
  world: World,
  position: number,
  act: (target: Reference) => Effect.Effect<unknown, BoardError>
) => {
  const target = world.model[position % world.model.length];

  return target === undefined ? Effect.void : act(target);
};

const step = (world: World, command: Command) =>
  Match.value(command).pipe(
    Match.discriminatorsExhaustive("kind")({
      delete: (found) =>
        onTarget(world, found.target, (target) => remove(world, found, target)),
      edit: (found) =>
        onTarget(world, found.target, (target) => edit(world, found, target)),
      label: (found) =>
        onTarget(world, found.target, (target) => label(world, found, target)),
      post: (found) => post(world, found),
      react: (found) =>
        onTarget(world, found.target, (target) => react(world, found, target)),
      reply: (found) =>
        onTarget(world, found.target, (target) => reply(world, found, target)),
    })
  );

const checkReplay = (world: World) =>
  Effect.gen(function* replayLog() {
    const all = yield* world.board.events(ada, { all: true, limit: 500 });
    const replayed = fold(all.events);
    expect(
      [...replayed.messages.values()].map((message) => message.id)
    ).toEqual(world.model.map((entry) => entry.id));

    for (const channel of channels) {
      const listed = yield* listChannel(world.board, channel);

      for (const message of listed.messages) {
        const folded = replayed.messages.get(message.id);
        expect(
          folded === undefined ? undefined : messageView(replayed, folded)
        ).toEqual(message);
      }
    }

    expect(all.events.map((event) => event.seq)).toEqual(
      all.events.map((_, position) => BigInt(position + 1))
    );
    expect(new Set(all.events.map((event) => event.id)).size).toBe(
      all.events.length
    );
  });

const seed = (world: World) =>
  Effect.gen(function* seedMessages() {
    for (const channel of ["a", "b"] as const) {
      const posted = yield* world.board.post(ada, { channel, text: "seed" });
      world.model.push(blank(ada, channel, posted.id, "seed"));
    }
  });

const MessageCommands = Schema.Array(CommandSchema).check(
  Schema.isMinLength(8),
  Schema.isMaxLength(28)
);

describe("board messages against a reference model", () => {
  it.effect.prop(
    "threads, reactions, labels, edits and tombstones match the model after every command",
    { commands: MessageCommands },
    ({ commands }) =>
      Effect.gen(function* run() {
        const world: World = { board: yield* Board, model: [] };
        yield* seed(world);

        for (const command of commands) {
          yield* step(world, command);
          yield* compare(world);
        }

        yield* checkReplay(world);
      }).pipe(withBoard(restrictedPolicy)),
    { arbitrary: { runs: 200 } }
  );

  it.effect.prop(
    "any key under board. is refused for every label path",
    { suffix: Schema.Literals(["task", "x", "a.b", ""]) },
    ({ suffix }) =>
      Effect.gen(function* run() {
        const board = yield* Board;
        const key = `board.${suffix}`;
        const root = yield* board.post(ada, { channel: "a", text: "root" });

        const labelled = yield* outcome(
          board.post(ada, { channel: "a", labels: { [key]: "1" }, text: "x" })
        );

        const set = yield* outcome(
          board.label(ada, { id: root.id, set: { [key]: "1" } })
        );

        const unset = yield* outcome(
          board.label(ada, { id: root.id, unset: [key] })
        );

        expect([labelled, set, unset]).toEqual([
          "reserved_label",
          "reserved_label",
          "reserved_label",
        ]);
      }).pipe(withBoard())
  );
});
