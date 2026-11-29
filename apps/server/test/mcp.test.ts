import { describe, expect, it } from "@effect/vitest";
import { boardContracts } from "@mighty-board/board";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  CallToolResultSchema,
  CreateTaskResultSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { Effect, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { TestApp, newPerson, serveApp, uniqueChannel } from "./harness.ts";
import { Page, connect } from "./mcp-client.ts";

const Posted = Schema.Struct({ id: Schema.String, text: Schema.String });

const Thread = Schema.Struct({ root: Posted });

const callTool = <S extends Schema.Top>(
  client: Client,
  name: string,
  args: Readonly<Record<string, Schema.Json>>,
  schema: S
) =>
  Effect.promise(() => client.callTool({ arguments: args, name })).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(CallResult)),
    Effect.flatMap((result) =>
      Schema.decodeUnknownEffect(schema)(result.structuredContent)
    ),
    Effect.orDie
  );

const CallResult = Schema.Struct({ structuredContent: Schema.Unknown });

describe("MCP over Streamable HTTP", () => {
  it.layer(TestApp.layer, { excludeTestServices: true })(
    "with the SDK client",
    (test) => {
      test.effect(
        "rejects an unauthenticated client with a discovery challenge",
        () =>
          Effect.gen(function* challenge() {
            const base = yield* serveApp;

            const response = yield* HttpClient.execute(
              HttpClientRequest.post(`${base}/mcp`).pipe(
                HttpClientRequest.setHeaders({
                  accept: "application/json, text/event-stream",
                }),
                HttpClientRequest.bodyText(
                  JSON.stringify({ id: 1, jsonrpc: "2.0", method: "ping" }),
                  "application/json"
                )
              )
            ).pipe(Effect.orDie);

            expect(response.status).toBe(401);
            expect(response.headers["www-authenticate"]).toContain(
              "resource_metadata"
            );
          }).pipe(Effect.provide(FetchHttpClient.layer))
      );

      test.effect("lists a tool for every board contract", () =>
        Effect.gen(function* listsTools() {
          const { token } = yield* newPerson("lister");
          const client = yield* connect(token);
          const listed = yield* Effect.promise(() => client.listTools());

          expect(
            listed.tools
              .map((tool) => tool.name)
              .toSorted((left, right) => left.localeCompare(right))
          ).toEqual(
            boardContracts
              .map((contract) => contract.name)
              .toSorted((left, right) => left.localeCompare(right))
          );
        })
      );

      test.effect("posts and reads back through tools", () =>
        Effect.gen(function* roundTrip() {
          const { token } = yield* newPerson("poster");
          const client = yield* connect(token);
          const channel = yield* uniqueChannel("mcp");

          const posted = yield* callTool(
            client,
            "message_post",
            { channel, text: "from mcp" },
            Posted
          );

          const read = yield* callTool(
            client,
            "message_get",
            { id: posted.id },
            Thread
          );

          expect(read.root.text).toBe("from mcp");
        })
      );

      test.effect(
        "completes board_wait as an MCP task when a post arrives",
        () =>
          Effect.gen(function* waitTask() {
            const { token } = yield* newPerson("waiter");
            const client = yield* connect(token);
            const channel = yield* uniqueChannel("wait");

            const head = yield* callTool(
              client,
              "board_events",
              { limit: 1 },
              Page
            );

            const created = yield* Effect.promise(() =>
              client.request(
                {
                  method: "tools/call",
                  params: {
                    arguments: {
                      after: head.cursor,
                      filter: { channel },
                      timeout: 20,
                    },
                    name: "board_wait",
                    task: { ttl: 60_000 },
                  },
                },
                CreateTaskResultSchema
              )
            );

            expect(created.task.status).toBe("working");

            yield* callTool(
              client,
              "message_post",
              { channel, text: "wake up" },
              Posted
            );

            const untilDone: Effect.Effect<string> = Effect.gen(
              function* poll() {
                const task = yield* Effect.promise(() =>
                  client.experimental.tasks.getTask(created.task.taskId)
                );

                return task.status === "working"
                  ? yield* Effect.sleep("50 millis").pipe(
                      Effect.andThen(untilDone)
                    )
                  : task.status;
              }
            );

            expect(yield* untilDone).toBe("completed");

            const result = yield* Effect.promise(() =>
              client.experimental.tasks.getTaskResult(
                created.task.taskId,
                CallToolResultSchema
              )
            );

            const page = yield* Schema.decodeUnknownEffect(Page)(
              result.structuredContent
            ).pipe(Effect.orDie);

            expect(page.events.map((event) => event.type)).toContain(
              "message.posted"
            );
          })
      );
    }
  );
});
