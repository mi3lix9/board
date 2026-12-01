import { expect, it } from "@effect/vitest";
import {
  Context,
  DateTime,
  Effect,
  Layer,
  Option,
  Redacted,
  Schema,
} from "effect";

import {
  Auth,
  AuthConfig,
  People,
  Unauthenticated,
  authLiveWith,
  signupPolicyOf,
} from "../src/index.js";
import type { PlatformSettings } from "../src/index.js";
import { startFakePlatform } from "./fake-platform.js";
import type { FakePlatformServer, Identity } from "./fake-platform.js";
import {
  PUBLIC_URL,
  REDIRECT,
  Registered,
  approve,
  authorize,
  cookieOf,
  pkcePair,
  readJson,
  register,
  resolveWith,
  send,
  sendJson,
} from "./harness.js";
import { oidcLogin } from "./platform-login.js";

const SECRET_VALUE = "super-secret-value";

class Platforms extends Context.Service<
  Platforms,
  {
    readonly jaicome: FakePlatformServer;
    readonly netzero: FakePlatformServer;
  }
>()("@mighty-board/auth/test/Platforms") {
  static readonly layer = Layer.effect(
    Platforms,
    Effect.all({
      jaicome: startFakePlatform("board-jaicome", "board"),
      netzero: startFakePlatform("board-netzero", "board"),
    }).pipe(Effect.map(Platforms.of))
  );
}

const platformOf = (
  id: string,
  fake: FakePlatformServer,
  signup: "open" | "policy"
): PlatformSettings => ({
  audience: fake.audience,
  clientId: fake.clientId,
  clientSecret: Redacted.make(SECRET_VALUE),
  domains: [],
  id,
  issuer: fake.issuer,
  name: id === "jaicome" ? "Jaicome" : "Netzero",
  signup,
  trustEmail: false,
});

const live = Layer.unwrap(
  Effect.gen(function* platformSettings() {
    const { jaicome, netzero } = yield* Platforms;

    return authLiveWith(
      AuthConfig.settings({
        platforms: [
          platformOf("jaicome", jaicome, "open"),
          platformOf("netzero", netzero, "policy"),
          {
            audience: "admin",
            clientId: undefined,
            clientSecret: undefined,
            domains: [],
            id: "jaicome-admin",
            issuer: jaicome.issuer,
            name: "Jaicome Admin",
            signup: "open",
            trustEmail: false,
          },
          {
            audience: "board",
            clientId: undefined,
            clientSecret: undefined,
            domains: [],
            id: "legacy",
            issuer: "https://legacy.example",
            name: "Legacy",
            signup: "policy",
            trustEmail: false,
          },
        ],
        publicUrl: PUBLIC_URL,
        secret: "test-secret-0123456789-abcdefghijklmnopqrstuvwxyz",
        signup: signupPolicyOf({ mode: "closed", owners: "boss@example.com" }),
      })
    );
  })
).pipe(Layer.provideMerge(Platforms.layer));

const Local = Schema.String.check(Schema.isPattern(/^[a-z]{3,10}$/u));

const Sub = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,20}$/u));

const Fault = Schema.Literals([
  "signature",
  "audience",
  "expired",
  "kid",
  "issuer",
  "foreign-key",
]);

const identityOf = (
  sub: string,
  local: string,
  verified: boolean
): Identity => ({
  email: `${local}@example.com`,
  email_verified: verified,
  name: `Name ${local}`,
  sub,
});

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

const principalOfToken = (token: string) => resolveWith(bearer(token));

const idTokenSignIn = (
  fake: FakePlatformServer,
  provider: string,
  sub: string
) =>
  fake
    .mint(identityOf(sub, "ivan", true), { audience: fake.clientId })
    .pipe(
      Effect.flatMap((token) =>
        sendJson("/api/auth/sign-in/social", { idToken: { token }, provider })
      )
    );

