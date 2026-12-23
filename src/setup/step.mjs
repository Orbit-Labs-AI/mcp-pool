/** @import { State, Step } from "./types.d.mts" */

export const step = (/** @type {State} */ state, detail) => /** @type {Step} */ ({ state, detail });
