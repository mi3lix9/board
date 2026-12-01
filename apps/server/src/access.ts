import { AuthStartupError, People, parseOwners } from "@mighty-board/auth";
import { livePolicy } from "@mighty-board/board";
import type { Grant, Policy } from "@mighty-board/board";
import { Config, Context, Effect, Layer, Option } from "effect";

import type { GrantSpec } from "./grants.ts";
import { grantsConfig, parseGrants } from "./grants.ts";

export interface AccessOptions {
  readonly bootstrap: boolean;
  readonly grants: string;
  readonly ownerEmails: readonly string[];
  readonly ownerIds: readonly string[];
}

const principalOf = (id: string) => `user:${id}`;

const isEmail = (value: string) => value.includes("@");

const PLATFORM_PREFIX = "platform:";

const platformOf = (entry: string) =>
  entry.startsWith(PLATFORM_PREFIX)
    ? entry.slice(PLATFORM_PREFIX.length)
    : undefined;

export class AccessControl extends Context.Service<
  AccessControl,
  {
    readonly policy: Policy;
    readonly setIntegrationGrants: (grants: readonly Grant[]) => void;
  }
>()("@mighty-board/server/AccessControl") {
  static readonly layerWith = (options: AccessOptions) =>
    Layer.effect(
      AccessControl,
      Effect.gen(function* makeAccessControl() {
        const people = yield* People;
        const parsed = parseGrants(options.grants);

        if ("error" in parsed) {
          return yield* new AuthStartupError({ message: parsed.error });
        }

        const platformOwner = options.ownerIds.find(
          (entry) => platformOf(entry) !== undefined
        );

        if (platformOwner !== undefined) {
          return yield* new AuthStartupError({
            message: `BOARD_OWNERS names ${platformOwner}. Owners are individual people, and a platform's people can change without the operator's say. Fix: list \`user:<id>\` or a verified email in \`BOARD_OWNERS\`, and give \`${platformOwner}\` channel permissions in \`BOARD_GRANTS\` instead.`,
          });
        }

        const resolve = (entry: string) => {
          const platform = platformOf(entry);

          if (platform !== undefined) {
            return people
              .idsForPlatform(platform)
              .pipe(Effect.map((ids) => ids.map(principalOf)));
          }

          return isEmail(entry)
            ? people
                .idByEmail(entry)
                .pipe(
                  Effect.map(Option.map(principalOf)),
                  Effect.map(Option.toArray)
                )
            : Effect.succeed([entry]);
        };

        const resolveAll = (entries: readonly string[]) =>
          // oxlint-disable-next-line unicorn/no-array-method-this-argument -- `Effect.forEach` is not `Array#forEach`; its second argument is the effectful mapper.
          Effect.forEach(entries, resolve).pipe(
            Effect.map((rows) => rows.flat())
          );

        const resolveGrant = (grant: GrantSpec) =>
          resolveAll(grant.principals).pipe(
            Effect.map((principals): Grant => ({
              can: grant.can,
              channels: grant.channels,
              principals,
            }))
          );

        const compute = Effect.gen(function* computePolicy() {
          const emailOwners = yield* resolveAll(options.ownerEmails);

          const founder = options.bootstrap
            ? yield* people.earliest.pipe(
                Effect.map(Option.map(principalOf)),
                Effect.map(Option.toArray)
              )
            : [];

          // oxlint-disable-next-line unicorn/no-array-method-this-argument -- `Effect.forEach` is not `Array#forEach`; its second argument is the effectful mapper.
          const grants = yield* Effect.forEach(parsed.grants, resolveGrant);

          return {
            grants: grants.filter((grant) => grant.principals.length > 0),
            owners: [...options.ownerIds, ...emailOwners, ...founder],
          } satisfies Policy;
        });

        const holder = { current: yield* compute };

        const refresh = compute.pipe(
          Effect.tap((next) =>
            Effect.sync(() => {
              holder.current = next;
            })
          ),
          Effect.asVoid
        );

        yield* people.onCreated(refresh);

        const noGrants: readonly Grant[] = [];

        const integration = { current: noGrants };

        return AccessControl.of({
          policy: livePolicy(() => ({
            grants: [...holder.current.grants, ...integration.current],
            owners: holder.current.owners,
          })),
          setIntegrationGrants: (grants) => {
            integration.current = grants;
          },
        });
      })
    );

  static readonly layer = Layer.unwrap(
    Effect.gen(function* readAccessConfig() {
      const owners = parseOwners(
        yield* Config.String("BOARD_OWNERS").pipe(Config.withDefault(""))
      );

      return AccessControl.layerWith({
        bootstrap: owners.emails.length === 0 && owners.ids.length === 0,
        grants: yield* grantsConfig,
        ownerEmails: owners.emails,
        ownerIds: owners.ids,
      });
    })
  );
}
