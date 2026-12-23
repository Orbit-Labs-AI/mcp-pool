import { errorMessage } from "../../base/redact.mjs";
import { step } from "../step.mjs";

/** @import { PluginHome, Setup } from "../types.d.mts" */

/** An agent program that can load the installed copy, each in its own way. */
export class AgentHost {
  name = "";

  get isPresent() {
    return false;
  }

  status(/** @type {PluginHome} */ _plugin, /** @type {Setup} */ _setup) {
    return step("missing", "not registered");
  }

  install(/** @type {PluginHome} */ _plugin, /** @type {Setup} */ _setup) {
    return step("skipped", "nothing to register");
  }

  uninstall(/** @type {PluginHome} */ _plugin, /** @type {Setup} */ _setup) {
    return step("skipped", "not registered");
  }

  attempt(/** @type {"status" | "install" | "uninstall"} */ action, plugin, setup) {
    try {
      return { host: this.name, ...this[action](plugin, setup) };
    } catch (error) {
      return { host: this.name, ...step("error", errorMessage(error)) };
    }
  }
}

export function driftOf(/** @type {string[]} */ served, /** @type {string[]} */ wanted) {
  if (served.toSorted().join() === wanted.toSorted().join()) return undefined;
  return step(
    "warning",
    `serves ${served.join(", ") || "no pools"} but config.json defines ${wanted.join(", ") || "none"}; run mcp-pool install`,
  );
}
