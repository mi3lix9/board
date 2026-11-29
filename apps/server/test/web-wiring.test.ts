import { describe, expect, it } from "@effect/vitest";
import { BoardEventSchema } from "@mighty-board/board";
import type { BoardEvent } from "@mighty-board/board";
import { boardContracts } from "@mighty-board/board/contracts";
import { toRpcGroup } from "@mighty-board/capability/rpc-group";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { Effect, Layer, Option, Predicate, Schema, Stream } from "effect";
import {
  Cookies,
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import { RpcClient, RpcSerialization } from "effect/rpc";

import { createPerson } from "../src/dev.ts";
import {
  PUBLIC_URL,
  TestApp,
  bodyOf,
  call,
  framesOf,
  serveApp,
  uniqueChannel,
} from "./harness.ts";
import {
  connect,
  notifications,
  settledStatus,
  startWaitTask,
  takeWithin,
} from "./mcp-client.ts";

const PASSWORD = "password1234";

const Created = Schema.Struct({
  item: Schema.Struct({
    message: Schema.Struct({ id: Schema.String }),
    task: Schema.Struct({ state: Schema.String }),
  }),
});

const Page = Schema.Struct({
  cursor: Schema.String,
  events: Schema.Array(
    Schema.Struct({ seq: Schema.String, type: Schema.String })
  ),
});

const decodeEvent = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.toCodecJson(BoardEventSchema))
);

const boardRpc = toRpcGroup(boardContracts).group;

const signedInPerson = Effect.fnUntraced(function* signedInPerson(
  base: string,
  name: string
) {
  const channel = yield* uniqueChannel(name);
  const email = `${channel}@board.test`;

  const person = yield* createPerson(PUBLIC_URL, {
    email,
    name,
    password: PASSWORD,
  });

  const response = yield* HttpClientRequest.post(
    `${base}/api/auth/sign-in/email`
  ).pipe(
    HttpClientRequest.setHeader("origin", PUBLIC_URL),
    HttpClientRequest.bodyJson({ email, password: PASSWORD }),
    Effect.flatMap(HttpClient.execute),
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.orDie
  );

  return { ...person, cookie: Cookies.toCookieHeader(response.cookies) };
});

const browserRpc = (base: string, cookie: string) =>
  RpcClient.make(boardRpc).pipe(
    Effect.provide(
      RpcClient.layerProtocolHttp({
        transformClient: HttpClient.mapRequest((request) =>
          request.pipe(
            HttpClientRequest.setUrl(`${base}/rpc`),
            HttpClientRequest.setHeader("cookie", cookie)
          )
        ),
        url: "",
      }).pipe(Layer.provide(RpcSerialization.layerNdjson))
    )
  );

const browserEvents = (base: string, cookie: string, lastEventId: string) =>
  HttpClientResponse.stream(
    HttpClient.get(`${base}/api/v1/events`, {
      headers: {
        accept: "text/event-stream",
        cookie,
        "last-event-id": lastEventId,
      },
    })
  ).pipe(
    Stream.decodeText(),
    Stream.scan(
      () => "",
      (seen, chunk) => seen + chunk
    ),
    Stream.map(framesOf)
  );

const firstFrameWhere = (
  base: string,
  cookie: string,
  lastEventId: string,
  found: (event: BoardEvent) => boolean
) =>
  browserEvents(base, cookie, lastEventId).pipe(
    Stream.mapEffect((frames) =>
      // oxlint-disable-next-line unicorn/no-array-method-this-argument -- `Effect.forEach` is not `Array#forEach`; its second argument is the effectful mapper.
      Effect.forEach(frames, (frame) =>
        decodeEvent(frame.data).pipe(
          Effect.map((event) => ({ event, id: frame.id }))
        )
      )
    ),
    Stream.map((decoded) => decoded.find((entry) => found(entry.event))),
    Stream.filter(Predicate.isNotUndefined),
    Stream.runHead,
    Effect.flatMap(Effect.fromOption),
    Effect.timeout("8 seconds"),
    Effect.orDie
  );

