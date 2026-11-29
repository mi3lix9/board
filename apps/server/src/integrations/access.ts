import type { BoardService, Grant } from "@mighty-board/board";
import { systemActor } from "@mighty-board/board";
import { Effect, Option, Stream } from "effect";

import { AccessControl } from "../access.ts";
import type { ConfiguredLink } from "./settings.ts";

export const INTEGRATION_PERMISSIONS = [
  "read",
  "post",
  "react",
  "label",
] as const;

export interface LinkedChannel {
  readonly channel: string;
  readonly key: string;
}

export const integrationGrants = (
  links: readonly LinkedChannel[],
  keys: readonly string[]
): readonly Grant[] =>
  keys.flatMap((key) => {
    const channels = [
      ...new Set(
        links.flatMap((link) => (link.key === key ? [link.channel] : []))
      ),
    ];

    return channels.length === 0
      ? []
      : [
          {
            can: INTEGRATION_PERMISSIONS,
            channels,
            principals: [key],
          } satisfies Grant,
        ];
  });

export const systemLinkGrant = (
  configured: readonly ConfiguredLink[]
): readonly Grant[] =>
  configured.length === 0
    ? []
    : [
        {
          can: ["manage"],
          channels: [...new Set(configured.map((link) => link.channel))],
          principals: [systemActor.principal],
        },
      ];

export interface IntegrationAccessOptions {
  readonly board: BoardService;
  readonly configured: readonly ConfiguredLink[];
  readonly keys: readonly string[];
}

export const startIntegrationAccess = (options: IntegrationAccessOptions) =>
  Effect.gen(function* startAccess() {
    const { board, configured, keys } = options;
    const access = yield* Effect.serviceOption(AccessControl);

    if (Option.isNone(access)) {
      return { refresh: Effect.void };
    }

    const refresh = board
      .inspect((state) =>
        [...state.links.values()].map((link) => ({
          channel: link.channel,
          key: link.provider,
        }))
      )
      .pipe(
        Effect.tap((links) =>
          Effect.sync(() => {
            access.value.setIntegrationGrants([
              ...systemLinkGrant(configured),
              ...integrationGrants(links, keys),
            ]);
          })
        ),
        Effect.asVoid
      );

    const head = yield* board.inspect((state) => state.head);

    yield* refresh;

    yield* board.tail(head).pipe(
      Stream.filter(
        (event) =>
          event.type === "integration.linked" ||
          event.type === "integration.unlinked"
      ),
      Stream.runForEach(() => refresh),
      Effect.forkScoped
    );

    return { refresh };
  });
