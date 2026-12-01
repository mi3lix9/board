const ESCAPES = new Map([
  ['"', "&quot;"],
  ["&", "&amp;"],
  ["'", "&#39;"],
  ["<", "&lt;"],
  [">", "&gt;"],
]);

export const escapeHtml = (value: string) =>
  value.replaceAll(/["&'<>]/gu, (char) => ESCAPES.get(char) ?? char);

export interface ConsentView {
  readonly action: string;
  readonly clientName: string;
  readonly oauthQuery: string;
  readonly personName: string;
  readonly scopes: readonly string[];
}

export const renderConsentPage = (view: ConsentView) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Authorize ${escapeHtml(view.clientName)}</title>
<style>
body{font:16px/1.5 system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;background:#f6f6f4;color:#161616}
main{background:#fff;border:1px solid #ddd;border-radius:12px;padding:32px;max-width:420px;width:calc(100% - 32px)}
h1{font-size:20px;margin:0 0 8px}
ul{padding-left:20px}
.row{display:flex;gap:12px;margin-top:24px}
button{flex:1;font:inherit;padding:10px 16px;border-radius:8px;border:1px solid #161616;cursor:pointer}
button[value=approve]{background:#161616;color:#fff}
button[value=deny]{background:#fff}
@media (prefers-color-scheme:dark){body{background:#111;color:#eee}main{background:#1b1b1b;border-color:#333}button[value=deny]{background:#1b1b1b;color:#eee;border-color:#eee}button[value=approve]{background:#eee;color:#111}}
</style>
</head>
<body>
<main>
<h1>Authorize ${escapeHtml(view.clientName)}</h1>
<p>Signed in as ${escapeHtml(view.personName)}. This app is asking to act on the board as you with:</p>
<ul>${view.scopes.map((scope) => `<li>${escapeHtml(scope)}</li>`).join("")}</ul>
<form method="post" action="${escapeHtml(view.action)}">
<input type="hidden" name="oauth_query" value="${escapeHtml(view.oauthQuery)}">
<input type="hidden" name="scope" value="${escapeHtml(view.scopes.join(" "))}">
<div class="row">
<button type="submit" name="decision" value="deny">Deny</button>
<button type="submit" name="decision" value="approve">Approve</button>
</div>
</form>
</main>
</body>
</html>
`;

export const renderMessagePage = (
  title: string,
  message: string
) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head>
<body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></main></body></html>
`;
