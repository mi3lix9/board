const ASSIGNMENT =
  /^\s*(?:export\s+)?(?<key>[A-Za-z_][A-Za-z0-9_]*)\s*=(?<value>.*)$/u;

const keyOf = (line: string) => ASSIGNMENT.exec(line)?.groups?.key;

const unquote = (raw: string) => {
  const value = raw.trim();
  const quote = value.at(0);

  const quoted =
    (quote === '"' || quote === "'") &&
    value.at(-1) === quote &&
    value.length > 1;

  return quoted ? value.slice(1, -1) : value;
};

export const readEnvValue = (text: string, key: string) => {
  const found = text
    .split("\n")
    .flatMap((line) => {
      const groups = ASSIGNMENT.exec(line)?.groups;

      return groups?.key === key ? [unquote(groups.value ?? "")] : [];
    })
    .at(-1);

  return found;
};

export const mergeEnv = (
  existing: string,
  owned: Readonly<Record<string, string>>
) => {
  const seen = new Set<string>();

  const kept = existing.split("\n").flatMap((line) => {
    const key = keyOf(line);
    const value = key === undefined ? undefined : owned[key];

    if (key === undefined || value === undefined) {
      return [line];
    }

    if (seen.has(key)) {
      return [];
    }

    seen.add(key);

    return [`${key}=${value}`];
  });

  const body = kept.at(-1) === "" ? kept.slice(0, -1) : kept;

  const appended = Object.entries(owned)
    .filter(([key]) => !seen.has(key))
    .map(([key, value]) => `${key}=${value}`);

  return `${[...body, ...appended].join("\n")}\n`;
};

export const chooseAuthSecret = (existing: string, fresh: string) => {
  const current = readEnvValue(existing, "AUTH_SECRET");

  return current === undefined || current === "" ? fresh : current;
};
