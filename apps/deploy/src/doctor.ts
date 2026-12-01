import { Schema } from "effect";

import type { Reach } from "./model.js";

export const CheckSchema = Schema.Struct({
  check: Schema.String,
  detail: Schema.String,
  fix: Schema.UndefinedOr(Schema.String),
  ok: Schema.Boolean,
});

export type Check = typeof CheckSchema.Type;

export const composeAtLeast = (
  version: string,
  minimum: readonly [number, number]
) => {
  const groups = /^v?(?<major>\d+)\.(?<minor>\d+)/u.exec(
    version.trim()
  )?.groups;

  if (groups === undefined) {
    return false;
  }

  const major = Number(groups.major);
  const minor = Number(groups.minor);

  return major > minimum[0] || (major === minimum[0] && minor >= minimum[1]);
};

export const check = (
  name: string,
  ok: boolean,
  detail: string,
  fix?: string
): Check => ({ check: name, detail, fix: ok ? undefined : fix, ok });

export const portsToCheck = (reach: Reach) =>
  reach === "domain" ? [80, 443, 4100] : [4100];

export const backupFileName = (isoInstant: string) =>
  `board-${isoInstant.slice(0, 19).replace("T", "-").replaceAll(":", "")}.sql.gz`;
