import { peekJson, writeJson } from "../base/files.mjs";

/** @import { Listing } from "./types.d.mts" */

const NOTHING = /** @type {Listing & { listedAt: number }} */ ({ tools: [], hasResources: false, listedAt: 0 });

export const argumentsOf = (tools, name) => tools.find((tool) => tool.name === name)?.inputSchema?.properties ?? {};

const signatureOf = (tools) => JSON.stringify(tools.map((tool) => [tool.name, tool.description, tool.inputSchema]));

/** The tools are kept, so that the next start answers at once. */
export class ToolCatalog {
  #path;
  #url;
  #listing = NOTHING;
  #known;
  onChange = () => {};

  constructor(path, url) {
    this.#path = path;
    this.#url = url;
    const { url: listedFor = url, tools, instructions, hasResources, updatedAt } = peekJson(path);
    // What was listed for another URL are another endpoint's tools.
    if (Array.isArray(tools) && listedFor === url) {
      this.#listing = { tools, instructions, hasResources: hasResources === true, listedAt: Number(updatedAt) || 0 };
    }
    this.#known = signatureOf(this.tools);
  }

  get tools() {
    return this.#listing.tools;
  }

  get instructions() {
    return this.#listing.instructions;
  }

  get hasResources() {
    return this.#listing.hasResources;
  }

  get listedAt() {
    return this.#listing.listedAt;
  }

  /** An empty list counts too: the service withdrew its tools. @param {Listing} listing */
  update({ tools, instructions, hasResources }) {
    const listedAt = Date.now();
    this.#listing = { tools, instructions, hasResources, listedAt };
    try {
      writeJson(this.#path, { url: this.#url, tools, instructions, hasResources, updatedAt: listedAt });
    } catch {
      // It only speeds up the next start.
    }
    const signature = signatureOf(tools);
    if (signature === this.#known) return;
    this.#known = signature;
    this.onChange();
  }

  moveTo(url) {
    if (url === this.#url) return;
    this.#url = url;
    this.#listing = NOTHING;
  }
}
