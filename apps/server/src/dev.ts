import { ApiTokens, AuthRoutes } from "@mighty-board/auth";
import { Board } from "@mighty-board/board";
import type { Actor } from "@mighty-board/board";
import { Effect, Option, Schema } from "effect";

export const DEV_EMAIL = "demo@mighty-board.local";

export const DEV_PASSWORD = "demo-password-1234";

export const DEV_SECRET = "mighty-board-dev-secret-not-for-production-use";

const SignUpBody = Schema.Struct({
  user: Schema.Struct({ id: Schema.String }),
});

export const createPerson = (
  publicUrl: string,
  person: {
    readonly email: string;
    readonly name: string;
    readonly password: string;
  }
) =>
  Effect.gen(function* createPersonWithToken() {
    const routes = yield* AuthRoutes;
    const tokens = yield* ApiTokens;

    const response = yield* routes.handle(
      new Request(`${publicUrl}/api/auth/sign-up/email`, {
        body: JSON.stringify(person),
        headers: { "content-type": "application/json", origin: publicUrl },
        method: "POST",
      })
    );

    const body = yield* Effect.promise(() =>
      Option.match(response, {
        onNone: () => Promise.resolve({}),
        onSome: (found) => found.json(),
      })
    ).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(SignUpBody)),
      Effect.orDie
    );

    const created = yield* tokens.create(body.user.id, person.name);

    return { personId: body.user.id, token: created.token };
  });

const signInDemo = (publicUrl: string) =>
  Effect.gen(function* signInExistingDemo() {
    const routes = yield* AuthRoutes;

    const response = yield* routes.handle(
      new Request(`${publicUrl}/api/auth/sign-in/email`, {
        body: JSON.stringify({ email: DEV_EMAIL, password: DEV_PASSWORD }),
        headers: { "content-type": "application/json", origin: publicUrl },
        method: "POST",
      })
    );

    if (Option.isNone(response) || !response.value.ok) {
      return Option.none<string>();
    }

    const body = yield* Effect.promise(() => response.value.json()).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(SignUpBody)),
      Effect.orDie
    );

    return Option.some(body.user.id);
  });

export const seedDemo = (publicUrl: string) =>
  Effect.gen(function* seedDemoPerson() {
    const tokens = yield* ApiTokens;
    const board = yield* Board;
    const existing = yield* signInDemo(publicUrl);

    const created = yield* Option.match(existing, {
      onNone: () =>
        createPerson(publicUrl, {
          email: DEV_EMAIL,
          name: "Demo",
          password: DEV_PASSWORD,
        }),
      onSome: (personId) =>
        tokens
          .create(personId, "Demo")
          .pipe(Effect.map((token) => ({ personId, token: token.token }))),
    });

    const empty = yield* board.inspect((state) => state.channels.size === 0);

    if (empty) {
      yield* seedBoard({ principal: `user:${created.personId}` });
    }

    return { email: DEV_EMAIL, password: DEV_PASSWORD, ...created };
  });

export const seedBoard = (person: Actor) =>
  Effect.gen(function* seedDevBoard() {
    const board = yield* Board;
    const claude: Actor = { ...person, profile: "claude" };

    yield* board.channelCreate(person, { path: "general" });
    yield* board.channelCreate(person, { path: "deploys" });

    const welcome = yield* board.post(person, {
      channel: "general",
      text: "Welcome to the dev board. Agents post here over MCP.",
    });

    yield* board.reply(claude, {
      text: "Hello from claude. I can see this thread over MCP.",
      to: welcome.id,
    });

    yield* board.taskCreate(person, {
      channel: "deploys",
      text: "Check the staging deploy before the release",
    });
  }).pipe(Effect.orDie);
