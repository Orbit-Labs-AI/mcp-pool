/** Any parameter named like a secret: a custom apiKeyQueryParam (auth_secret) too. */
const SECRET_QUERY =
  /([?&][A-Za-z0-9_.-]*(?:key|token|secret|password|passwd|auth|credential)[A-Za-z0-9_.-]*=)[^&\s"'<>]+/gi;
const URL_USERINFO = /(\bhttps?:\/\/)[^\s/?#@]+@/gi;
const SECRET_BEARER = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/g;
const REDACTED = "[REDACTED]";
const MAX_IN_USE = 256;

// Replaced wherever they appear, also where no parameter name or "Bearer" marks them, such as in an echoed header.
const inUse = /** @type {Map<string, Set<string>>} */ (new Map());

export function rememberSecret(value) {
  if (typeof value !== "string" || value.length < 8) return;
  inUse.delete(value);
  inUse.set(value, new Set([value, encodeURIComponent(value)]));
  const [oldest = ""] = inUse.keys();
  if (inUse.size > MAX_IN_USE) inUse.delete(oldest);
}

export function redactKnownSecrets(text) {
  let redacted = text;
  for (const forms of inUse.values()) {
    for (const form of forms) if (redacted.includes(form)) redacted = redacted.replaceAll(form, REDACTED);
  }
  return redacted;
}

export function redactSecrets(text) {
  const marked = String(text)
    .replace(URL_USERINFO, "$1")
    .replace(SECRET_QUERY, `$1${REDACTED}`)
    .replace(SECRET_BEARER, `$1${REDACTED}`);
  return redactKnownSecrets(marked);
}

export function redactData(data, redact = redactSecrets) {
  if (typeof data === "string") return redact(data);
  if (Array.isArray(data)) return data.map((value) => redactData(value, redact));
  if (!data || typeof data !== "object") return data;
  return Object.fromEntries(
    Object.entries(data).map(([key, value]) => [redactKnownSecrets(key), redactData(value, redact)]),
  );
}

/** An upstream may echo a request's URL with its key, or a token. */
export function errorMessage(error) {
  return redactSecrets(error instanceof Error ? error.message : String(error));
}
