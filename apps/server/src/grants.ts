import { PermissionSchema } from "@mighty-board/board";
import type { Permission } from "@mighty-board/board";
import { Config, Result, Schema } from "effect";

export interface GrantSpec {
  readonly can: readonly Permission[];
  readonly channels: readonly string[];
  readonly principals: readonly string[];
}

const GrantJson = Schema.Array(
  Schema.Struct({
    can: Schema.Array(PermissionSchema),
    channels: Schema.Array(Schema.String),
    principals: Schema.Array(Schema.String),
  })
);

const decodeJson = Schema.decodeUnknownResult(Schema.fromJsonString(GrantJson));

const isPermission = Schema.is(PermissionSchema);

const syntax = (detail: string) =>
  `BOARD_GRANTS is invalid: ${detail}. Grants are \`pattern=principal,principal:perm+perm;...\` (permissions: read, post, react, label, manage) or a JSON array of \`{channels, principals, can}\`. Fix: correct \`BOARD_GRANTS\`, for example \`eng/=user:abc:read+post;*=*:read\`.`;

const parseEntry = (entry: string): Result.Result<GrantSpec, string> => {
  const equals = entry.indexOf("=");
  const colon = entry.lastIndexOf(":");

  if (equals <= 0 || colon <= equals + 1) {
    return Result.fail(
      syntax(`"${entry}" is not pattern=principals:permissions`)
    );
  }

  const pattern = entry.slice(0, equals).trim();

  const principals = entry
    .slice(equals + 1, colon)
    .split(",")
    .map((principal) => principal.trim())
    .filter((principal) => principal !== "");

  const can = entry
    .slice(colon + 1)
    .split("+")
    .map((permission) => permission.trim());

  const unknown = can.find((permission) => !isPermission(permission));

  if (unknown !== undefined) {
    return Result.fail(
      syntax(`"${unknown}" is not a permission in "${entry}"`)
    );
  }

  if (pattern === "" || principals.length === 0) {
    return Result.fail(
      syntax(`"${entry}" needs a channel pattern and a principal`)
    );
  }

  return Result.succeed({
    can: can.filter(isPermission),
    channels: [pattern],
    principals,
  });
};

export const parseGrants = (
  raw: string
): { readonly grants: readonly GrantSpec[] } | { readonly error: string } => {
  const text = raw.trim();

  if (text === "") {
    return { grants: [] };
  }

  if (text.startsWith("[")) {
    return Result.match(decodeJson(text), {
      onFailure: (failure) => ({ error: syntax(failure.message) }),
      onSuccess: (grants) => ({ grants }),
    });
  }

  const entries = text
    .split(";")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "")
    .map(parseEntry);

  const failed = entries.find(Result.isFailure);

  return failed === undefined
    ? { grants: entries.filter(Result.isSuccess).map((entry) => entry.success) }
    : { error: failed.failure };
};

export const grantsConfig = Config.String("BOARD_GRANTS").pipe(
  Config.withDefault("")
);
