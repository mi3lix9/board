import { Schema } from "effect";

export const ReachSchema = Schema.Literals(["domain", "cloudflare", "local"]);

export type Reach = typeof ReachSchema.Type;

const HostnameSchema = Schema.String.check(
  Schema.isPattern(/^(?!-)[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63})+$/u, {
    message: "host name such as board.example.com",
  })
);

const EmailSchema = Schema.String.check(
  Schema.isPattern(/^[^\s@]+@[^\s@]+\.[^\s@]+$/u, {
    message: "email address such as you@example.com",
  })
);

export const AnswersSchema = Schema.Struct({
  admin: EmailSchema,
  domain: Schema.optional(HostnameSchema),
  google: Schema.Boolean,
  googleDomain: Schema.optional(HostnameSchema),
  nightlyBackups: Schema.optional(Schema.Boolean),
  reach: ReachSchema,
});

export type Answers = typeof AnswersSchema.Type;

export const PartialAnswersSchema = Schema.Struct({
  admin: Schema.optional(EmailSchema),
  domain: Schema.optional(HostnameSchema),
  google: Schema.optional(Schema.Boolean),
  googleDomain: Schema.optional(HostnameSchema),
  nightlyBackups: Schema.optional(Schema.Boolean),
  reach: Schema.optional(ReachSchema),
});

export type PartialAnswers = typeof PartialAnswersSchema.Type;

export const SavedAnswersSchema = Schema.fromJsonString(PartialAnswersSchema);
