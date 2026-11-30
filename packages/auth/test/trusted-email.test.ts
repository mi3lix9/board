import { expect, it } from "@effect/vitest";
import { Context, DateTime, Effect, Layer, Redacted } from "effect";

import {
  Auth,
  AuthConfig,
  Unauthenticated,
  authLiveWith,
  signupPolicyOf,
} from "../src/index.js";
import type { PlatformSettings } from "../src/index.js";
import { startFakePlatform } from "./fake-platform.js";
import type { FakePlatformServer } from "./fake-platform.js";
import { PUBLIC_URL, SECRET, resolveWith, sendJson } from "./harness.js";
import { oidcLogin } from "./platform-login.js";

class Providers extends Context.Service<
  Providers,
  {
    readonly acme: FakePlatformServer;
    readonly trusted: FakePlatformServer;
  }
>()("@mighty-board/auth/test/Providers") {
  static readonly layer = Layer.effect(
    Providers,
    Effect.all({
      acme: startFakePlatform("board-acme", "board"),
      trusted: startFakePlatform("board-trusted", "board"),
    }).pipe(Effect.map(Providers.of))
  );
}

const providerOf = (
  id: string,
  fake: FakePlatformServer,
  domains: readonly string[]
): PlatformSettings => ({
  audience: fake.audience,
  clientId: fake.clientId,
  clientSecret: Redacted.make("provider-secret"),
  domains,
  id,
  issuer: fake.issuer,
  name: id === "acme" ? "Acme" : "Trusted",
  signup: "policy",
  trustEmail: true,
});

const INVITES = [
  "invited@trusted.test",
  "ann@acme.test",
  "tokyo@acme.test",
  "shifty@acme.test",
].join(",");

const live = Layer.unwrap(
  Effect.gen(function* providerSettings() {
    const { acme, trusted } = yield* Providers;

    return authLiveWith(
      AuthConfig.settings({
        platforms: [
          providerOf("acme", acme, ["acme.test"]),
          providerOf("trusted", trusted, []),
        ],
        publicUrl: PUBLIC_URL,
        secret: SECRET,
        signup: signupPolicyOf({
          invites: INVITES,
          mode: "invite",
          owners: "boss@board.test",
        }),
      })
    );
  })
).pipe(Layer.provideMerge(Providers.layer));

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

const userOf = Effect.fnUntraced(function* userOf(principalId: string) {
  const { instance } = yield* Auth;
  const context = yield* Effect.promise(() => instance.$context);

  return yield* Effect.promise(() =>
    context.internalAdapter.findUserById(principalId.slice("user:".length))
  );
});

const seedVerified = Effect.fnUntraced(function* seedVerified(email: string) {
  const { instance } = yield* Auth;
  const context = yield* Effect.promise(() => instance.$context);
  const now = DateTime.toDateUtc(yield* DateTime.now);

  return yield* Effect.promise(() =>
    context.adapter.create<{ readonly id: string }>({
      data: {
        createdAt: now,
        email,
        emailVerified: true,
        name: email,
        updatedAt: now,
      },
      model: "user",
    })
  );
});

const errorOf = (response: Response) =>
  new URL(response.headers.get("location") ?? "", PUBLIC_URL).searchParams.get(
    "error"
  );

