const escapeHtml = (text) =>
  String(text ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

// The browser ends here when the authorization code arrives, before mcp-pool exchanged it for tokens and saved them. That
// can still fail, so the page does not say that it worked.
export function callbackPage(pool, account, answer) {
  const [title, accent, body] = answer.ok
    ? [
        "Authorization received",
        "#16a34a",
        "mcp-pool is finishing the sign-in; the terminal or Pi shows whether it succeeded. Running agent sessions pick up the account once it has. You may close this tab.",
      ]
    : [
        "Sign-in failed",
        "#dc2626",
        `${escapeHtml(answer.message || "Authorization failed.")}${answer.details ? `<pre>${escapeHtml(answer.details)}</pre>` : ""}`,
      ];
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${title}: ${escapeHtml(pool)} / ${escapeHtml(account)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #0f172a; color: #e2e8f0; display: grid; place-items: center; min-height: 100vh; margin: 0; padding: 24px; }
  .card { max-width: 520px; background: #1e293b; border: 1px solid #334155; border-top: 4px solid ${accent}; border-radius: 12px; padding: 28px; box-shadow: 0 20px 50px rgba(0,0,0,.35); }
  h1 { margin: 0 0 12px; font-size: 20px; }
  .body { line-height: 1.6; color: #cbd5e1; }
  pre { background: #0f172a; padding: 12px; border-radius: 8px; overflow-x: auto; font-size: 12px; color: #fca5a5; margin-top: 12px; }
</style>
</head>
<body>
  <div class="card">
    <h1>${title} for ${escapeHtml(pool)} (${escapeHtml(account)})</h1>
    <div class="body">${body}</div>
  </div>
</body>
</html>`;
}
