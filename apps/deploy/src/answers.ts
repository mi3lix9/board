import { Data } from "effect";

import type { Answers, PartialAnswers } from "./model.js";

export interface Ask {
  readonly field: "admin" | "domain" | "google" | "reach";
  readonly flag: string;
  readonly ask: string;
}

export type Resolution = Data.TaggedEnum<{
  Complete: { readonly answers: Answers };
  Asks: { readonly asks: readonly Ask[] };
}>;

export const Resolutions = Data.taggedEnum<Resolution>();

const REACH_ASK: Ask = {
  ask: "How should people reach the board: `domain` (Caddy, automatic HTTPS), `cloudflare` (tunnel, no open ports) or `local` (testing)? Pass it with `--reach <domain|cloudflare|local>`.",
  field: "reach",
  flag: "--reach",
};

const ADMIN_ASK: Ask = {
  ask: "What is the admin's email address? It becomes the board owner. Pass it with `--admin <email>`.",
  field: "admin",
  flag: "--admin",
};

const DOMAIN_ASK: Ask = {
  ask: "What host name will serve the board, for example board.example.com? Pass it with `--domain <host>`.",
  field: "domain",
  flag: "--domain",
};

const GOOGLE_ASK: Ask = {
  ask: "A board on a public address needs a sign-in that proves each person's email, and Google is the one setup configures. Use Google sign-in? Pass it with `--google` and set the Google client secrets when asked.",
  field: "google",
  flag: "--google",
};

export const emailDomain = (email: string) =>
  email.slice(email.lastIndexOf("@") + 1).toLowerCase();

export const PERSONAL_GOOGLE_DOMAINS = ["gmail.com", "googlemail.com"] as const;

const workspaceDomain = (email: string) => {
  const domain = emailDomain(email);

  return PERSONAL_GOOGLE_DOMAINS.some((personal) => personal === domain)
    ? undefined
    : domain;
};

const pick = <A>(flag: A | undefined, saved: A | undefined) => flag ?? saved;

export const resolveAnswers = (
  flags: PartialAnswers,
  saved: PartialAnswers
): Resolution => {
  const reach = pick(flags.reach, saved.reach);
  const admin = pick(flags.admin, saved.admin);
  const domain = pick(flags.domain, saved.domain);
  const needsDomain = reach === "domain" || reach === "cloudflare";
  const google = pick(flags.google, saved.google);

  const asks = [
    ...(reach === undefined ? [REACH_ASK] : []),
    ...(admin === undefined ? [ADMIN_ASK] : []),
    ...(needsDomain && domain === undefined ? [DOMAIN_ASK] : []),
    ...(needsDomain && google !== true ? [GOOGLE_ASK] : []),
  ];

  if (reach === undefined || admin === undefined || asks.length > 0) {
    return Resolutions.Asks({ asks });
  }

  const chosenGoogleDomain = pick(flags.googleDomain, saved.googleDomain);

  return Resolutions.Complete({
    answers: {
      admin,
      domain: needsDomain ? domain : undefined,
      google: google ?? false,
      googleDomain:
        google === true
          ? (chosenGoogleDomain ?? workspaceDomain(admin))
          : chosenGoogleDomain,
      nightlyBackups: pick(flags.nightlyBackups, saved.nightlyBackups),
      reach,
    },
  });
};
