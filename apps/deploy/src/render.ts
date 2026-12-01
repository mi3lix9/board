import type { Answers } from "./model.js";
import type { SecretName } from "./secrets.js";

export type SecretValues = Readonly<Partial<Record<SecretName, string>>>;

export const publicUrl = (answers: Answers) =>
  answers.reach === "local"
    ? "http://localhost:4100"
    : `https://${answers.domain ?? ""}`;

export const composeProfiles = (answers: Answers) =>
  [
    ...(answers.reach === "local" ? [] : [answers.reach]),
    ...(answers.nightlyBackups === true ? ["backup"] : []),
  ].join(",");

const firstPersonOwns = (answers: Answers) =>
  answers.reach === "local" && !answers.google;

const PROFILE_SERVICES = [
  { profile: "domain", service: "caddy" },
  { profile: "cloudflare", service: "cloudflared" },
  { profile: "backup", service: "backup" },
] as const;

export const inactiveServices = (answers: Answers) => {
  const active = composeProfiles(answers).split(",");

  return PROFILE_SERVICES.filter(({ profile }) => !active.includes(profile));
};

const signupMode = (answers: Answers, invites: string) => {
  if (firstPersonOwns(answers)) {
    return "open";
  }

  return invites.trim() === "" ? "closed" : "invite";
};

export const renderEnv = (answers: Answers, invites = "") => ({
  AUTH_SIGNUP: signupMode(answers, invites),
  BOARD_DOMAIN: answers.reach === "local" ? "" : (answers.domain ?? ""),
  BOARD_OWNERS: firstPersonOwns(answers) ? "" : answers.admin,
  COMPOSE_PROFILES: composeProfiles(answers),
  PUBLIC_URL: publicUrl(answers),
});

export const requiredSecrets = (answers: Answers): readonly SecretName[] => [
  ...(answers.google
    ? (["google-client-id", "google-client-secret"] as const)
    : []),
  ...(answers.reach === "cloudflare"
    ? (["cloudflare-tunnel-token"] as const)
    : []),
];

export const missingSecrets = (answers: Answers, values: SecretValues) =>
  requiredSecrets(answers).filter((name) => (values[name] ?? "") === "");

const ESCAPED_QUOTE = `${String.fromCodePoint(92)}u0027`;

const singleQuoted = (value: string) =>
  `'${value.replaceAll("'", ESCAPED_QUOTE)}'`;

const authPlatforms = (answers: Answers, values: SecretValues) => {
  const clientId = values["google-client-id"];
  const clientSecret = values["google-client-secret"];

  return answers.google && clientId !== undefined && clientSecret !== undefined
    ? [
        {
          clientId,
          clientSecret,
          domains:
            answers.googleDomain === undefined ? [] : [answers.googleDomain],
          id: "google",
          issuer: "https://accounts.google.com",
          name: "Google",
          signup: answers.googleDomain === undefined ? "policy" : "open",
          trustEmail: true,
        },
      ]
    : [];
};

const envLines = (lines: readonly string[]) =>
  lines.length === 0 ? "" : `${lines.join("\n")}\n`;

export const renderSecretsEnv = (answers: Answers, values: SecretValues) => {
  const platforms = authPlatforms(answers, values);
  const token = values["cloudflare-tunnel-token"];

  return {
    server: envLines(
      platforms.length === 0
        ? []
        : [`AUTH_PLATFORMS=${singleQuoted(JSON.stringify(platforms))}`]
    ),
    tunnel: envLines(
      answers.reach === "cloudflare" && token !== undefined && token !== ""
        ? [`TUNNEL_TOKEN=${singleQuoted(token)}`]
        : []
    ),
  };
};