describe("the web client's wiring against a running server", () => {
  it.layer(TestApp.layer, { excludeTestServices: true })(
    "browser session, HTTP API, MCP and SSE together",
    (test) => {
      test.effect(
        "a cookie session claims and completes an API task over /rpc while MCP waits and SSE resumes",
        () =>
          Effect.gen(function* endToEnd() {
            const base = yield* serveApp;
            const person = yield* signedInPerson(base, "browser");
            const channel = yield* uniqueChannel("deploys");
            const rpc = yield* browserRpc(base, person.cookie);

            const agent = yield* connect(person.token, {
              "x-board-as": "claude",
            });

            const updates = yield* notifications(agent);

            yield* Effect.promise(() =>
              agent.subscribeResource({ uri: `board://channels/${channel}` })
            );

            const created = yield* call(
              "task_create",
              { channel, text: "Roll back canary" },
              { as: "ci-bot", token: person.token }
            ).pipe(Effect.flatMap((response) => bodyOf(Created, response)));

            const taskId = created.item.message.id;

            expect(created.item.task.state).toBe("ready");

            const head = yield* call(
              "board_events",
              { filter: { channel } },
              { token: person.token }
            ).pipe(Effect.flatMap((response) => bodyOf(Page, response)));

            const waiting = yield* startWaitTask(agent, channel, head.cursor);

            const claimed = yield* rpc.task_claim({ id: taskId, lease: 120 });

            expect(claimed?.item.task.state).toBe("claimed");
            expect(claimed?.claim.epoch).toBe(1);
            expect(claimed?.claim.token.length).toBeGreaterThan(0);

            expect(yield* settledStatus(agent, waiting.task.taskId)).toBe(
              "completed"
            );

            const woke = yield* Effect.promise(() =>
              agent.experimental.tasks.getTaskResult(
                waiting.task.taskId,
                CallToolResultSchema
              )
            );

            const wokePage = yield* Schema.decodeUnknownEffect(Page)(
              woke.structuredContent
            ).pipe(Effect.orDie);

            expect(wokePage.events.map((event) => event.type)).toContain(
              "task.claimed"
            );

            const done = yield* rpc.task_complete({
              epoch: claimed?.claim.epoch ?? 0,
              id: taskId,
              result: "rolled back",
              token: claimed?.claim.token ?? "",
            });

            expect(done.task.state).toBe("completed");

            const completed = yield* firstFrameWhere(
              base,
              person.cookie,
              head.cursor,
              (event) => event.type === "task.completed"
            );

            expect(completed.id).toBe(completed.event.seq.toString());

            const reply = yield* rpc.message_reply({
              text: "typed in the UI",
              to: taskId,
            });

            expect(yield* takeWithin(updates, 5000)).toEqual(
              Option.some(`board://channels/${channel}`)
            );

            const thread = yield* Effect.promise(() =>
              agent.callTool({
                arguments: { id: taskId },
                name: "message_get",
              })
            );

            expect(JSON.stringify(thread.structuredContent)).toContain(
              "typed in the UI"
            );

            const resumed = yield* firstFrameWhere(
              base,
              person.cookie,
              completed.id,
              () => true
            );

            expect(BigInt(resumed.id)).toBeGreaterThan(BigInt(completed.id));
            expect(resumed.event.type).toBe("message.posted");
            expect(
              resumed.event.type === "message.posted"
                ? resumed.event.message
                : ""
            ).toBe(reply.id);
          }).pipe(Effect.provide(FetchHttpClient.layer))
      );

      test.effect(
        "a post over MCP reaches the browser's live stream attributed to the agent",
        () =>
          Effect.gen(function* mcpToBrowser() {
            const base = yield* serveApp;
            const person = yield* signedInPerson(base, "watcher");
            const channel = yield* uniqueChannel("general");

            const agent = yield* connect(person.token, {
              "x-board-as": "claude",
            });

            yield* call(
              "channel_create",
              { path: channel },
              {
                token: person.token,
              }
            );

            const start = yield* firstFrameWhere(
              base,
              person.cookie,
              "0",
              (event) =>
                event.type === "channel.created" && event.path === channel
            );

            yield* Effect.promise(() =>
              agent.callTool({
                arguments: { channel, text: "build 412 is green" },
                name: "message_post",
              })
            );

            const posted = yield* firstFrameWhere(
              base,
              person.cookie,
              start.id,
              (event) => event.type === "message.posted"
            );

            expect(posted.event.by).toEqual({
              principal: `user:${person.personId}`,
              profile: "claude",
            });
          }).pipe(Effect.provide(FetchHttpClient.layer))
      );
    }
  );
});
