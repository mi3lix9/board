import type { Permission } from "./schema.ts";

export interface Grant {
  readonly can: readonly Permission[];
  readonly channels: readonly string[];
  readonly principals: readonly string[];
}

export interface Policy {
  readonly grants: readonly Grant[];
  readonly owners: readonly string[];
}

export const everyone = "*";

export const livePolicy = (read: () => Policy): Policy => ({
  get grants() {
    return read().grants;
  },
  get owners() {
    return read().owners;
  },
});

export const openPolicy: Policy = { grants: [], owners: [everyone] };

export const allPermissions: readonly Permission[] = [
  "read",
  "post",
  "react",
  "label",
  "manage",
];

export const matchesChannelPattern = (
  pattern: string,
  channel: string
): boolean => {
  if (pattern === "*") {
    return true;
  }

  if (pattern.endsWith("/")) {
    return channel.startsWith(pattern);
  }

  return pattern === channel;
};

const isOwner = (policy: Policy, principal: string): boolean =>
  policy.owners.includes(everyone) || policy.owners.includes(principal);

export const permits = (
  policy: Policy,
  principal: string,
  channel: string,
  permission: Permission
): boolean => {
  if (isOwner(policy, principal)) {
    return true;
  }

  return policy.grants.some(
    (grant) =>
      (grant.principals.includes(everyone) ||
        grant.principals.includes(principal)) &&
      grant.channels.some((pattern) =>
        matchesChannelPattern(pattern, channel)
      ) &&
      (grant.can.includes(permission) || grant.can.includes("manage"))
  );
};

export interface Capability {
  readonly can: readonly Permission[];
  readonly channels: string;
}

export const capabilitiesOf = (
  policy: Policy,
  principal: string
): readonly Capability[] => {
  if (isOwner(policy, principal)) {
    return [{ can: allPermissions, channels: "*" }];
  }

  return policy.grants
    .filter(
      (grant) =>
        grant.principals.includes(everyone) ||
        grant.principals.includes(principal)
    )
    .flatMap((grant) =>
      grant.channels.map((channels) => ({ can: grant.can, channels }))
    );
};
