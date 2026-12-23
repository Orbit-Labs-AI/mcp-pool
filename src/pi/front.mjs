import { isSshSession, openBrowser } from "../accounts/browser-sign-in.mjs";
import { WORDS } from "../words/results.mjs";
import { statusText } from "../words/status.mjs";

/** @import { Front, Session } from "./types.d.mts" */

// After a reload or a session switch the context is gone: what a command still has to say then has nobody to hear it.
/** @param {any} ctx @param {Session} session @returns {Front} */
export function piFront(ctx, { signal, notes = [] }) {
  const say = (text, level = "info") => {
    try {
      ctx.ui.notify(text, level);
    } catch {
      // The session was replaced meanwhile.
    }
  };
  return {
    signal,
    notes,
    statusText,
    say,
    confirm: async (title, question) => !ctx.hasUI || ctx.ui.confirm(title, question),
    signInPrompt(label, { browser, several }) {
      let shown = "";
      return {
        approve(request) {
          shown = request.url;
          say(WORDS.approve(label, request));
          if (browser && !isSshSession()) openBrowser(request.url);
        },
        redirected:
          several || !ctx.hasUI
            ? undefined
            : async (signal) => {
                const title = `Sign in ${label}: approve in the browser or paste the loopback redirect URL (Esc to cancel)`;
                return (await ctx.ui.input(title, shown, { signal, blockedKind: "auth" })) ?? "";
              },
      };
    },
  };
}
