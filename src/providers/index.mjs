import { Exa } from "./exa.mjs";
import { Provider } from "./provider.mjs";
import { Tavily } from "./tavily.mjs";

const PROVIDERS = { exa: new Exa(), tavily: new Tavily() };
const UNKNOWN = new Provider();

/** @returns {Provider} */
export const providerOf = (name) => (Object.hasOwn(PROVIDERS, name) ? PROVIDERS[name] : UNKNOWN);
