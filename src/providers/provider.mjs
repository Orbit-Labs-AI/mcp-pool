import { errorMessage } from "../base/redact.mjs";

/** @import { BalanceSource, Cost, Team, TelemetryRequest } from "./types.d.mts" */

export function toAmount(value) {
  if (typeof value !== "number" && !(typeof value === "string" && value.trim())) return undefined;
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 ? amount : undefined;
}

/** Some servers send their answer as the text of the result. */
export function jsonContent(result) {
  for (const block of Array.isArray(result?.content) ? result.content : []) {
    const text = String(block?.text ?? "").trim();
    if (!text.startsWith("{") || !text.endsWith("}")) continue;
    try {
      return JSON.parse(text);
    } catch {
      // Text that only looks like JSON.
    }
  }
  return undefined;
}

export async function fetchJson(url, headers, timeoutMs) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

/** One that nobody described counts a unit per call. */
export class Provider {
  unit = "units";
  /** Unless the account says otherwise. */
  apiKey = { mode: "bearer", header: "Authorization", queryParam: "tavilyApiKey" };
  balanceLastsMs = 60_000;

  format(amount) {
    return `${Number(amount || 0).toFixed(3)}u`;
  }

  /** Reserved while the call runs, so that parallel calls do not all go to one account. */
  estimate(_tool, _args) {
    return 1;
  }

  /** @returns {Cost} */
  cost(tool, args, _result) {
    return { estimatedCost: this.estimate(tool, args), source: "estimated" };
  }

  /** Undefined when no key of the account may read it. @returns {BalanceSource | undefined} */
  balanceSource(_account) {
    return undefined;
  }

  async teamOf(_bearer) {
    return /** @type {Team | undefined} */ (undefined);
  }

  async telemetry(/** @type {TelemetryRequest} */ { account, bearer, previous, force, refreshSeconds }) {
    const fetchedAt = Date.now();
    const errors = [];
    const source = this.balanceSource(account);
    const lastsMs = Math.max(this.balanceLastsMs, refreshSeconds * 1000);
    let remoteBalance;
    if (source && (force || fetchedAt - (previous?.fetchedAt ?? 0) >= lastsMs)) {
      try {
        const headers = source.headers();
        if (headers) remoteBalance = { ...source.read(await fetchJson(source.url, headers, 10_000)), fetchedAt };
      } catch (error) {
        errors.push(`${source.name}: ${errorMessage(error)}`);
      }
    }
    // The team's name is a convenience: the account works without it.
    const team = bearer ? await this.teamOf(bearer).catch(() => undefined) : undefined;
    return { remoteBalance, teamInfo: team && { ...team, fetchedAt }, errors };
  }
}
