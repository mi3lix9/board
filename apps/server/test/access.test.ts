import { describe, expect, it } from "@effect/vitest";
import { signupPolicyOf } from "@mighty-board/auth";
import { Effect, Schema } from "effect";

import {
  PUBLIC_URL,
  TestApp,
  bodyOf,
  call,
  newPerson,
  signUpStatus,
  uniqueChannel,
} from "./harness.ts";

const Failure = Schema.Struct({
  error: Schema.Struct({ code: Schema.String }),
});

const Message = Schema.Struct({ id: Schema.String, text: Schema.String });

const codeOf = (response: Response) =>
  bodyOf(Failure, response).pipe(Effect.map((failure) => failure.error.code));

const closedWithOwner = (email: string) => ({
  access: {
    bootstrap: false,
    grants: "",
    ownerEmails: [email],
    ownerIds: [],
  },
  signup: signupPolicyOf({ mode: "closed", owners: email }),
});

const openWithBootstrap = {
  access: { bootstrap: true, grants: "", ownerEmails: [], ownerIds: [] },
  signup: signupPolicyOf({ mode: "open" }),
};

const registerPerson = (email: string) =>
  Effect.gen(function* signUpPerson() {
    const app = yield* TestApp;

    const response = yield* app.handle(
      new Request(`${PUBLIC_URL}/api/auth/sign-up/email`, {
        body: JSON.stringify({
          email,
          name: email.split("@")[0],
          password: "password1234",
        }),
        headers: { "content-type": "application/json", origin: PUBLIC_URL },
        method: "POST",
      })
    );

    return response.status;
  });

describe("sign-up and access", () => {
  it.layer(TestApp.layerRestricted(closedWithOwner("boss@board.test")))(
    "closed sign-up with a configured owner",
    (test) => {
      test.effect("refuses a stranger and admits the owner's email", () =>
        Effect.gen(function* closed() {
          expect(yield* signUpStatus("stranger@board.test")).toBe(403);
          expect(yield* registerPerson("boss@board.test")).toBe(200);
          expect(yield* signUpStatus("other@board.test")).toBe(403);
        })
      );
    }
  );

  it.layer(TestApp.layerRestricted(openWithBootstrap))(
    "bootstrap owner under open sign-up",
    (test) => {
      test.effect(
        "makes the first person the only owner, who keeps what others cannot do",
        () =>
          Effect.gen(function* bootstrap() {
            const founder = yield* newPerson("founder");
            const guest = yield* newPerson("guest");
            const channel = yield* uniqueChannel("secret");

            const posted = yield* call(
              "message_post",
              { channel, text: "hidden" },
              { token: founder.token }
            );

            expect(posted.status).toBe(200);

            const root = yield* bodyOf(Message, posted);

            const read = yield* call(
              "message_get",
              { id: root.id },
              { token: guest.token }
            );

            expect(read.status).toBe(404);

            const write = yield* call(
              "message_post",
              { channel, text: "intruder" },
              { token: guest.token }
            );

            expect(write.status).toBe(404);

            const link = yield* call(
              "integration_link",
              { channel, external: "C123", provider: "slack" },
              { token: guest.token }
            );

            expect(link.status).toBe(404);

            const hook = yield* call(
              "webhook_create",
              { filter: {}, url: "https://hooks.example.test/in" },
              { token: guest.token }
            );

            expect(hook.status).toBe(403);
            expect(yield* codeOf(hook)).toBe("forbidden");

            const ownerHook = yield* call(
              "webhook_create",
              { filter: {}, url: "https://hooks.example.test/in" },
              { token: founder.token }
            );

            expect(ownerHook.status).toBe(200);

            const ownerLink = yield* call(
              "integration_link",
              { channel, external: "C123", provider: "slack" },
              { token: founder.token }
            );

            expect(ownerLink.status).toBe(200);
          })
      );
    }
  );

  it.layer(
    TestApp.layerRestricted({
      access: {
        bootstrap: true,
        grants: "eng/=alice@board.test:read+post;docs/=*:read",
        ownerEmails: [],
        ownerIds: [],
      },
      signup: signupPolicyOf({ mode: "open" }),
    })
  )("grants per channel pattern", (test) => {
    test.effect("gives each person exactly what the patterns allow", () =>
      Effect.gen(function* grants() {
        const founder = yield* newPerson("founder");
        yield* registerPerson("alice@board.test");
        const bob = yield* newPerson("bob");

        const alice = yield* Effect.gen(function* signIn() {
          const app = yield* TestApp;

          const response = yield* app.handle(
            new Request(`${PUBLIC_URL}/api/auth/sign-in/email`, {
              body: JSON.stringify({
                email: "alice@board.test",
                password: "password1234",
              }),
              headers: {
                "content-type": "application/json",
                origin: PUBLIC_URL,
              },
              method: "POST",
            })
          );

          return response.headers
            .getSetCookie()
            .map((value) => value.split(";")[0])
            .join("; ");
        });

        const eng = "eng/platform";
        const docs = "docs/guide";
        const other = "ops/runbook";

        for (const channel of [eng, docs, other]) {
          const made = yield* call(
            "message_post",
            { channel, text: `in ${channel}` },
            { token: founder.token }
          );

          expect(made.status).toBe(200);
        }

        const asAlice = (name: string, body: Schema.Json) =>
          Effect.gen(function* withCookie() {
            const app = yield* TestApp;

            return yield* app.handle(
              new Request(`${PUBLIC_URL}/api/v1/${name}`, {
                body: JSON.stringify(body),
                headers: { "content-type": "application/json", cookie: alice },
                method: "POST",
              })
            );
          });

        const listed = yield* bodyOf(
          Schema.Array(Schema.Struct({ path: Schema.String })),
          yield* asAlice("channel_list", {})
        );

        expect(listed.map((channel) => channel.path).toSorted()).toEqual([
          docs,
          eng,
        ]);

        expect(
          (yield* asAlice("message_post", { channel: eng, text: "hi" })).status
        ).toBe(200);

        expect(
          (yield* asAlice("message_post", { channel: docs, text: "no" })).status
        ).toBe(403);

        expect(
          (yield* asAlice("message_post", { channel: other, text: "no" }))
            .status
        ).toBe(404);

        const bobPost = yield* call(
          "message_post",
          { channel: docs, text: "no" },
          { token: bob.token }
        );

        expect(bobPost.status).toBe(403);

        const bobEng = yield* call(
          "message_post",
          { channel: eng, text: "no" },
          { token: bob.token }
        );

        expect(bobEng.status).toBe(404);
      })
    );
  });
});
