const LOOPBACK_HOSTS: ReadonlySet<string> = new Set([
  "127.0.0.1",
  "[::1]",
  "localhost",
]);

const HTTP_AUTHORITY = /^http:\/\/(?<authority>[^/?#]*)/iu;

const hostnameOf = (authority: string) => {
  const hostAndPort = authority.slice(authority.lastIndexOf("@") + 1);

  if (!hostAndPort.startsWith("[")) {
    return (hostAndPort.split(":")[0] ?? "").toLowerCase();
  }

  const end = hostAndPort.indexOf("]");

  return end === -1 ? "" : hostAndPort.slice(0, end + 1).toLowerCase();
};

const rawHttpHostname = (uri: string) => {
  const authority = HTTP_AUTHORITY.exec(uri)?.groups?.authority;

  return authority === undefined ? "" : hostnameOf(authority);
};

export const isLoopbackHttpRedirect = (uri: string) => {
  const hostname = rawHttpHostname(uri);

  if (!LOOPBACK_HOSTS.has(hostname)) {
    return false;
  }

  return (
    URL.canParse(uri) &&
    new URL(uri).username === "" &&
    new URL(uri).password === "" &&
    !uri.includes("#")
  );
};

export const isAcceptableRedirect = (uri: string) => {
  if (!URL.canParse(uri) || uri.includes("#")) {
    return false;
  }

  const url = new URL(uri);

  if (url.username !== "" || url.password !== "") {
    return false;
  }

  if (url.protocol === "https:") {
    return !LOOPBACK_HOSTS.has(url.hostname);
  }

  return isLoopbackHttpRedirect(uri);
};
