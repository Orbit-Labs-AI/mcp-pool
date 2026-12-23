const names = (accounts) => accounts.map(({ name }) => name).join(", ");
const areOrIs = (accounts) => `${names(accounts)} ${accounts.length === 1 ? "is" : "are"}`;

/** What brings each account back: a wait, a new sign-in, or a command. */
export function whyUnavailable(pool, roster, accounts = roster.accounts) {
  const [first] = accounts;
  if (!first) return `It has no accounts yet; "mcp-pool login ${pool}" adds one.`;
  const enabled = accounts.filter((account) => account.enabled);
  if (enabled.length === 0)
    return `${areOrIs(accounts)} disabled; "mcp-pool enable ${pool} ${first.name}" brings it back.`;
  const resting = roster.candidates().resting.filter(({ name }) => enabled.some((account) => account.name === name));
  const refused = enabled.filter((account) => roster.isSignedIn(account) && roster.isRefused(account));
  const out = enabled.filter((account) => !roster.isSignedIn(account));
  const keyless = out.filter(({ authType }) => authType === "api-key");
  const signedOut = out.filter((account) => !keyless.includes(account));
  const sentences = [];
  if (resting[0]) {
    const { until, reason } = roster.restOf(resting[0]);
    const seconds = Math.max(1, Math.ceil((until - Date.now()) / 1000));
    sentences.push(
      `${areOrIs(resting)} cooling down (${reason}); "${resting[0].name}" is available again in ${seconds}s.`,
    );
  }
  if (refused[0]) {
    const { name } = refused[0];
    sentences.push(
      `The provider refused ${names(refused)}; "mcp-pool enable ${pool} ${name}" tries "${name}" again now, else it stays out for up to an hour.`,
    );
  }
  if (signedOut.length)
    sentences.push(`${areOrIs(signedOut)} signed out; "mcp-pool login ${pool} --all" signs in again.`);
  if (keyless.length) sentences.push(`The API key of ${names(keyless)} cannot be read.`);
  return sentences.join(" ");
}

export function noAnswer(pool, roster, round, label) {
  const { failures, everyoneRefused } = round;
  if (failures.length === 0)
    return new Error(`No account of pool "${pool}" can take a call now. ${whyUnavailable(pool, roster)}`);
  round.settle();
  if (everyoneRefused) {
    const reasons = [...new Set(failures.map(({ failure }) => failure.message))].join("; ");
    const refused = `${names(failures.map(({ account }) => account))} (${reasons})`;
    return new Error(
      `The provider refused every account of pool "${pool}" that was asked: ${refused}. That is usually a firewall, a VPN or an outage of the provider, not the accounts. Their sign-ins are kept, and the next call tries again.`,
    );
  }
  const said = failures
    .map(({ account, failure }) => `${account.name} (${failure.kind}: ${failure.message})`)
    .join("; ");
  return new Error(`No account of pool "${pool}" answered ${label}: ${said}. ${whyUnavailable(pool, roster)}`);
}
