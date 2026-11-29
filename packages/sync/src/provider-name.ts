import { Option, Schema } from "effect";

export const ProviderNameSchema = Schema.Literals([
  "slack",
  "linear",
  "github",
  "telegram",
]);

export type ProviderName = typeof ProviderNameSchema.Type;

const keyPattern =
  /^(?<provider>slack|linear|github|telegram)(?:-[a-z0-9_]+)?$/u;

export const ProviderKey = Schema.String.check(Schema.isPattern(keyPattern));

export const providerOfKey = (key: string): Option.Option<ProviderName> => {
  const found = keyPattern.exec(key)?.groups?.provider;

  return Schema.is(ProviderNameSchema)(found)
    ? Option.some(found)
    : Option.none();
};
