// oxlint-disable unicorn/no-useless-undefined, typescript/no-invalid-void-type -- Effect's unit value is `void`: `Deferred<void>` needs an explicit type argument.
import { describe, expect, it } from "@effect/vitest";
import type { Schema } from "effect";
import { Deferred, Duration, Effect, Ref, Stream } from "effect";

import { toMcpServer } from "../src/to-mcp-server.js";
import type { McpServerHandle } from "../src/to-mcp-server.js";
import { echo } from "./fixtures.js";

const MCP_URL = "http://localhost/mcp";

const initialize = {
  id: 1,
  jsonrpc: "2.0",
  method: "initialize",
  params: {
    capabilities: {},
    clientInfo: { name: "expiry-test", version: "0.0.0" },
    protocolVersion: "2025-06-18",
  },
} satisfies Schema.Json;

const baseHeaders = {
  accept: "application/json, text/event-stream",
  "content-type": "application/json",
};

const post = (mcp: McpServerHandle, body: Schema.Json, sessionId?: string) =>
  mcp.handle(
    new Request(MCP_URL, {
      body: JSON.stringify(body),
      headers:
        sessionId === undefined
          ? baseHeaders
          : {
              ...baseHeaders,
              "mcp-protocol-version": "2025-06-18",
              "mcp-session-id": sessionId,
            },
      method: "POST",
    })
  );

const remove = (mcp: McpServerHandle, sessionId: string) =>
  mcp.handle(
    new Request(MCP_URL, {
      headers: {
        ...baseHeaders,
        "mcp-protocol-version": "2025-06-18",
        "mcp-session-id": sessionId,
      },
      method: "DELETE",
    })
  );

const openSession = (mcp: McpServerHandle) =>
  Effect.gen(function* open() {
    const response = yield* post(mcp, initialize);

    yield* Effect.promise(() => response.text());

    const id = response.headers.get("mcp-session-id");

    if (id === null) {
      return yield* Effect.die(
        new Error(`no session id (status ${String(response.status)})`)
      );
    }

    yield* post(
      mcp,
      {
        jsonrpc: "2.0",
        method: "notifications/initialized",
      },
      id
    );

    return id;
  });

const ping = (mcp: McpServerHandle, id: string) =>
  post(mcp, { id: 2, jsonrpc: "2.0", method: "ping" }, id).pipe(
    Effect.tap((response) => Effect.promise(() => response.text()))
  );

const subscribed = (mcp: McpServerHandle, id: string, uri: string) =>
  post(
    mcp,
    { id: 3, jsonrpc: "2.0", method: "resources/subscribe", params: { uri } },
    id
  ).pipe(Effect.tap((response) => Effect.promise(() => response.text())));

const buildWith = (options: {
  readonly idle: Duration.Input;
  readonly max?: number;
  readonly onStop?: Deferred.Deferred<void>;
  readonly started?: Ref.Ref<number>;
}) =>
  toMcpServer([echo], {
    maxSessions: options.max ?? 10,
    name: "expiry",
    resources: {
      list: () => Effect.succeed([]),
      read: () => Effect.succeed([]),
      subscribe: () =>
        Stream.fromEffect(
          options.started === undefined
            ? Effect.void
            : Ref.update(options.started, (count) => count + 1)
        ).pipe(
          Stream.concat(Stream.never),
          Stream.ensuring(
            options.onStop === undefined
              ? Effect.void
              : Deferred.succeed(options.onStop, undefined)
          )
        ),
    },
    sessionIdleTimeout: options.idle,
    version: "0.0.0",
  });

describe("MCP session lifetime", () => {
  it.live("closes an idle session and stops its subscription fiber", () =>
    Effect.gen(function* closesIdle() {
      const stopped = yield* Deferred.make<void>();
      const started = yield* Ref.make(0);

      const mcp = yield* buildWith({
        idle: Duration.millis(150),
        onStop: stopped,
        started,
      });

      const id = yield* openSession(mcp);
      yield* subscribed(mcp, id, "test://x");

      expect(yield* mcp.sessionCount).toBe(1);

      yield* Deferred.await(stopped).pipe(
        Effect.timeoutOrElse({
          duration: Duration.seconds(5),
          orElse: () => Effect.die(new Error("subscription never stopped")),
        })
      );

      expect(yield* Ref.get(started)).toBe(1);
      expect(yield* mcp.sessionCount).toBe(0);

      const after = yield* ping(mcp, id);

      expect(after.status).toBe(404);
    })
  );

  it.live("keeps a session that stays active", () =>
    Effect.gen(function* keepsActive() {
      const mcp = yield* buildWith({ idle: Duration.millis(300) });
      const id = yield* openSession(mcp);

      yield* Effect.forEach(
        Array.from({ length: 6 }),
        () =>
          Effect.sleep(Duration.millis(100)).pipe(
            Effect.andThen(ping(mcp, id)),
            Effect.andThen((response) =>
              Effect.sync(() => {
                expect(response.status).toBe(200);
              })
            )
          ),
        { discard: true }
      );

      expect(yield* mcp.sessionCount).toBe(1);
    })
  );

  it.live("still ends a session on DELETE and stops its fibers", () =>
    Effect.gen(function* deletes() {
      const stopped = yield* Deferred.make<void>();

      const mcp = yield* buildWith({
        idle: Duration.minutes(10),
        onStop: stopped,
      });

      const id = yield* openSession(mcp);
      yield* subscribed(mcp, id, "test://x");

      const response = yield* remove(mcp, id);
      yield* Effect.promise(() => response.text());

      yield* Deferred.await(stopped).pipe(
        Effect.timeoutOrElse({
          duration: Duration.seconds(5),
          orElse: () => Effect.die(new Error("subscription never stopped")),
        })
      );

      expect(yield* mcp.sessionCount).toBe(0);
    })
  );

  it.live("refuses new sessions with 503 beyond the cap", () =>
    Effect.gen(function* capped() {
      const mcp = yield* buildWith({ idle: Duration.minutes(10), max: 2 });

      yield* openSession(mcp);
      const second = yield* openSession(mcp);

      const refused = yield* post(mcp, initialize);

      expect(refused.status).toBe(503);
      expect(refused.headers.get("retry-after")).toBe("30");
      expect(
        JSON.stringify(yield* Effect.promise(() => refused.json()))
      ).toContain("MCP_MAX_SESSIONS");
      expect(yield* mcp.sessionCount).toBe(2);

      const closed = yield* remove(mcp, second);
      yield* Effect.promise(() => closed.text());

      yield* openSession(mcp);

      expect(yield* mcp.sessionCount).toBe(2);
    })
  );
});
