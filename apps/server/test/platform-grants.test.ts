import { describe, expect, it } from "@effect/vitest";
import { signupPolicyOf } from "@mighty-board/auth";
import type { PlatformSettings } from "@mighty-board/auth";
import { boardContracts } from "@mighty-board/board/contracts";
import { toRpcGroup } from "@mighty-board/capability/rpc-group";
import { Context, Effect, Exit, Layer, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { RpcClient, RpcSerialization } from "effect/rpc";

import { startFakeIssuer } from "./fake-issuer.ts";
import type { FakeIssuer } from "./fake-issuer.ts";
import {
  TestApp,
  bodyOf,
  call,
  newPerson,
  serveApp,
  uniqueChannel,
} from "./harness.ts";
import { connect } from "./mcp-client.ts";

class Issuers extends Context.Service<
  Issuers,
  { readonly jaicome: FakeIssuer; readonly netzero: FakeIssuer }
>()("@mighty-board/server/test/Issuers") {
  static readonly layer = Layer.effect(
    Issuers,
    Effect.all({
      jaicome: startFakeIssuer("board"),
      netzero: startFakeIssuer("board"),
    }).pipe(Effect.map(Issuers.of))
  );
}

const Failure = Schema.Struct({
  error: Schema.Struct({ code: Schema.String }),
});

const Message = Schema.Struct({ id: Schema.String, text: Schema.String });

const Me = Schema.Struct({
  actor: Schema.Struct({ principal: Schema.String }),
});

const CallResult = Schema.Struct({ structuredContent: Me });

const boardRpc = toRpcGroup(boardContracts).group;

const rpcWithToken = (base: string, token: string) =>
  RpcClient.make(boardRpc).pipe(
    Effect.provide(
      RpcClient.layerProtocolHttp({
        transformClient: HttpClient.mapRequest((request) =>
          request.pipe(
            HttpClientRequest.setUrl(`${base}/rpc`),
            HttpClientRequest.bearerToken(token)
          )
        ),
        url: "",
      }).pipe(
        Layer.provide(RpcSerialization.layerNdjson),
        Layer.provide(FetchHttpClient.layer)
      )
    )
  );

const codeOf = (response: Response) =>
  bodyOf(Failure, response).pipe(Effect.map((failure) => failure.error.code));

const platformOf = (id: string, issuer: FakeIssuer): PlatformSettings => ({
  audience: issuer.audience,
  clientId: undefined,
  clientSecret: undefined,
  domains: [],
  id,
  issuer: issuer.issuer,
  name: id,
  signup: "open",
  trustEmail: false,
});

const compact = "eng/=platform:jaicome:read+post;ops/=platform:jaicome:read";

const json =
  '[{"channels":["eng/"],"principals":["platform:jaicome"],"can":["read","post"]},{"channels":["ops/"],"principals":["platform:jaicome"],"can":["read"]}]';

const appWith = (grants: string) =>
  Layer.unwrap(
    Effect.gen(function* buildApp() {
      const issuers = yield* Issuers;

      return TestApp.layerRestricted({
        access: { bootstrap: true, grants, ownerEmails: [], ownerIds: [] },
        platforms: [
          platformOf("jaicome", issuers.jaicome),
          platformOf("netzero", issuers.netzero),
        ],
        signup: signupPolicyOf({ mode: "closed" }),
      });
    })
  ).pipe(Layer.provideMerge(Issuers.layer));

describe("platform grants", () => {
  for (const [syntax, grants] of [
    ["compact", compact],
    ["JSON", json],
  ] as const) {
    it.layer(appWith(grants))(`BOARD_GRANTS in ${syntax} syntax`, (test) => {
      test.effect(
        "a platform grant lets that platform's people post where it allows and nowhere else",
        () =>
          Effect.gen(function* platformGrant() {
            const { jaicome, netzero } = yield* Issuers;
            const founder = yield* newPerson("founder");
            const engChannel = `eng/${yield* uniqueChannel("granted")}`;
            const opsChannel = `ops/${yield* uniqueChannel("readonly")}`;
            const secretChannel = `secret/${yield* uniqueChannel("hidden")}`;

            for (const channel of [engChannel, opsChannel, secretChannel]) {
              const made = yield* call(
                "message_post",
                { channel, text: "seed" },
                { token: founder.token }
              );

              expect(made.status).toBe(200);
            }

            const jaicomeToken = yield* jaicome.mint("jaicome-user-1");
            const netzeroToken = yield* netzero.mint("netzero-user-1");

            const granted = yield* call(
              "message_post",
              { channel: engChannel, text: "from jaicome" },
              { token: jaicomeToken }
            );

            expect(granted.status).toBe(200);

            const laterArrival = yield* call(
              "message_post",
              { channel: engChannel, text: "a second person" },
              { token: yield* jaicome.mint("jaicome-user-2") }
            );

            expect(laterArrival.status).toBe(200);
            expect((yield* bodyOf(Message, granted)).text).toBe("from jaicome");

            const readOnly = yield* call(
              "message_post",
              { channel: opsChannel, text: "not allowed" },
              { token: jaicomeToken }
            );

            expect(readOnly.status).toBe(403);
            expect(yield* codeOf(readOnly)).toBe("forbidden");

            const hidden = yield* call(
              "message_post",
              { channel: secretChannel, text: "not allowed" },
              { token: jaicomeToken }
            );

            expect(hidden.status).toBe(404);

            const otherPlatform = yield* call(
              "message_post",
              { channel: engChannel, text: "from netzero" },
              { token: netzeroToken }
            );

            expect(otherPlatform.status).toBe(404);
          })
      );
    });
  }

  it.layer(appWith(compact), { excludeTestServices: true })(
    "platform tokens on every surface",
    (test) => {
      test.effect(
        "the same platform person is resolved on /api/v1, /rpc and /mcp",
        () =>
          Effect.gen(function* everySurface() {
            const { jaicome } = yield* Issuers;
            const base = yield* serveApp;
            const token = yield* jaicome.mint("jaicome-surfaces");

            const overHttp = yield* call("me", {}, { token });
            const viaHttp = yield* bodyOf(Me, overHttp);

            const rpc = yield* rpcWithToken(base, token);
            const viaRpc = yield* rpc.me({}).pipe(Effect.orDie);

            const client = yield* connect(token);

            const viaMcp = yield* Effect.promise(() =>
              client.callTool({ arguments: {}, name: "me" })
            ).pipe(
              Effect.flatMap(Schema.decodeUnknownEffect(CallResult)),
              Effect.orDie
            );

            const { principal } = viaHttp.actor;

            expect(principal.startsWith("user:")).toBe(true);
            expect(viaRpc.actor.principal).toBe(principal);
            expect(viaMcp.structuredContent.actor.principal).toBe(principal);
          }).pipe(Effect.scoped)
      );
    }
  );

  it.effect("BOARD_OWNERS refuses a platform principal", () =>
    Effect.gen(function* refusedOwner() {
      const exit = yield* Effect.exit(
        Effect.scoped(
          Layer.build(
            TestApp.layerRestricted({
              access: {
                bootstrap: false,
                grants: "",
                ownerEmails: [],
                ownerIds: ["platform:jaicome"],
              },
              signup: signupPolicyOf({ mode: "closed" }),
            })
          )
        )
      );

      expect(Exit.isFailure(exit)).toBe(true);
      expect(String(exit)).toContain("BOARD_OWNERS names platform:jaicome");
    })
  );
});
