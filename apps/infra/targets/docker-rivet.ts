import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Docker from "@alchemy.run/docker";
import * as Rivet from "@alchemy.run/rivet";
import * as Alchemy from "alchemy";
import * as Output from "alchemy/Output";
import { Random } from "alchemy/Random";
import { Config, Effect, Layer, Option, Redacted } from "effect";

import { BoardLogRivet, ControlPlane, POOL_NAME } from "../src/rivet-node.ts";

const GATEWAY_PORT = 4100;

const POSTGRES_USER = "mighty_board";

const POSTGRES_DB = "mighty_board";

const PLAIN_PASSTHROUGH = [
  "AUTH_SIGNUP",
  "AUTH_INVITES",
  "BOARD_OWNERS",
  "BOARD_GRANTS",
  "GITHUB_CLIENT_ID",
  "SLACK_BOT_USER_ID",
  "SLACK_BOT_ID",
  "SLACK_KEY",
  "SLACK_CHANNEL_MAP",
  "LINEAR_SELF_USER_ID",
  "LINEAR_TEAM_ID",
  "LINEAR_KEY",
  "LINEAR_CHANNEL_MAP",
  "GITHUB_BOT_LOGIN",
  "GITHUB_KEY",
  "GITHUB_CHANNEL_MAP",
  "TELEGRAM_KEY",
  "TELEGRAM_CHANNEL_MAP",
] as const;

const SECRET_PASSTHROUGH = [
  "GITHUB_CLIENT_SECRET",
  "SLACK_SIGNING_SECRET",
  "SLACK_BOT_TOKEN",
  "LINEAR_WEBHOOK_SECRET",
  "LINEAR_API_KEY",
  "GITHUB_WEBHOOK_SECRET",
  "GITHUB_TOKEN",
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_WEBHOOK_SECRET",
] as const;

type PassthroughValue = string | Redacted.Redacted;

const passthroughEntry = (
  name: string,
  read: (name: string) => Config.Config<Option.Option<PassthroughValue>>
) => read(name).pipe(Effect.map(Option.map((value) => [name, value] as const)));

const readPassthrough = Effect.gen(function* readPassthrough() {
  // oxlint-disable-next-line unicorn/no-array-method-this-argument -- `Effect.forEach` is not `Array#forEach`; its second argument is the effectful mapper.
  const plain = yield* Effect.forEach(PLAIN_PASSTHROUGH, (name) =>
    passthroughEntry(name, (key) => Config.option(Config.String(key)))
  );

  // oxlint-disable-next-line unicorn/no-array-method-this-argument -- `Effect.forEach` is not `Array#forEach`; its second argument is the effectful mapper.
  const secrets = yield* Effect.forEach(SECRET_PASSTHROUGH, (name) =>
    passthroughEntry(name, (key) => Config.option(Config.Redacted(key)))
  );

  return Object.fromEntries([...plain, ...secrets].flatMap(Option.toArray));
});

const environment = Config.all({
  attachments: Config.Literals(["r2", "local"], "ATTACHMENTS").pipe(
    Config.withDefault("r2" as const)
  ),
  authSecret: Config.Redacted("AUTH_SECRET"),
  gatewayPort: Config.Port("GATEWAY_PORT").pipe(Config.withDefault(80)),
  publicUrl: Config.String("PUBLIC_URL"),
});

export default Alchemy.Stack(
  "MightyBoardDockerRivet",
  {
    providers: Layer.mergeAll(
      Docker.providers(),
      Rivet.providers(),
      Cloudflare.providers()
    ),
    state: Alchemy.localState(),
  },
  Effect.gen(function* dockerRivetStack() {
    const settings = yield* environment;
    const passthrough = yield* readPassthrough;
    const cluster = yield* Rivet.Cluster.pipe(Effect.provide(ControlPlane));

    yield* Effect.scoped(Layer.build(BoardLogRivet));

    const { network } = cluster;

    if (network === undefined || network.kind !== "docker") {
      return yield* Effect.die(
        "The Rivet control plane has no Docker network. The gateway and Postgres join it. Fix: use `RivetDocker.SwarmControlPlane` in `apps/infra/src/rivet-node.ts`."
      );
    }

    const postgresPassword = yield* Random("PostgresPassword", { bytes: 24 });
    const postgresData = yield* Docker.Volume("PostgresData");

    const postgres = yield* Docker.Service("Postgres", {
      environment: {
        POSTGRES_DB,
        POSTGRES_PASSWORD: postgresPassword.text,
        POSTGRES_USER,
      },
      image: "postgres:17",
      networks: [{ aliases: ["postgres"], name: network.name }],
      replicas: 1,
      volumes: [
        {
          containerPath: "/var/lib/postgresql/data",
          hostPath: postgresData.name,
        },
      ],
    });

    const bucket =
      settings.attachments === "r2"
        ? Option.some(yield* Cloudflare.R2.Bucket("Attachments"))
        : Option.none();

    const image = yield* Docker.Image("BoardGatewayImage", {
      build: {
        context: new URL("../../../", import.meta.url).pathname,
        dockerfile: "apps/server/Dockerfile",
      },
    });

    const gateway = yield* Docker.Service("BoardGateway", {
      environment: {
        ...passthrough,
        ATTACHMENTS: settings.attachments,
        AUTH_SECRET: settings.authSecret,
        BOARD_LOG: "rivet",
        DATABASE_URL: postgresPassword.text.pipe(
          Output.map((password) =>
            Redacted.make(
              `postgres://${POSTGRES_USER}:${Redacted.value(password)}@postgres:5432/${POSTGRES_DB}`
            )
          )
        ),
        PORT: String(GATEWAY_PORT),
        PUBLIC_URL: settings.publicUrl,
        RIVET_BoardLog_ENDPOINT: cluster.clientEndpoint ?? cluster.endpoint,
        RIVET_BoardLog_NAMESPACE: cluster.namespace,
        RIVET_BoardLog_POOL: POOL_NAME,
        RIVET_BoardLog_TOKEN: cluster.token,
      },
      image,
      networks: [{ name: network.name }],
      ports: [{ external: settings.gatewayPort, internal: GATEWAY_PORT }],
      replicas: 1,
    });

    return {
      attachmentsBucket: bucket.pipe(Option.map((value) => value.bucketName)),
      gateway: gateway.name,
      postgres: postgres.name,
    };
  })
);
