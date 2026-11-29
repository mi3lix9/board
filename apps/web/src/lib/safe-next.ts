const ORIGIN = "http://same-origin.invalid";

const hasControl = (value: string) => {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.codePointAt(index) ?? 0;

    if (code < 32 || code === 127 || code === 92) {
      return true;
    }
  }

  return false;
};

export const safeNext = (value: string | null | undefined): string | null => {
  if (
    value === null ||
    value === undefined ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    hasControl(value) ||
    !URL.canParse(value, ORIGIN)
  ) {
    return null;
  }

  const url = new URL(value, ORIGIN);
  const normalized = `${url.pathname}${url.search}${url.hash}`;

  if (
    url.origin !== ORIGIN ||
    !normalized.startsWith("/") ||
    normalized.startsWith("//") ||
    normalized.startsWith("/\\") ||
    hasControl(normalized) ||
    new URL(normalized, ORIGIN).origin !== ORIGIN
  ) {
    return null;
  }

  return normalized;
};

export const platformCallbackURL = (
  next: string | null | undefined,
  origin: string
): string => new URL(safeNext(next) ?? "/", origin).href;