const tamper = (token: string) => {
  const [header = "", payload = "", signature = ""] = token.split(".");
  const index = 10;
  const swapped = signature[index] === "A" ? "B" : "A";

  return [
    header,
    payload,
    `${signature.slice(0, index)}${swapped}${signature.slice(index + 1)}`,
  ].join(".");
};

const faulty = (
  fake: FakePlatformServer,
  identity: Identity,
  fault: string
) => {
  switch (fault) {
    case "signature": {
      return fake.mint(identity).pipe(Effect.map(tamper));
    }

    case "audience": {
      return fake.mint(identity, { audience: "somebody-else" });
    }

    case "expired": {
      return fake.mint(identity, { expiresInSeconds: -3600 });
    }

    case "kid": {
      return fake.mint(identity, { kid: "ghost" });
    }

    case "issuer": {
      return fake.mint(identity, { issuer: "https://evil.example" });
    }

    default: {
      return fake.mint(identity, { signWithForeignKey: true });
    }
  }
};

it.layer(live)("platform sign-in and tokens", (suite) => {
  suite.effect("lists only platforms that can sign in, without secrets", () =>
    Effect.gen(function* listing() {
      const response = yield* send("/api/auth/platforms");
      const text = yield* Effect.promise(() => response.text());

      expect(response.status).toBe(200);
      expect(JSON.parse(text)).toEqual([
        { id: "jaicome", name: "Jaicome" },
        { id: "netzero", name: "Netzero" },
      ]);
      expect(text).not.toContain(SECRET_VALUE);
    })
  );

  suite.effect("OIDC sign-in creates an account and a session", () =>
    Effect.gen(function* signIn() {
      const { jaicome } = yield* Platforms;
      const { instance } = yield* Auth;
      const context = yield* Effect.promise(() => instance.$context);

      const login = yield* oidcLogin(
        "jaicome",
        jaicome,
        identityOf("sub-oidc-1", "alice", true)
      );

      const principal = yield* resolveWith({ cookie: login.cookie });

      const account = yield* Effect.promise(() =>
        context.adapter.findOne<{ readonly userId: string }>({
          model: "account",
          where: [
            { field: "providerId", value: "jaicome" },
            { field: "accountId", value: "sub-oidc-1" },
          ],
        })
      );

      const [first] = jaicome.authorizations();

      expect(principal.kind).toBe("person");
      expect(`user:${account?.userId ?? ""}`).toBe(principal.id);
      expect(first?.codeChallengeMethod).toBe("S256");
      expect(first?.scope).toBe("openid email profile");
    })
  );

  suite.effect("a second sign-in with the same sub is the same person", () =>
    Effect.gen(function* repeat() {
      const { jaicome } = yield* Platforms;
      const identity = identityOf("sub-repeat", "bobby", true);

      const first = yield* oidcLogin("jaicome", jaicome, identity);
      const second = yield* oidcLogin("jaicome", jaicome, identity);

      expect((yield* resolveWith({ cookie: first.cookie })).id).toBe(
        (yield* resolveWith({ cookie: second.cookie })).id
      );
    })
  );

  suite.effect(
    "a signed-out MCP authorization followed by platform sign-in reaches a loopback code",
    () =>
      Effect.gen(function* mcpThroughPlatform() {
        const { jaicome } = yield* Platforms;

        const registered = yield* readJson(
          Registered,
          yield* register({ redirect_uris: [REDIRECT] })
        );

        const pkce = yield* pkcePair;

        const anonymous = yield* authorize(
          "",
          registered.client_id,
          pkce.challenge,
          "S256"
        );

        const signIn = new URL(anonymous.headers.get("location") ?? "");

        expect(signIn.origin + signIn.pathname).toBe(`${PUBLIC_URL}/sign-in`);

        const next = signIn.searchParams.get("next") ?? "";
        const absoluteNext = new URL(next, PUBLIC_URL).href;

        const login = yield* oidcLogin(
          "jaicome",
          jaicome,
          identityOf("sub-mcp", "carol", true),
          absoluteNext
        );

        expect(login.finished.headers.get("location")).toBe(absoluteNext);

        const authorized = yield* send(next, {
          headers: { cookie: login.cookie },
        });

        const approved = yield* approve(
          login.cookie,
          authorized.headers.get("location") ?? "",
          "approve"
        );

        const callback = new URL(approved.headers.get("location") ?? "");

        expect(callback.origin + callback.pathname).toBe(REDIRECT);
        expect(callback.searchParams.get("code")).toBeTruthy();
      })
  );

  suite.effect.prop(
    "a valid platform token resolves to the same platform principal every time",
    { local: Local, sub: Sub, verified: Schema.Boolean },
    ({ local, sub, verified }) =>
      Effect.gen(function* validToken() {
        const { jaicome } = yield* Platforms;
        const token = yield* jaicome.mint(identityOf(sub, local, verified));
        const first = yield* principalOfToken(token);
        const second = yield* principalOfToken(token);

        expect(first.kind).toBe("platform");
        expect(first.id.startsWith("user:")).toBe(true);
        expect(second.id).toBe(first.id);
      })
  );

  suite.effect.prop(
    "a token and an OIDC sign-in for one sub are one principal, in either order",
    { local: Local, sub: Sub, verified: Schema.Boolean },
    ({ local, sub, verified }) =>
      Effect.gen(function* oneIdentity() {
        const { jaicome } = yield* Platforms;
        const identity = identityOf(`${sub}-both`, local, verified);

        const viaToken = yield* principalOfToken(yield* jaicome.mint(identity));

        const login = yield* oidcLogin("jaicome", jaicome, identity);
        const viaSession = yield* resolveWith({ cookie: login.cookie });

        expect(viaSession.id).toBe(viaToken.id);
      })
  );

  suite.effect.prop(
    "an OIDC sign-in before the token gives the same principal",
    { local: Local, sub: Sub },
    ({ local, sub }) =>
      Effect.gen(function* loginFirst() {
        const { jaicome } = yield* Platforms;
        const identity = identityOf(`${sub}-first`, local, true);
        const login = yield* oidcLogin("jaicome", jaicome, identity);
        const viaSession = yield* resolveWith({ cookie: login.cookie });

        const viaToken = yield* principalOfToken(yield* jaicome.mint(identity));

        expect(viaToken.id).toBe(viaSession.id);
      })
  );

  suite.effect.prop(
    "different subs are different principals",
    { first: Sub, local: Local, second: Sub },
    ({ first, local, second }) =>
      Effect.gen(function* distinctSubs() {
        const { jaicome } = yield* Platforms;

        if (first === second) {
          return;
        }

        const a = yield* principalOfToken(
          yield* jaicome.mint(identityOf(`${first}-d`, local, true))
        );

        const b = yield* principalOfToken(
          yield* jaicome.mint(identityOf(`${second}-d`, local, true))
        );

        expect(a.id).not.toBe(b.id);
      })
  );

  suite.effect.prop(
    "a token with a bad signature, audience, expiry, key id, issuer or key is Unauthenticated",
    { fault: Fault, local: Local, sub: Sub },
    ({ fault, local, sub }) =>
      Effect.gen(function* refusedToken() {
        const { jaicome } = yield* Platforms;

        const token = yield* faulty(
          jaicome,
          identityOf(sub, local, true),
          fault
        );

        const failure = yield* Effect.flip(principalOfToken(token));

        expect(failure).toBeInstanceOf(Unauthenticated);

        if (fault !== "issuer") {
          expect(failure.message).toContain("platform");
          expect(failure.message).toContain("token was refused");
        }
      })
  );

  suite.effect.prop(
    "odd email claims never stop a platform that does not trust emails",
    {
      email: Schema.Union([Schema.Null, Schema.Finite, Schema.Boolean]),
      hd: Schema.Union([Schema.Null, Schema.Finite, Schema.Boolean]),
      local: Local,
      sub: Sub,
      verified: Schema.Union([
        Schema.Literals(["TRUE", "yes", ""]),
        Schema.Null,
        Schema.Finite,
      ]),
    },
    ({ email, hd, local, sub, verified }) =>
      Effect.gen(function* oddClaims() {
        const { jaicome } = yield* Platforms;

        const viaToken = yield* principalOfToken(
          yield* jaicome.mint({
            email,
            email_verified: verified,
            hd,
            sub: `${sub}-odd`,
          })
        );

        const login = yield* oidcLogin("jaicome", jaicome, {
          email: `${local}@example.com`,
          email_verified: verified,
          hd,
          sub: `${sub}-odd-oidc`,
        });

        expect(viaToken.kind).toBe("platform");
        expect(login.cookie).toContain("session_token");
      })
  );

  suite.effect("a token from another platform's key does not pass", () =>
    Effect.gen(function* crossPlatform() {
      const { jaicome, netzero } = yield* Platforms;

      const token = yield* netzero.mint(identityOf("sub-x", "dave", true), {
        issuer: jaicome.issuer,
      });

      expect(yield* Effect.flip(principalOfToken(token))).toBeInstanceOf(
        Unauthenticated
      );
    })
  );

  suite.effect(
    "a token that expired within the 60 s tolerance still passes",
    () =>
      Effect.gen(function* tolerance() {
        const { jaicome } = yield* Platforms;

        const token = yield* jaicome.mint(
          identityOf("sub-late", "erin", true),
          {
            expiresInSeconds: -30,
          }
        );

        expect((yield* principalOfToken(token)).kind).toBe("platform");
      })
  );

  suite.effect("X-Board-As sets the profile on a platform token", () =>
    Effect.gen(function* profile() {
      const { jaicome } = yield* Platforms;
      const token = yield* jaicome.mint(identityOf("sub-as", "fred", true));

      const principal = yield* resolveWith({
        ...bearer(token),
        "x-board-as": "release-bot",
      });

      expect(principal.profile).toBe("release-bot");
    })
  );

  suite.effect(
    "a platform person gets a placeholder, unverified address even when the platform vouches for an email",
    () =>
      Effect.gen(function* placeholder() {
        const { jaicome } = yield* Platforms;
        const { instance } = yield* Auth;
        const context = yield* Effect.promise(() => instance.$context);

        const principal = yield* principalOfToken(
          yield* jaicome.mint({
            email: "claimed@example.com",
            email_verified: true,
            preferred_username: "claimer",
            sub: "Sub/With Odd*Chars",
          })
        );

        const user = yield* Effect.promise(() =>
          context.internalAdapter.findUserById(
            principal.id.slice("user:".length)
          )
        );

        expect(user?.email.endsWith("@jaicome.platform.invalid")).toBe(true);
        expect(user?.emailVerified).toBe(false);
        expect(user?.name).toBe("claimer");
      })
  );

  suite.effect(
    "an ID-token sign-in follows its platform's sign-up setting on a closed board",
    () =>
      Effect.gen(function* idTokenSignUp() {
        const { jaicome, netzero } = yield* Platforms;

        const open = yield* idTokenSignIn(
          jaicome,
          "jaicome",
          "sub-idtoken-open"
        );

        const policy = yield* idTokenSignIn(
          netzero,
          "netzero",
          "sub-idtoken-policy"
        );

        const principal = yield* resolveWith({ cookie: cookieOf(open) });

        expect(open.status).toBe(200);
        expect(principal.kind).toBe("person");
        expect(policy.status).toBe(403);
      })
  );

  suite.effect(
    "two platforms on one issuer each accept the tokens minted for their own audience",
    () =>
      Effect.gen(function* sharedIssuer() {
        const { jaicome } = yield* Platforms;
        const { instance } = yield* Auth;
        const context = yield* Effect.promise(() => instance.$context);

        const principal = yield* principalOfToken(
          yield* jaicome.mint(identityOf("sub-admin", "hana", true), {
            audience: "admin",
          })
        );

        const account = yield* Effect.promise(() =>
          context.adapter.findOne<{ readonly providerId: string }>({
            model: "account",
            where: [{ field: "accountId", value: "sub-admin" }],
          })
        );

        expect(principal.kind).toBe("platform");
        expect(account?.providerId).toBe("jaicome-admin");
      })
  );

  suite.effect(
    "an OIDC sign-in that claims an existing person's verified email is a different person",
    () =>
      Effect.gen(function* noTakeover() {
        const { jaicome } = yield* Platforms;
        const { instance } = yield* Auth;
        const context = yield* Effect.promise(() => instance.$context);

        const now = DateTime.toDateUtc(yield* DateTime.now);

        const victim = yield* Effect.promise(() =>
          context.adapter.create<{ readonly id: string }>({
            data: {
              createdAt: now,
              email: "victim@example.com",
              emailVerified: true,
              name: "Victim",
              updatedAt: now,
            },
            model: "user",
          })
        );

        const login = yield* oidcLogin("jaicome", jaicome, {
          email: "victim@example.com",
          email_verified: true,
          name: "Mallory",
          sub: "sub-takeover",
        });

        const principal = yield* resolveWith({ cookie: login.cookie });

        expect(principal.id).not.toBe(`user:${victim.id}`);
      })
  );

  suite.effect(
    "a platform token that claims an owner's email never makes its person that owner",
    () =>
      Effect.gen(function* noOwnerClaim() {
        const { jaicome, netzero } = yield* Platforms;
        const people = yield* People;
        const claim = { email: "boss@example.com", email_verified: true };

        const refused = yield* principalOfToken(
          yield* netzero.mint({ ...claim, sub: "sub-boss-policy" })
        ).pipe(Effect.flip);

        yield* principalOfToken(
          yield* jaicome.mint({ ...claim, sub: "sub-boss-open" })
        );

        expect(refused).toBeInstanceOf(Unauthenticated);
        expect(Option.isNone(yield* people.idByEmail("boss@example.com"))).toBe(
          true
        );
      })
  );

  suite.effect(
    "closed sign-up still admits a person from a platform whose sign-up is open",
    () =>
      Effect.gen(function* openPlatform() {
        const { jaicome } = yield* Platforms;

        const viaToken = yield* principalOfToken(
          yield* jaicome.mint(identityOf("sub-open-token", "gina", true))
        );

        const login = yield* oidcLogin(
          "jaicome",
          jaicome,
          identityOf("sub-open-oidc", "hank", true)
        );

        expect(viaToken.kind).toBe("platform");
        expect(login.cookie).toContain("session_token");
      })
  );

  suite.effect(
    "closed sign-up refuses a person from a platform whose sign-up follows policy",
    () =>
      Effect.gen(function* policyPlatform() {
        const { netzero } = yield* Platforms;

        const failure = yield* Effect.flip(
          principalOfToken(
            yield* netzero.mint(identityOf("sub-policy-token", "ivan", true))
          )
        );

        const login = yield* oidcLogin(
          "netzero",
          netzero,
          identityOf("sub-policy-oidc", "jane", true)
        );

        expect(failure).toBeInstanceOf(Unauthenticated);
        expect(failure.message).toContain("Sign-up is closed");
        expect(login.cookie).not.toContain("session_token");
      })
  );

  suite.effect("an email sign-up is still closed", () =>
    Effect.gen(function* emailSignup() {
      const response = yield* sendJson("/api/auth/sign-up/email", {
        email: "stranger@example.com",
        name: "Stranger",
        password: "password1234",
      });

      expect(response.status).toBe(403);
    })
  );
});