it.layer(live)("trusted provider emails", (suite) => {
  suite.effect(
    "a verified email from a trusted provider becomes the person's email and meets the invite list",
    () =>
      Effect.gen(function* trustedEmail() {
        const { trusted } = yield* Providers;

        const login = yield* oidcLogin("trusted", trusted, {
          email: "Invited@Trusted.test",
          email_verified: true,
          name: "Invited",
          sub: "sub-invited",
        });

        const user = yield* userOf(
          (yield* resolveWith({ cookie: login.cookie })).id
        );

        expect(user?.email).toBe("invited@trusted.test");
        expect(user?.emailVerified).toBe(true);
      })
  );

  suite.effect(
    "an unverified email from a trusted provider is not trusted",
    () =>
      Effect.gen(function* unverified() {
        const { trusted } = yield* Providers;

        const login = yield* oidcLogin("trusted", trusted, {
          email: "invited@trusted.test",
          email_verified: false,
          sub: "sub-unverified",
        });

        expect(login.cookie).not.toContain("session_token");
      })
  );

  suite.effect(
    "a verified email signs in as the existing person who owns it",
    () =>
      Effect.gen(function* linking() {
        const { trusted } = yield* Providers;
        const existing = yield* seedVerified("linked@trusted.test");

        const login = yield* oidcLogin("trusted", trusted, {
          email: "linked@trusted.test",
          email_verified: true,
          sub: "sub-linked",
        });

        expect((yield* resolveWith({ cookie: login.cookie })).id).toBe(
          `user:${existing.id}`
        );
      })
  );

  suite.effect(
    "a provider with domains refuses a new person from another domain",
    () =>
      Effect.gen(function* foreignDomain() {
        const { acme } = yield* Providers;

        const login = yield* oidcLogin("acme", acme, {
          email: "ann@evil.test",
          email_verified: true,
          sub: "sub-evil",
        });

        expect(login.cookie).not.toContain("session_token");
        expect(errorOf(login.finished)).toBe("email_domain_not_allowed");
      })
  );

  suite.effect(
    "a returning person whose provider email moved out of the domains is refused",
    () =>
      Effect.gen(function* movedOut() {
        const { acme } = yield* Providers;

        const first = yield* oidcLogin("acme", acme, {
          email: "shifty@acme.test",
          email_verified: true,
          sub: "sub-shifty",
        });

        const again = yield* oidcLogin("acme", acme, {
          email: "shifty@elsewhere.test",
          email_verified: true,
          sub: "sub-shifty",
        });

        expect(first.cookie).toContain("session_token");
        expect(again.cookie).not.toContain("session_token");
        expect(errorOf(again.finished)).toBe("email_domain_not_allowed");
      })
  );

  suite.effect("an ID-token sign-in from another domain is refused", () =>
    Effect.gen(function* idTokenDomain() {
      const { acme } = yield* Providers;

      const token = yield* acme.mint(
        { email: "idt@evil.test", email_verified: true, sub: "sub-idt-evil" },
        { audience: acme.clientId }
      );

      const response = yield* sendJson("/api/auth/sign-in/social", {
        idToken: { token },
        provider: "acme",
      });

      const body = yield* Effect.promise(() => response.text());

      expect(response.status).toBe(403);
      expect(body).toContain("email_domain_not_allowed");
    })
  );

  suite.effect("a provider token outside the domains is refused", () =>
    Effect.gen(function* tokenDomain() {
      const { acme } = yield* Providers;

      const failure = yield* Effect.flip(
        resolveWith(
          bearer(
            yield* acme.mint({
              email: "tok@evil.test",
              email_verified: true,
              sub: "sub-token-evil",
            })
          )
        )
      );

      expect(failure).toBeInstanceOf(Unauthenticated);
      expect(failure.message).toContain("evil.test");
      expect(failure.message.match(/Fix: /gu)).toHaveLength(1);
    })
  );

  suite.effect(
    "a provider token in the domains creates the person with that email",
    () =>
      Effect.gen(function* tokenEmail() {
        const { acme } = yield* Providers;

        const principal = yield* resolveWith(
          bearer(
            yield* acme.mint({
              email: "tokyo@acme.test",
              email_verified: true,
              sub: "sub-token-tokyo",
            })
          )
        );

        const user = yield* userOf(principal.id);

        expect(principal.kind).toBe("platform");
        expect(user?.email).toBe("tokyo@acme.test");
      })
  );

  suite.effect(
    "a provider token with a verified email resolves to the existing person who owns it",
    () =>
      Effect.gen(function* tokenLink() {
        const { trusted } = yield* Providers;
        const existing = yield* seedVerified("owner@trusted.test");

        const token = yield* trusted.mint({
          email: "owner@trusted.test",
          email_verified: true,
          sub: "sub-token-owner",
        });

        const first = yield* resolveWith(bearer(token));
        const second = yield* resolveWith(bearer(token));

        expect(first.id).toBe(`user:${existing.id}`);
        expect(second.id).toBe(first.id);
      })
  );
});
