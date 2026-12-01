import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";

import {
  Board,
  externalKey,
  signWebhook,
  verifyWebhookSignature,
} from "../src/index.ts";
import type { Actor } from "../src/index.ts";
import { ada, attempt, bob, withBoard } from "./harness.ts";

const Step = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("create"),
    owner: Schema.Literals([0, 1]),
  }),
  Schema.Struct({
    kind: Schema.Literal("delete"),
    owner: Schema.Literals([0, 1]),
    pick: Schema.Int,
  }),
]);

const people: readonly Actor[] = [ada, bob];

describe("webhook registrations", () => {
  it.effect.prop(
    "listing shows exactly the live registrations of the caller, and deleting needs the owner",
    { steps: Schema.Array(Step) },
    ({ steps }) =>
      Effect.gen(function* run() {
        const board = yield* Board;
        const live: string[][] = [[], []];

        for (const step of steps) {
          const owner = people[step.owner] ?? ada;
          const mine = live[step.owner] ?? [];

          if (step.kind === "create") {
            const made = yield* board.webhookCreate(owner, {
              url: "https://example.com/hook",
            });

            mine.push(made.id);
          } else if (mine.length > 0) {
            const id = mine[Math.abs(step.pick) % mine.length] ?? "";
            const stranger = people[1 - step.owner] ?? bob;

            const refused = yield* attempt(
              board.webhookDelete(stranger, { id })
            );

            expect(refused.ok).toBe(false);
            yield* board.webhookDelete(owner, { id });
            live[step.owner] = mine.filter((entry) => entry !== id);
          }
        }

        for (const [index, owner] of people.entries()) {
          const listed = yield* board.webhookList(owner);

          expect(listed.map((hook) => hook.id).toSorted()).toEqual(
            (live[index] ?? []).toSorted()
          );
        }
      }).pipe(withBoard()),
    { arbitrary: { runs: 40 } }
  );

  it.effect.prop(
    "a generated or chosen secret never appears in any event feed",
    { secret: Schema.optional(Schema.String.check(Schema.isMinLength(8))) },
    ({ secret }) =>
      Effect.gen(function* run() {
        const board = yield* Board;

        const made = yield* board.webhookCreate(ada, {
          secret: secret?.slice(0, 200),
          url: "https://example.com/hook",
        });

        yield* board.post(ada, { channel: "general", text: "hi" });
        const page = yield* board.events(ada, { all: true });

        const text = JSON.stringify(
          page.events.map((event) => ({ ...event, seq: event.seq.toString() }))
        );

        expect(text).not.toContain(made.secret);
        expect(
          page.events.some((event) => event.type.startsWith("webhook."))
        ).toBe(false);
      }).pipe(withBoard()),
    { arbitrary: { runs: 25 } }
  );

  it.effect("refuses non-http urls, short secrets and malformed types", () =>
    Effect.gen(function* run() {
      const board = yield* Board;

      const codes = yield* Effect.forEach(
        [
          { url: "ftp://example.com" },
          { url: "not a url" },
          { secret: "short", url: "https://example.com" },
          { filter: { types: ["Bad Type"] }, url: "https://example.com" },
          { filter: { channel: "Bad Channel" }, url: "https://example.com" },
        ],
        (input) => attempt(board.webhookCreate(ada, input))
      );

      expect(codes.map((entry) => (entry.ok ? "ok" : entry.code))).toEqual([
        "invalid_request",
        "invalid_request",
        "invalid_request",
        "invalid_request",
        "invalid_request",
      ]);
    }).pipe(withBoard())
  );
});

