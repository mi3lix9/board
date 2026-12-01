import type { FileSystem, Path } from "effect";
import { Config, Effect, Option, Redacted, Schema } from "effect";

// oxlint-disable-next-line anti-slop-effect/no-service-constructor-imports -- The store is picked from Config at the composition root; `makeLocalStore` is a plain factory over FileSystem.
import { makeLocalStore } from "./local-store.ts";
// oxlint-disable-next-line anti-slop-effect/no-service-constructor-imports -- The store is picked from Config at the composition root; `makeR2Store` is a plain factory over fetch.
import { makeR2Store } from "./r2-store.ts";
import type { AttachmentStoreService } from "./store.ts";

export const ATTACHMENT_KINDS = ["local", "r2"] as const;

export class AttachmentsMisconfigured extends Schema.TaggedError<
  AttachmentsMisconfigured,
  { readonly brand: unique symbol }
>()("AttachmentsMisconfigured", { missing: Schema.Array(Schema.String) }) {
  override get message() {
    return `ATTACHMENTS=r2 needs ${this.missing.join(", ")}. The server cannot reach the bucket without them. Fix: set them in the environment, or set \`ATTACHMENTS=local\` to store files under \`ATTACHMENTS_DIR\`.`;
  }
}

const attachmentConfig = Config.all({
  accessKeyId: Config.option(Config.String("R2_ACCESS_KEY_ID")),
  accountId: Config.option(Config.String("R2_ACCOUNT_ID")),
  bucket: Config.option(Config.String("R2_BUCKET")),
  directory: Config.String("ATTACHMENTS_DIR").pipe(
    Config.withDefault("data/attachments")
  ),
  endpoint: Config.option(Config.String("R2_ENDPOINT")),
  kind: Config.Literals(ATTACHMENT_KINDS, "ATTACHMENTS").pipe(
    Config.withDefault("local" as const)
  ),
  secretAccessKey: Config.option(Config.Redacted("R2_SECRET_ACCESS_KEY")),
});

export const attachmentStoreFromConfig: Effect.Effect<
  AttachmentStoreService,
  Config.ConfigError | AttachmentsMisconfigured,
  FileSystem.FileSystem | Path.Path
> = Effect.gen(function* selectStore() {
  const settings = yield* attachmentConfig;

  if (settings.kind === "local") {
    return yield* makeLocalStore(settings.directory);
  }

  const endpoint = Option.orElse(settings.endpoint, () =>
    settings.accountId.pipe(
      Option.map((account) => `https://${account}.r2.cloudflarestorage.com`)
    )
  );

  const missing = [
    ...(Option.isNone(endpoint) ? ["R2_ENDPOINT or R2_ACCOUNT_ID"] : []),
    ...(Option.isNone(settings.bucket) ? ["R2_BUCKET"] : []),
    ...(Option.isNone(settings.accessKeyId) ? ["R2_ACCESS_KEY_ID"] : []),
    ...(Option.isNone(settings.secretAccessKey)
      ? ["R2_SECRET_ACCESS_KEY"]
      : []),
  ];

  if (
    Option.isNone(endpoint) ||
    Option.isNone(settings.bucket) ||
    Option.isNone(settings.accessKeyId) ||
    Option.isNone(settings.secretAccessKey)
  ) {
    return yield* new AttachmentsMisconfigured({ missing });
  }

  return makeR2Store({
    accessKeyId: settings.accessKeyId.value,
    bucket: settings.bucket.value,
    endpoint: endpoint.value,
    secretAccessKey: Redacted.value(settings.secretAccessKey.value),
  });
});
