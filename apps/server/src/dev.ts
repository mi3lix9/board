import { ApiTokens, AuthRoutes } from "@mighty-board/auth";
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

export const seedDemo = (publicUrl: string) =>
  createPerson(publicUrl, {
    email: DEV_EMAIL,
    name: "Demo",
    password: DEV_PASSWORD,
  }).pipe(
    Effect.map((created) => ({
      email: DEV_EMAIL,
      password: DEV_PASSWORD,
      ...created,
    }))
  );