describe("stored inbound events", () => {
  it.effect.prop(
    "each (key, dedupeId) is stored once, in order, and never reaches a feed",
    {
      arrivals: Schema.Array(
        Schema.Struct({
          dedupeId: Schema.Literals(["a", "b", "c"]),
          key: Schema.Literals(["slack", "telegram"]),
        })
      ),
    },
    ({ arrivals }) =>
      Effect.gen(function* run() {
        const board = yield* Board;
        const seen = new Set<string>();

        for (const arrival of arrivals) {
          const fresh = yield* board.inboundReceive({
            ...arrival,
            payload: "{}",
          });

          expect(fresh).toBe(!seen.has(`${arrival.key}/${arrival.dedupeId}`));
          seen.add(`${arrival.key}/${arrival.dedupeId}`);
        }

        const stored = yield* board.inspect((state) => state.inbound.size);
        const page = yield* board.events(ada, { all: true, limit: 500 });

        expect(stored).toBe(seen.size);
        expect(
          page.events.some((event) => event.type === "inbound.received")
        ).toBe(false);
      }).pipe(withBoard()),
    { arbitrary: { runs: 30 } }
  );
});

describe("consumer cursors and the external index", () => {
  it.effect.prop(
    "a cursor only moves forward, whatever order advances arrive in",
    {
      ups: Schema.Array(
        Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))
      ),
    },
    ({ ups }) =>
      Effect.gen(function* run() {
        const board = yield* Board;

        for (const upTo of ups) {
          yield* board.consumerAdvance("test", BigInt(upTo));
        }

        const cursor = yield* board.inspect(
          (state) => state.cursors.get("test") ?? 0n
        );

        expect(cursor).toBe(BigInt(Math.max(0, ...ups)));
      }).pipe(withBoard()),
    { arbitrary: { runs: 40 } }
  );

  it.effect(
    "recordSynced indexes each external reference to its message once",
    () =>
      Effect.gen(function* run() {
        const board = yield* Board;

        const posted = yield* board.post(ada, {
          channel: "general",
          text: "x",
        });

        const ref = {
          external: "slack:C1::1.1",
          message: posted.id,
          provider: "slack",
        };

        yield* board.recordSynced(ada, ref);
        yield* board.recordSynced(ada, ref);

        const found = yield* board.inspect((state) => ({
          externals: state.messages.get(posted.id)?.externals.length,
          id: state.externals.get(externalKey("slack", "slack:C1::1.1")),
        }));

        expect(found).toEqual({ externals: 1, id: posted.id });
      }).pipe(withBoard())
  );
});

const wellFormed = (value: string): string =>
  new TextDecoder().decode(new TextEncoder().encode(value));

describe("webhook signatures", () => {
  it.effect.prop(
    "a signature verifies for its own body and fails for any mutated body or secret",
    {
      body: Schema.NonEmptyString,
      index: Schema.Int,
      other: Schema.NonEmptyString,
      secret: Schema.NonEmptyString,
    },
    ({ body, index, other, secret }) =>
      Effect.gen(function* run() {
        const signature = yield* signWebhook(secret, body);
        const at = Math.abs(index) % body.length;
        const flipped = `${body.slice(0, at)}${body.charAt(at) === "x" ? "y" : "x"}${body.slice(at + 1)}`;

        expect(signature).toMatch(/^sha256=[0-9a-f]{64}$/u);
        expect(yield* verifyWebhookSignature(secret, body, signature)).toBe(
          true
        );
        expect(yield* verifyWebhookSignature(secret, flipped, signature)).toBe(
          false
        );
        expect(
          yield* verifyWebhookSignature(secret, `${body}.`, signature)
        ).toBe(false);

        if (wellFormed(other) !== wellFormed(secret)) {
          expect(yield* verifyWebhookSignature(other, body, signature)).toBe(
            false
          );
        }
      }),
    { arbitrary: { runs: 60 } }
  );

  it.effect("rejects a signature without the sha256= prefix", () =>
    Effect.gen(function* run() {
      const signature = yield* signWebhook("secret-123", "{}");

      expect(
        yield* verifyWebhookSignature("secret-123", "{}", signature.slice(7))
      ).toBe(false);
    })
  );
});
