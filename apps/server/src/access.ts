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

export class AccessControl extends Context.Service<
  AccessControl,
  { readonly policy: Policy }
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

        const resolve = (entry: string) =>
          isEmail(entry)
            ? people
                .idByEmail(entry)
                .pipe(
                  Effect.map(Option.map(principalOf)),
                  Effect.map(Option.toArray)
                )
            : Effect.succeed([entry]);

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

        return AccessControl.of({ policy: livePolicy(() => holder.current) });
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
